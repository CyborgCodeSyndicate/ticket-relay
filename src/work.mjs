// @ts-check
/** What a ticket means here: its feature, repositories, branch, channel and account. */

import { fill, OWN_LOGIN, PROVIDERS, slug } from './config.mjs';
import { fieldText, toPerson } from './jira.mjs';
import { roundOf } from './state.mjs';

/** Something a person must fix first. It is told in the ticket's channel. */
export class Refusal extends Error {}

export const isDone = (issue, config) =>
  config.jira.doneStatuses.length > 0
    ? config.jira.doneStatuses.some((name) => name.toLowerCase() === issue.status.toLowerCase())
    : issue.category === 'done';

/** People want a session for it: by its label, or by its status. */
export const isReady = (issue, config) =>
  issue.labels.includes(config.jira.readyLabel.toLowerCase()) || config.jira.readyStatuses.some((name) => name.toLowerCase() === issue.status.toLowerCase());

/** The change that last marked it as ready, as a number that grows. 0 when it was created that way, or long ago. */
export function markedAt(issue, config) {
  const label = config.jira.readyLabel.toLowerCase();
  const labels = (text) => String(text ?? '').toLowerCase().split(/\s+/);
  const marks = ({ field, fromString: from, toString: to }) =>
    (field === 'labels' && labels(to).includes(label) && !labels(from).includes(label)) ||
    (field === 'status' && config.jira.readyStatuses.some((name) => name.toLowerCase() === String(to).toLowerCase()));
  return Math.max(0, ...issue.changes.filter((change) => change.items.some(marks)).map((change) => Number(change.id)));
}

/** Its work is in the tickets below it: an epic, or a story with sub-tasks that is not itself marked as ready. */
export const holdsTickets = (issue, config) =>
  issue.isFeature || issue.last?.kind === 'feature' || (issue.subtasks.length > 0 && !isReady(issue, config) && !issue.last);

/** "owner/name" for a ticket: the configured field, or the repository the workflow runs in. */
function repositoryOf(issue, config, host) {
  const own = config.jira.repositoryField ? fieldText(issue.field(config.jira.repositoryField)) : host.repository;
  if (!own) throw new Refusal(config.jira.repositoryField
    ? issue.key + ' names no repository in the field "' + config.jira.repositoryField + '".'
    : 'No repository is known. Set `jira.repositoryField`, or GITHUB_REPOSITORY outside GitHub Actions.');
  const name = own.includes('/') ? own : host.repository.split('/')[0] + '/' + own;
  if (!/^[\w.-]+\/[\w.-]+$/.test(name) || /(^|\/)\.{1,2}(\/|$)/.test(name)) throw new Refusal('"' + own + '" is not a repository name.');
  return name;
}

/** Everything about a session's work. `kind` is "task" or "feature". */
export async function loadWork({ jira, config, host, issue, kind }) {
  const feature = kind === 'feature' || !issue.parent ? issue : await jira.ticket(issue.parent);
  // Read one by one: Jira's search can lag behind a status that just changed.
  const below = kind === 'feature' ? await children(jira, issue.key) : [];
  // A story in an epic may only hold sub-tasks: they name the repositories.
  const tasks = (await Promise.all(below.map(async (task) => (holdsTickets(task, config) ? [task, ...await children(jira, task.key)] : [task])))).flat();
  const repositories = kind === 'feature'
    ? [...new Set(tasks.filter((task) => !holdsTickets(task, config)).map((task) => repositoryOf(task, config, host)))]
    : [repositoryOf(issue, config, host)];
  if (repositories.length === 0) throw new Refusal(issue.key + ' has no tickets, so there is no repository to look at.');
  const folders = repositories.map((name) => name.split('/')[1].toLowerCase());
  if (new Set(folders).size < folders.length) throw new Refusal('Two repositories of ' + issue.key + ' have the same name.');
  // Kept from the first time: a feature that gets another title keeps its branch.
  const kept = /^\w[\w./-]*$/.test(feature.state.branch ?? '') ? feature.state.branch : null;
  return { issue, feature, kind, tasks, repositories, branch: kept ?? fill(config.git.branch, { feature }).replace(/[-/]+$/, '') };
}

