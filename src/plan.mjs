// @ts-check
/**
 * `plan`: looks at one ticket and says which sessions must start. It never waits
 * and never starts one itself, so running it twice does nothing twice.
 */

import { isKey, TICKET } from './jira.mjs';
import { isLive, isOpen } from './state.mjs';
import { children, chooseAccount, holdsTickets, isDone, isReady, loadWork, openChannel, Refusal, secretName } from './work.mjs';

/**
 * @typedef {{key: string, kind: 'task'|'feature', mode: 'fresh'|'resume'|'restart', provider: string,
 *            person: {id: string}, secret: string}} SessionRequest  GitHub prints it in the log, so it names nobody
 * @returns {Promise<SessionRequest[]>}
 */
export async function plan(context, { key, restart = false }) {
  const { jira, config, host, log } = context;
  if (!isKey(key)) throw new Error('Not a Jira key: ' + JSON.stringify(key) + '. Use one such as ABC-123.');
  if (host.isPublic() && !config.allowPublicRepository) {
    throw new Error('This repository is public: its logs and branches would show what the agent does with your tickets. Run Ticket Relay from a private repository, or set "allowPublicRepository": true.');
  }
  const issue = await jira.ticket(key);
  const nothing = (reason) => { log.notice('Nothing to start. ' + reason); return []; };
  const live = isLive(issue.session, host.timing);

  if (holdsTickets(issue, config)) {
    // A story that is done may be the last one of an epic.
    const next = isDone(issue, config) && !restart ? await finishParent(context, issue) : [];
    if (next.length > 0 && !issue.session) return next;
    if (!issue.session) return nothing(key + ' is a feature; its session starts when all its tickets are done.');
    if (restart) return request(context, issue, 'feature', 'restart');
    if (isOpen(issue.session) && isDone(issue, config) && !issue.state.done) await save(context, issue, { done: true });
    if (isOpen(issue.session) && !live) return [...await request(context, issue, 'feature', 'resume'), ...next];
    if (next.length > 0) return next;
    return nothing(live ? key + ' has a running session.' : 'The session of ' + key + ' has ended.');
  }

  if (isDone(issue, config)) return finish(context, issue, live);
  if (live && !restart) return nothing(key + ' has a running session.');
  if (isOpen(issue.session) && !restart) return request(context, issue, issue.session.kind ?? 'task', 'resume');
  if (!isReady(issue, config) && !restart) return nothing(key + ' has no label "' + config.jira.readyLabel + '"' + (config.jira.readyStatuses.length > 0 ? ' and is not in the status ' + config.jira.readyStatuses.join(' or ') : '') + '.');
  if (issue.session && !issue.state.done && !restart) return nothing('A person ended the session of ' + key + '. Run the workflow with "restart" for a new one.');

  if (issue.state.done) await save(context, issue, { done: false }); // done before, and opened again
  return request(context, issue, 'task', issue.session ? 'restart' : 'fresh');
}

const WAITING = 'A session was requested. It starts as soon as a machine is free.';

/** A ticket is done: its session writes a summary. */
async function finish(context, issue, live) {
  const requests = [];
  const news = Boolean(issue.state.channel) && !issue.state.done;
  // A running session reads this at its next sign of life; a sleeping one is woken for it.
  if (news) await save(context, issue, { done: true });
  if (isOpen(issue.session) && !live) requests.push(...await request(context, issue, issue.session.kind ?? 'task', 'resume'));
  return [...requests, ...await finishParent(context, issue, news)];
}

/**
 * After the feature's last ticket comes the feature's session. Another one comes when a ticket was opened again and is
 * done again (`news`), but not for every later change of a ticket that is done.
 */
async function finishParent(context, issue, news = false) {
  const { jira, config, log } = context;
  if (issue.parent && config.agent.featureCommand.trim()) {
    const feature = await jira.ticket(issue.parent);
    const open = (await children(jira, feature.key)).filter((task) => !isDone(task, config));
    if (!feature.state.channel) log.notice('Ticket Relay did not work on ' + feature.key + '.');
    else if (isOpen(feature.session) || (feature.session && !news)) log.notice(feature.key + ' already has its session.');
    else if (open.length > 0) log.notice('Still open in ' + feature.key + ': ' + open.map((task) => task.key).join(', '));
    else {
      // Its trouble must not keep the ticket's own session from its summary.
      if (feature.state.done && !isDone(feature, config)) await save(context, feature, { done: false });
      return request(context, feature, 'feature', feature.session ? 'restart' : 'fresh').catch((error) => { log.warn(feature.key + ': ' + error.message); return []; });
    }
  }
  return [];
}

/** @returns {Promise<SessionRequest[]>} */
async function request(context, issue, kind, mode) {
  try {
    const work = await loadWork({ ...context, issue, kind });
    if (work.feature.state.branch !== work.branch) await save(context, work.feature, { branch: work.branch });
    if (kind === 'task' && work.feature !== issue) await openChannel(context, work.feature, work.feature);
    await openChannel(context, issue, work.feature, work.repositories[0]);
    // A session that goes on keeps its account, also when the ticket was given to somebody else.
    const account = mode === 'resume' && issue.session.provider
      ? { provider: issue.session.provider, person: issue.session.person, secret: secretName(context.config.accounts.mode, issue.session.provider, issue.session.person) }
      : await chooseAccount({ ...context, issue });
    // With the label `tend` also finds a ticket whose run never got a machine.
    await context.jira.label(issue.key, 'add');
    if (mode !== 'resume' && issue.state.notice !== WAITING) await context.slack.post(issue.state.channel, WAITING);
    if ((issue.state.notice ?? '') !== (mode === 'resume' ? '' : WAITING)) await save(context, issue, { notice: mode === 'resume' ? '' : WAITING });
    return [{ key: issue.key, kind, mode, ...account, person: { id: account.person.id } }];
  } catch (error) {
    if (error instanceof Refusal && issue.state.channel && issue.state.notice !== error.message) {
      await context.slack.post(issue.state.channel, '**Not started.** ' + error.message + ' Ticket Relay looks again when the ticket changes, or when you run its workflow.');
      await save(context, issue, { notice: error.message });
    }
    throw error;
  }
}

async function save({ jira }, issue, changes) {
  Object.assign(issue.state, changes);
  await jira.write(issue.key, TICKET, issue.state);
}
