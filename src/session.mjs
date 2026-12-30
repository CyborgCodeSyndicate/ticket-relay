// @ts-check
/**
 * `session`: the bridge between one Slack channel and one agent session.
 *
 * Three things happen at once: the main loop gives the agent one turn after
 * another, `poll` reads the channel, and `beat` keeps the lease and the clock.
 */

import path from 'node:path';
import { createApprovals } from './approvals.mjs';
import * as brief from './brief.mjs';
import { CONFIG_PATH, DEFAULTS, parseConfig } from './config.mjs';
import { mask } from './host.mjs';
import { sleep } from './http.mjs';
import { TICKET } from './jira.mjs';
import { accountWarning, agentEnv, providers, resolveCredential } from './providers/index.mjs';
import { SessionLost } from './providers/process.mjs';
import { commandText } from './slack.mjs';
import { acquire, isOpen, LeaseLost, roundOf } from './state.mjs';
import { chooseAccount, loadWork } from './work.mjs';
import { collect, discard, gitRunner, leave, prepare, published, remove, rescue, sync } from './workspace.mjs';

/** So much of a summary fits on a ticket. */
const SUMMARY = 6000;

/**
 * @param {any} context  { jira, slack, config, host, log, env }
 * @param {import('./plan.mjs').SessionRequest} request
 * @returns {Promise<'ended'|'parked'|'relaunching'|'lost'|'stopped'|'busy'>}
 */