export async function children(jira, key) {
  const tasks = [];
  const keys = await jira.search('parent = ' + key);
  for (let i = 0; i < keys.length; i += 10) tasks.push(...await Promise.all(keys.slice(i, i + 10).map(jira.ticket)));
  return tasks;
}

/** Who runs the session, with which agent, and the name of the secret that holds the login. */
export async function chooseAccount({ config, issue }) {
  const [user] = await issue.people(config.jira.accountField);
  const { mode } = config.accounts;
  if (!user && (mode === 'personal' || config.slack.commands === 'owner')) {
    throw new Refusal('Nobody is set as ' + config.jira.accountField + ' in Jira, so there is no account to run this ticket.');
  }
  const person = user ? toPerson(user, config.people) : { name: '', email: null, provider: null, id: '' };
  const label = issue.labels.map((name) => /^ai:([\w-]+)$/.exec(name)?.[1]).find(Boolean);
  if (label && !PROVIDERS.includes(label)) throw new Refusal('The label `ai:' + label + '` names no agent. Use ' + PROVIDERS.map((name) => '`ai:' + name + '`').join(' or ') + '.');
  const provider = label ?? person.provider ?? config.agent.provider;
  return { provider, person: { name: person.name, email: person.email, id: person.id }, secret: secretName(mode, provider, person) };
}

/** The label of the runners that have this person's login. */
export const runnerLabel = (provider, person) => (OWN_LOGIN.includes(provider) ? 'ticket-relay-' + person.id.toLowerCase().replaceAll('_', '-') : null);

/** Always worked out, never read from Jira: whoever can edit a ticket must not be able to name just any secret. */
export function secretName(mode, provider, person) {
  if (!PROVIDERS.includes(provider) || ((mode === 'personal' || OWN_LOGIN.includes(provider)) && !/^[A-Z0-9_]+$/.test(person?.id ?? ''))) {
    throw new Refusal('The account of this session is not known any more. Run the workflow with "restart".');
  }
  return mode === 'machine' || OWN_LOGIN.includes(provider) ? '' : provider.toUpperCase().replace('-', '_') + '_' + (mode === 'shared' ? 'SHARED' : person.id);
}

/** Create the channel of the ticket's present run, and invite whoever joined the ticket since. Returns its id. */
export async function openChannel({ jira, slack, config, log }, issue, feature, repository) {
  const isTask = issue.key !== feature.key;
  if (!issue.state.channel) {
    const template = isTask ? config.slack.taskChannel : config.slack.featureChannel;
    const round = roundOf(issue.state);
    const name = slug(fill(template, { feature, task: issue, repository: repository && slug(repository.split('/')[1]) }), round > 1 ? 75 : 80) + (round > 1 ? '-' + round : '');
    issue.state.channel = await slack.openChannel(name, config.slack.private);
    await jira.write(issue.key, 'ticket-relay', issue.state);
    if (!repository) await slack.post(issue.state.channel, '## ' + issue.key + ' · ' + issue.summary + '\nMilestones and summaries of [this feature](' + issue.url + ') are posted here. Each ticket gets its own channel.');
  }
  const users = (await Promise.all(config.jira.members.map(issue.people))).flat();
  for (const person of new Map(users.map((user) => [user.accountId, toPerson(user, config.people)])).values()) {
    try {
      if (!person.email) throw new Error('Jira does not show their email');
      await slack.invite(issue.state.channel, (await slack.userByEmail(person.email)).id);
    } catch (error) {
      log.warn('Could not invite ' + person.name + ' to the channel of ' + issue.key + ' (' + /** @type {Error} */ (error).message + '). Add them under "people" in the configuration.');
    }
  }
  return issue.state.channel;
}
