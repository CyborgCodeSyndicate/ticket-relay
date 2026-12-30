// @ts-check
/**
 * `plan`: looks at one ticket and says which sessions must start. It never waits
 * and never starts one itself, so running it twice does nothing twice.
 */

import { isKey, OPEN_LABEL, TICKET } from './jira.mjs';
import { isLive, isOpen, roundOf } from './state.mjs';
import { children, chooseAccount, holdsTickets, isDone, isReady, loadWork, markedAt, openChannel, Refusal, secretName } from './work.mjs';

/**
 * @typedef {{key: string, kind: 'task'|'feature', mode: 'fresh'|'resume', provider: string,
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
    if (restart) return request(context, issue, 'feature', issue.session ? 'again' : 'fresh');
    if (!issue.session) return nothing(key + ' is a feature; its session starts ' + (config.agent.featureStart === 'with-tickets' ? 'with its first ticket.' : 'when all its tickets are done.'));
    if (isOpen(issue.session) && isDone(issue, config) && !issue.state.done) await save(context, issue, { done: true });
    if (isOpen(issue.session) && !live) return [...await request(context, issue, 'feature', 'resume'), ...next];
    if (next.length > 0) return next;
    return nothing(live ? key + ' has a running session.' : 'The session of ' + key + ' has ended.');
  }

  if (isDone(issue, config)) return finish(context, issue, live);
  // Opened again, or marked as ready again: a new run, whatever became of the last one.
  const again = issue.session && isReady(issue, config) && (issue.state.done || markedAt(issue, config) > (issue.state.marked ?? Infinity));
  if (restart || again) return request(context, issue, 'task', issue.session ? 'again' : 'fresh');
  if (live) return nothing(key + ' has a running session.');
  if (isOpen(issue.session)) return request(context, issue, issue.session.kind ?? 'task', 'resume');
  const requested = issue.last && !issue.session; // a new run that has not begun yet
  if (!isReady(issue, config) && !requested) return nothing(key + ' has no label "' + config.jira.readyLabel + '"' + (config.jira.readyStatuses.length > 0 ? ' and is not in the status ' + config.jira.readyStatuses.join(' or ') : '') + '.');
  if (issue.session) return nothing('A person ended the session of ' + key + '. For a new one, set the label again, or run the workflow with "restart".');
  return request(context, issue, 'task', 'fresh');
}

const WAITING = 'A session was requested. It starts as soon as a machine is free.';

/** A ticket is done: its session writes a summary. */
async function finish(context, issue, live) {
  const requests = [];
  // A running session reads this at its next sign of life; a sleeping one is woken for it.
  if (issue.state.channel && !issue.state.done) await save(context, issue, { done: true });
  if (isOpen(issue.session) && !live) requests.push(...await request(context, issue, issue.session.kind ?? 'task', 'resume'));
  return [...requests, ...await finishParent(context, issue)];
}

/** After the feature's last ticket comes the feature's session, one for each round of tickets; see `request`. */
async function finishParent(context, issue) {
  const { jira, config, log } = context;
  if (issue.parent && config.agent.featureCommand.trim()) {
    const feature = await jira.ticket(issue.parent);
    const open = (await children(jira, feature.key)).filter((task) => !isDone(task, config));
    if (!feature.state.channel) log.notice('Ticket Relay did not work on ' + feature.key + '.');
    else if (open.length === 0 && isOpen(feature.session) && !feature.state.ticketsDone) {
      // Its session has waited for this. A running one reads it at its next sign of life.
      await save(context, feature, { ticketsDone: true });
      if (!isLive(feature.session, context.host.timing)) return request(context, feature, 'feature', 'resume').catch((error) => { log.warn(feature.key + ': ' + error.message); return []; });
    } else if (feature.session) log.notice(feature.key + ' already has its session.');
    else if (open.length > 0) log.notice('Still open in ' + feature.key + ': ' + open.map((task) => task.key).join(', '));
    else {
      // Its trouble must not keep the ticket's own session from its summary.
      return request(context, feature, 'feature', 'fresh').catch((error) => { log.warn(feature.key + ': ' + error.message); return []; });
    }
  }
  return [];
}

/** A new run: its session and its channel are new too. The branch stays. */
async function newRun(context, issue) {
  const { channel } = issue.state;
  await save(context, issue, { round: roundOf(issue.state) + 1, channel: null, notice: '', done: false });
  issue.session = null;
  return channel;
}

/**
 * @param {'fresh'|'resume'|'again'} how  "again" is a new run of a ticket that had a session
 * @returns {Promise<SessionRequest[]>}
 */
async function request(context, issue, kind, how) {
  const mode = how === 'resume' ? 'resume' : 'fresh';
  try {
    const work = await loadWork({ ...context, issue, kind });
    // The tickets of a feature go into another round: so does the feature. A conversation about it that is
    // still open only ends when the same tickets come again.
    if (kind === 'task' && mode === 'fresh' && work.feature !== issue && work.feature.session && (how === 'again' || !isOpen(work.feature.session))) {
      await newRun(context, work.feature);
      if (work.feature.labels.includes(OPEN_LABEL)) await context.jira.label(work.feature.key, 'remove');
    }
    if (kind === 'task' && mode === 'fresh' && work.feature.state.ticketsDone) await save(context, work.feature, { ticketsDone: false });
    const earlier = how === 'again' ? await newRun(context, issue) : null;
    if (work.feature.state.branch !== work.branch) await save(context, work.feature, { branch: work.branch });
    if (kind === 'task' && work.feature !== issue) await openChannel(context, work.feature, work.feature);
    await openChannel(context, issue, work.feature, work.repositories[0]);
    if (earlier) await context.slack.post(earlier, 'A new run of ' + issue.key + ' started, with a new session. It goes on in [its own channel](https://slack.com/app_redirect?channel=' + issue.state.channel + ').').catch((error) => context.log.warn(error.message));
    // A session that goes on keeps its account, also when the ticket was given to somebody else.
    const account = mode === 'resume' && issue.session.provider
      ? { provider: issue.session.provider, person: issue.session.person, secret: secretName(context.config.accounts.mode, issue.session.provider, issue.session.person) }
      : await chooseAccount({ ...context, issue });
    // With the label `tend` also finds a ticket whose run never got a machine.
    await context.jira.label(issue.key, 'add');
    if (mode !== 'resume' && issue.state.notice !== WAITING) await context.slack.post(issue.state.channel, WAITING);
    const notice = mode === 'resume' ? '' : WAITING;
    const marked = mode === 'resume' ? issue.state.marked : markedAt(issue, context.config);
    if ((issue.state.notice ?? '') !== notice || issue.state.marked !== marked) await save(context, issue, { notice, marked });
    if (kind === 'feature' && mode === 'fresh' && Boolean(issue.state.ticketsDone) !== work.allDone) await save(context, issue, { ticketsDone: work.allDone });
    const withIt = kind === 'task' && mode === 'fresh' && work.feature !== issue && !work.feature.session
      && context.config.agent.featureStart === 'with-tickets' && context.config.agent.featureCommand.trim();
    const more = withIt ? await request(context, work.feature, 'feature', 'fresh').catch((error) => { context.log.warn(work.feature.key + ': ' + error.message); return []; }) : [];
    return [{ key: issue.key, kind, mode, ...account, person: { id: account.person.id } }, ...more];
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