export async function runSession(context, request) {
  const { jira, slack, config, host, log, env } = context;
  const { timing } = host;
  const { key, kind, mode } = request;
  const provider = providers[request.provider];
  const { prefix } = config.slack;

  const issue = await jira.ticket(key);
  const channel = issue.state.channel;
  const round = roundOf(issue.state);
  if (!channel) throw new Error(key + ' has no channel yet. Run `ticket-relay plan ' + key + '` first.');
  // Slack may be away for a moment; a message shown twice is better than one lost.
  const post = (text, where = channel) => slack.post(where, text).catch(async (error) => {
    log.warn(error.message);
    await sleep(3000);
    return slack.post(where, text).catch((again) => { log.warn(again.message); return null; });
  });
  const complain = async (error) => { await post('**Not started.** ' + error.message); throw error; };

  // What a person must fix is said before the lease is taken, so that a running session stays untouched.
  let credential;
  let agentVersion;
  let loginWarning = null;
  let owner = null;
  /** @type {{name: string, email: string|null, id: string}} */
  let person;
  try {
    // Read again, because the request goes through a log that others may see.
    person = mode === 'resume' && issue.session?.person ? issue.session.person : (await chooseAccount({ config, issue })).person;
    if (person.id !== request.person.id) throw new Error('The ticket was given to somebody else before its session started. Run the workflow for ' + key + ' again.');
    credential = resolveCredential(provider, config.accounts.mode, env.AGENT_CREDENTIAL ?? env[request.secret], request.secret);
    for (const value of [credential.apiKey, ...Object.values(credential.env)]) mask(value);
    agentVersion = provider.version(agentEnv(env, credential, config.agent.env));
    loginWarning = provider.checkLogin?.(agentEnv(env, credential, config.agent.env), person, host.home) ?? null;
    if (config.slack.commands === 'owner') {
      owner = (await slack.userByEmail(person.email).catch(() => null))?.id;
      if (!owner) throw new Error('Slack knows nobody with the email of ' + person.name + ', and only they may command this session. Add their email under "people".');
    }
  } catch (error) { return complain(error); }
  if (credential.kind === 'machine' && request.provider === 'codex' && host.isPublic()) return complain(new Error('Codex with the machine\'s own login must not run for a public repository.'));

  const lease = await acquire(jira, key, { round, timing });
  if (!lease) { log.notice(key + ' already has a running session.'); return 'busy'; }
  const startedAt = Date.now();
  // A session that crashed before its first turn simply starts again.
  const before = mode === 'resume' && lease.before?.begun ? lease.before : null;
  /** Jira being away must not end a session: the next save carries the changes. */
  const save = (changes) => lease.save(changes).catch((error) => { if (error instanceof LeaseLost) throw error; log.warn(error.message); });
  const { user_id: bot } = await slack.me();
  const dir = path.join(host.home, 'sessions', key);
  const skill = provider.skillPrefix;
  const git = gitRunner({ server: host.server, token: env.GIT_TOKEN || env.GITHUB_TOKEN, env });
  const approvals = createApprovals(post, prefix, config.agent.allow);

  let agent = null;
  let work;
  let workspace;
  let commands = config; // the first command can come from the ticket's own repository
  let summary = '';      // the agent's last words, for the feature
  /** @type {null|'ended'|'parked'|'relaunching'|'lost'|'stopped'} */
  let outcome = null;
  let turnStarted = 0; // 0 while the agent is idle
  let question = null; // the agent's open question, answered by the next command
  let preamble = '';   // goes in front of the next turn, for an agent that knows nothing yet
  let lastActive = Date.now();
  let turns = 0;
  let doneAsked = issue.state.done === true;
  let closing = false; // the last turn, after the outcome is known
  let replaced = false; // the ticket has a later run, with a session of its own
  let over = false;
  let asleep = 0;      // since when an agent elsewhere rests, while this bridge goes on listening
  let link = '';       // where people can open an agent that runs here
  let ready = false; // the channel was read once, so silence means something
  let wake = () => {};
  /** What the agent gets next: a command of a person, or a step of ours. @type {{step: string, text: string, from?: string, ts?: string}[]} */
  const inbox = [];

  const push = (item) => { inbox.push(item); lastActive = Date.now(); wake(); };
  const finish = (how, reason) => {
    if (outcome) return;
    outcome = how;
    approvals.refuse(reason, true);
    question?.(reason);
    agent?.interrupt();
    wake();
  };
  // An agent that was just starting may have missed it.
  const nag = setInterval(() => { if (outcome && turnStarted && !closing) agent?.interrupt(); }, 1000);
  const waitingForPeople = () => approvals.waiting || question !== null;

  /* -------------------------------------------------- the agent */

  async function open(sessionId) {
    agent = await provider.open({
      cwd: workspace.cwd, sessionId, title: key + ' ' + issue.summary.slice(0, 60), rules: brief.loadRules(),
      approvals: config.agent.approvals, args: config.agent.args[provider.argsOf ?? provider.id] ?? [], credential, privateDir: dir,
      env: agentEnv(env, credential, config.agent.env),
      dirs: workspace.clones.length > 1 ? workspace.clones.map((clone) => clone.dir) : [],
      task: config.people[person.name]?.cloudTask || config.agent.cloudTask,
      place: { plugin: config.agent.cloudPlugin, title: key + ' ' + issue.summary, key, branch: work.branch, base: config.git.base, repositories: work.repositories, home: home().name, silence: (host.idleMinutes + 60) * 60 },
      news: (reference, message) => leave({ git }, home(), reference, message),
      onApproval: async (what) => { lastActive = Date.now(); const decision = await approvals.ask(what); lastActive = Date.now(); return decision; },
      onLink: (url) => { if (url !== link) post('[Open the session in the Claude app](' + (link = url) + ')'); },
      onHeard: (text) => { lastActive = Date.now(); post('**From the app:** ' + text); },
      onSaid: (text) => {
        lastActive = Date.now();
        if (text) post(text).then(() => announce(text));
        push({ step: 'publish', text: '' });
      },
      onQuestion: async (text) => {
        lastActive = Date.now();
        await post(text + '\n\nAnswer with `' + prefix + ' <your answer>`.');
        const answer = await new Promise((resolve) => { question = resolve; });
        question = null;
        return answer;
      },
    });
    await save({ agentSession: agent.id, machine: host.machine() });
  }

  /** The repository an agent elsewhere starts in: the workflow's own, when the work is there too. */
  const home = () => workspace.clones.find((clone) => clone.name === host.repository) ?? workspace.clones[0];

  /** A new agent session that learns from Jira, the branch and the channel what happened before. */
  async function takeOver() {
    log.info('The earlier agent session is gone; a new one takes over.');
    await agent?.close();
    await open(null);
    const messages = [];
    for (const message of await slack.recent(channel, 50)) {
      // Commands and answers only: chat, and people who may not command, are not for the agent.
      const text = message.bot_id ? message.text : commandText(message, { prefix, bot });
      if (!text || (!message.bot_id && (await slack.refusal(message.user, { owner })))) continue;
      messages.push({ from: message.bot_id ? 'You or Ticket Relay' : (await slack.user(message.user)).real_name, text });
    }
    return brief.handoverPrompt(work, messages, commands, skill) + '\n\n';
  }

  /** One turn: the agent works, its closing message is posted, its commits are pushed. */
  async function turn(text, /** @type {any[]} */ commands = []) {
    const batch = commands.map((command) => command.ts);
    const earlier = cursor;
    if (batch.length > 0) cursor = batch.at(-1);
    await save({ status: 'running', begun: true, busy: true, cursor: position() });
    if (outcome && !closing) {
      // It ended in this moment: the commands wait for the next run.
      inbox.unshift(...commands);
      cursor = earlier;
      await save({ busy: lease.before?.busy ?? false, begun: turns > 0 || before !== null, cursor });
      return { status: 'interrupted', text: '' };
    }
    turnStarted = Date.now();
    turns++;
    let result;
    try {
      const say = async (what) => {
        const first = preamble;
        preamble = '';
        // A skill runs only when nothing stands before it.
        if (first && brief.isSkill(what, skill)) await agent.turn(first + 'Read this now. The next message says what to do.');
        return agent.turn(first && !brief.isSkill(what, skill) ? first + what : what);
      };
      try {
        result = await say(text);
      } catch (error) {
        if (!(error instanceof SessionLost) || outcome) throw error;
        preamble = await takeOver();
        result = await say(text);
      }
    } catch (error) {
      if (error instanceof LeaseLost) throw error;
      result = { status: 'failed', text: /** @type {Error} */ (error).message };
    }
    // It never began elsewhere: the next try has to say everything again.
    if (provider.elsewhere && !agent.id) preamble = text + '\n\n';
    turnStarted = 0;
    if (provider.app) approvals.refuse('It was answered in the app.');
    lastActive = Date.now();
    // A session's id can change; one that was cut short is told so when it goes on.
    await save({ agentSession: agent.id, busy: result.status === 'interrupted' && outcome !== null && !closing, cursor: position() });
    if (result.status === 'failed') await post('⚠️ **The agent stopped with an error.** ' + (result.text || 'It gave no reason.') + '\n\nWrite `' + prefix + ' continue` to try again.');
    else if (result.status === 'completed') {
      if (result.text || !(agent.url || provider.app)) await post(result.text);
      await announce(result.text);
    } else if (!outcome) await post('Stopped. Write `' + prefix + ' <message>` to go on.');
    // An agent elsewhere has only just heard of it.
    if (!agent.url) for (const one of batch) await slack.react(channel, one, result.status === 'completed' ? 'white_check_mark' : 'warning');
    await publish();
    return result;
  }

  async function announce(text) {
    if (work.feature.key === key || !work.feature.state.channel) return;
    for (const line of brief.milestones(text)) await post('**' + key + ' · ' + issue.summary + '**: ' + line, work.feature.state.channel);
  }

  async function remember(text) {
    summary = text.slice(0, SUMMARY);
    await save({ summary });
  }

  /** The ticket is done: its summary goes to the people of the feature. */
  async function handIn() {
    if (!summary || kind !== 'task' || work.feature.key === key || !work.feature.state.channel) return;
    await post('**' + key + ' · ' + issue.summary + '**: done\n' + summary, work.feature.state.channel);
  }

  /** The last ticket is often still writing its summary when the feature's session starts. */
  async function waitForSummaries() {
    const until = Date.now() + timing.closing * 1000;
    while (!outcome && Date.now() < until && work.tasks.some((task) => isOpen(task.session))) {
      await sleep(config.slack.pollSeconds * 1000);
      work = { ...work, tasks: (await loadWork({ ...context, issue, kind })).tasks };
    }
  }

  /** Post what an agent elsewhere left for people, one reader at a time. */
  let heard = before?.heard ?? '0';
  let goodbye = false;
  let listening = Promise.resolve();
  const listen = () => (listening = listening.catch(() => {}).then(hear));
  async function hear() {
    for (const { name, at, message } of agent?.answers && agent.id ? await collect({ git }, home(), agent.answers) : []) {
      const answer = at > heard ? agent.read(message) : null;
      if (answer) {
        await post(answer.text);
        await announce(answer.text);
        goodbye ||= answer.last;
        if (answer.last) await remember(answer.text);
        lastActive = Date.now();
      }
      if (at > heard) await save({ heard: (heard = at) });
      await discard({ git }, home(), name);
    }
  }

  /** Wait for the last words of an agent elsewhere. */
  async function farewell() {
    const until = Date.now() + timing.closing * 1000;
    while (true) {
      await listen().catch((error) => log.warn(error.message));
      if (goodbye || Date.now() > until) break;
      await sleep(config.slack.pollSeconds * 1000);
    }
    goodbye = false;
  }

  async function fallAsleep() {
    if (asleep) return;
    if (agent?.url) { await agent.turn(brief.leavePrompt(true)); await farewell(); }
    agent = null;
    asleep = Date.now();
    await save({ asleep, agentSession: null });
    await post('**Paused.** Nobody wrote for a while. Write `' + prefix + ' <message>` and a new session goes on from here.');
  }

  /** Push the branch. When others were faster, the agent sorts it out, once. */
  let asked = false;
  async function publish() {
    for (const clone of workspace.clones) {
      try {
        const state = await sync({ git, branch: work.branch }, clone);
        if (state === 'pushed') log.info('Pushed ' + work.branch + ' to ' + clone.name + '.');
        if (state === 'pushed' || state === 'nothing') { asked = false; continue; }
        if (asked || outcome) { await post('⚠️ `' + work.branch + '` in ' + clone.name + ' moved, and the commits here could not be combined with it. They are not pushed.'); continue; }
        asked = true;
        push({ step: 'sync', text: (workspace.clones.length > 1 ? 'In ' + clone.name + ': ' : '') + brief.behindPrompt(work.branch, state === 'dirty') });
      } catch (error) {
        log.warn(/** @type {Error} */ (error).message);
        await post('⚠️ The branch was not pushed. ' + /** @type {Error} */ (error).message);
      }
    }
  }

  /* -------------------------------------------------- Slack */

  let seen = before?.cursor ?? '0'; // the newest message this process dealt with
  let cursor = seen;                 // the newest one that no later process has to read again
  /** Move the cursor as far as the queue allows. */
  const position = () => (inbox.some((item) => item.step === 'command') ? cursor : (cursor = seen));

  async function poll() {
    if (outcome) return;
    await listen();
    if (outcome) return;
    await readChannel();
    if (!ready) { ready = true; lastActive = Date.now(); }
  }

  async function readChannel() {
    for (const message of await slack.history(channel, seen)) {
      const text = commandText(message, { prefix, bot });
      // When Slack fails here, the message is read again next time.
      const refusal = text === null ? null : await slack.refusal(message.user, { owner });
      if (outcome) return;
      seen = message.ts;
      if (text === null) continue;
      if (refusal) { await post('Not done: ' + refusal + '.'); continue; }
      const { real_name, name } = await slack.user(message.user);
      const from = real_name || name || 'Somebody';
      const word = text.toLowerCase();
      // Meant for work that is no longer running.
      if (word === 'stop' && Number(message.ts) * 1000 < startedAt - 1000) continue;
      lastActive = Date.now();
      if (word === '' || word === 'help') await post(help(prefix, skill));
      else if (word === 'status') await post(status());
      else if (word === 'stop') {
        if (agent?.url) await post('Stop it in [the Claude app](' + agent.url + ').');
        else if (!turnStarted) await post('Nothing is running.');
        else { approvals.refuse(from + ' stopped the work.'); question?.('Stop.'); agent.interrupt(); }
      } else if (word === 'end') finish('ended', from + ' ended the session.');
      else {
        const reply = approvals.answer(text, from);
        if (reply) await post(reply);
        else if (question) { question(text); await slack.react(channel, message.ts, 'eyes'); }
        else { push({ step: 'command', text, from, ts: message.ts }); await slack.react(channel, message.ts, 'eyes'); }
      }
    }
  }

  const status = () => [
    agent?.url ? '[Open the session](' + agent.url + ') to see what it does.' : turnStarted ? 'Working for ' + minutes(Date.now() - turnStarted) + (waitingForPeople() ? ', waiting for an answer in this channel.' : '.') : 'Waiting for a command.',
    '- Agent: ' + agentVersion + (person.name ? ', account of ' + person.name : ''),
    '- Branch: `' + work.branch + '` in ' + work.repositories.join(', '),
    ...(link ? ['- [Open it in the Claude app](' + link + ')'] : []),
    '- Commands in the queue: ' + inbox.length,
    ...(host.runUrl ? ['- [The run on GitHub](' + host.runUrl + ')'] : []),
  ].join('\n');

  /* -------------------------------------------------- lease and clock */

  let last = Date.now();
  async function beat() {
    if (Date.now() - last >= timing.beat * 1000) {
      last = Date.now();
      await save({ cursor: position() });
      if (outcome) return;
      const ticket = await jira.read(key, TICKET);
      if (roundOf(ticket) > round) { replaced = true; return finish('lost', 'A new run of the ticket started.'); }
      if (!doneAsked && ticket?.done) { doneAsked = true; push({ step: 'done', text: brief.donePrompt(provider.elsewhere) }); }
    }
    if (outcome) return;
    const age = Date.now() - startedAt - host.maxHours * 3_600_000;
    if (age > 0 && (!turnStarted || waitingForPeople() || age > timing.grace * 1000)) finish('relaunching', 'The session moves to a new machine.');
    if (ready && Date.now() - lastActive > host.idleMinutes * 60_000 && (!turnStarted || waitingForPeople())) {
      const wait = provider.elsewhere ? config.session.waitHours * 3_600_000 : 0;
      if (Date.now() - (asleep || Date.now()) >= wait) finish('parked', 'Nobody answered, so the session pauses.');
      else if (!asleep && !inbox.length) push({ step: 'sleep', text: '' });
    }
  }

  /** Repeat until the session ends. One failure is logged and tried again; a lost lease ends it. */
  async function every(ms, job) {
    while (!over) {
      try { await job(); } catch (error) {
        if (error instanceof LeaseLost) return finish('lost', 'Another process took over.');
        log.warn(/** @type {Error} */ (error).message);
      }
      const quiet = job === poll && Date.now() - lastActive > 600_000 ? 3 : 1;
      await sleep(ms * quiet);
    }
  }

  const stop = () => finish('stopped', 'The process was stopped.');
  process.once('SIGINT', stop).once('SIGTERM', stop);

  /* -------------------------------------------------- the session */

  let failure = null;
  try {
    every(Math.min(1000, timing.beat * 250), beat);
    work = { ...(await loadWork({ ...context, issue, kind })), elsewhere: provider.elsewhere };
    summary = before?.summary ?? '';
    await save({ summary, status: 'running', kind, provider: provider.id, person, run: host.runUrl, begun: before !== null, busy: before?.busy ?? false });
    workspace = await prepare({ git, server: host.server, dir, repositories: work.repositories, branch: work.branch, shared: provider.app ? { folder: path.join(host.home, 'repositories'), key } : null, base: config.git.base,
      // Commits in a public repository carry no email of a person.
      person: host.isPublic() ? { ...person, email: null } : person });

    work.local = workspace.clones[0].branch;

    if (kind === 'task' && work.repositories[0] !== host.repository) {
      const own = await published({ git }, workspace.clones[0], CONFIG_PATH);
      const { taskCommand } = parseConfig(own ?? '{}', work.repositories[0] + ' ' + CONFIG_PATH).agent;
      if (taskCommand !== DEFAULTS.agent.taskCommand) commands = { ...config, agent: { ...config.agent, taskCommand } };
    }

    let known = before?.agentSession && before.machine === host.machine() ? before.agentSession : null;
    // An agent elsewhere goes on without the bridge, until it is told to pause.
    if (provider.elsewhere) known = before?.status === 'parked' ? null : before?.agentSession || null;
    if (provider.elsewhere && before?.status !== 'parked') asleep = before?.asleep ?? 0;
    await save({ asleep });
    if (!asleep && (before?.agentSession || before?.asleep) && !known) preamble = await takeOver();
    else {
      try { await open(known); } catch (error) {
        if (!(error instanceof SessionLost)) throw error;
        preamble = await takeOver();
      }
    }

    if (!before) {
      const ts = await post(startMessage({ issue, work, person, version: agentVersion, warning: loginWarning ?? accountWarning(config.accounts.mode, credential), prefix, host }));
      seen = ts ?? String(startedAt / 1000);
      await save({ cursor: position() });
      if (work.feature.key !== key && work.feature.state.channel) await post('**' + key + ' · ' + issue.summary + '**: started' + (person.name ? ', run by ' + person.name : '') + '. [Its channel](https://slack.com/app_redirect?channel=' + channel + ').', work.feature.state.channel);
      if (kind === 'feature') await waitForSummaries();
      push({ step: 'first', text: brief.firstPrompt(work, commands, skill) });
    } else {
      if (before.status !== 'relaunching') await post('Back again' + (before.status === 'parked' ? '.' : ' after an interruption.'));
      if (loginWarning) await post('⚠️ ' + loginWarning);
      if (before.busy) push({ step: 'resume', text: brief.resumePrompt() });
    }
    if (issue.state.done) push({ step: 'done', text: brief.donePrompt(provider.elsewhere) });

    every(config.slack.pollSeconds * 1000, poll);
    while (!outcome) {
      const [next] = inbox;
      if (!next) { await new Promise((resolve) => { wake = () => resolve(null); if (inbox.length > 0 || outcome) resolve(null); }); continue; }
      if (Date.now() - startedAt > host.maxHours * 3_600_000) { finish('relaunching', ''); break; }
      const batch = [/** @type {any} */ (inbox.shift())];
      if (next.step === 'publish') { await publish(); continue; }
      if (next.step === 'sleep') { await fallAsleep(); continue; }
      if (asleep && next.step === 'done') { finish('ended', ''); break; }
      if (asleep) { preamble = await takeOver(); asleep = 0; await save({ asleep }); }
      if (next.step === 'command') {
        // Everything people wrote until now goes into one turn, but a skill runs alone.
        while (inbox[0]?.step === 'command' && !brief.isSkill(next.text, skill) && !brief.isSkill(inbox[0].text, skill)) batch.push(inbox.shift());
        await turn(brief.commandsPrompt(batch, skill), batch);
        continue;
      }
      const { status: how, text: said } = await turn(next.text);
      if (next.step === 'done' && how === 'completed' && said) await remember(said);
      if (next.step === 'done' && how !== 'interrupted') finish('ended', '');
    }
    // The disk goes away: what the agent knows is written down first.
    if (agent?.url) {
      if (outcome === 'parked' || replaced || (outcome === 'ended' && !doneAsked)) await agent.turn(brief.leavePrompt(outcome === 'parked'));
      if (outcome === 'parked' || outcome === 'ended') await farewell();
    } else if (!provider.elsewhere && host.ephemeral && turns > 0 && (outcome === 'parked' || outcome === 'relaunching')) {
      closing = true;
      const timer = setTimeout(() => agent.interrupt(), timing.closing * 1000);
      const { busy } = lease.state;
      await turn(brief.closingPrompt());
      clearTimeout(timer);
      await save({ busy });
    }
    if (outcome === 'ended' && doneAsked) await handIn();
  } catch (error) {
    if (error instanceof LeaseLost) outcome = 'lost';
    else { failure = error; outcome = 'parked'; }
  }

  /* -------------------------------------------------- the end */

  process.off('SIGINT', stop).off('SIGTERM', stop);
  const how = /** @type {string} */ (outcome);
  clearInterval(nag);
  await agent?.close().catch(() => {});
  if (host.ephemeral && workspace && (how !== 'lost' || replaced) && how !== 'stopped') await rescueAll();
  over = true;
  try {
    if (how === 'stopped') await lease.save({ beat: 0 }); // reads as crashed, so `tend` starts it again
    else if (how !== 'lost') await lease.save({ status: how, ...(seen !== '0' && { cursor: position() }) });
  } catch (error) { log.warn(/** @type {Error} */ (error).message); }
  if (failure) await complainLate(failure);
  if (how === 'ended') {
    await jira.label(key, 'remove').catch((error) => log.warn(error.message));
    await post('**Session ended.**' + (issue.state.done || doneAsked ? '' : ' For a new one, set the label again, or run the workflow with "restart".'));
    if (workspace && !(await remove({ git }, dir, workspace.clones).catch(() => false))) log.warn('Kept ' + dir + ': it holds work that is not pushed.');
  }
  if (how === 'parked' && !failure && !asleep) await post('**Paused.** Nobody wrote for a while. Write `' + prefix + ' <message>` to wake the session' + (host.actions ? '; that takes some minutes.' : ', and start it again on its machine.'));
  if (how === 'relaunching') {
    try {
      if (!host.actions) throw new Error('this machine cannot start the next one by itself');
      await host.dispatch(key);
    } catch (error) {
      await lease.save({ status: 'parked' });
      await post('**Paused.** The next run did not start: ' + /** @type {Error} */ (error).message + '. Run the workflow for ' + key + '.');
    }
  }
  log.info(key + ': ' + how);
  return /** @type {any} */ (how);

  /** The disk is thrown away now: what is not on GitHub yet goes to a branch of its own. */
  async function rescueAll() {
    for (const clone of workspace.clones) {
      try {
        const saved = await rescue({ git }, clone, 'ticket-relay/rescue/' + key + '-' + Date.now());
        if (saved) await post('⚠️ Work in ' + clone.name + ' that is not on `' + work.branch + '` was saved on the branch `' + saved + '`.');
      } catch (error) {
        await post('⚠️ Work in ' + clone.name + ' that was not pushed is lost. ' + /** @type {Error} */ (error).message);
      }
    }
  }

  async function complainLate(error) {
    await post('⚠️ **The session could not go on.** ' + error.message + '\n\nFix it, then run the workflow for ' + key + ' again, or write `' + prefix + ' continue`.').catch(() => {});
    throw error;
  }
}

const minutes = (ms) => (ms < 90_000 ? Math.round(ms / 1000) + ' seconds' : Math.round(ms / 60_000) + ' minutes');

const startMessage = ({ issue, work, person, version, warning, prefix, host }) => [
  '## ' + issue.key + ' · ' + issue.summary,
  '**Session started** · [Jira](' + issue.url + ')' + (host.runUrl ? ' · [run](' + host.runUrl + ')' : ''),
  '- Agent: ' + version + (person.name ? ', account of ' + person.name : ''),
  '- ' + (work.repositories.length > 1 ? 'Repositories: ' : 'Repository: ') + work.repositories.join(', '),
  '- Branch: `' + work.branch + '`',
  ...(warning ? ['', '⚠️ ' + warning] : []),
  '',
  'Write `' + prefix + ' <message>` here, not in a thread, to answer or give a command. `' + prefix + ' help` shows more. Anything else is just chat.',
].join('\n');

const help = (prefix, skill) => [
  '- `' + prefix + ' <message>`: an answer or a command for the agent. `' + prefix + ' ' + skill + 'name …` runs a skill.',
  '- `' + prefix + ' yes <code>` / `no <code> <why>`: answer a permission request.',
  '- `' + prefix + ' status`: what is going on.',
  '- `' + prefix + ' stop`: interrupt the current work. The session stays.',
  '- `' + prefix + ' end`: end the session.',
].join('\n');
