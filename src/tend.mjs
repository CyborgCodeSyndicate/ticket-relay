// @ts-check
/** `tend`, on a schedule: wakes paused sessions somebody wrote to, and starts again what crashed or never began. */

import { OPEN_LABEL } from './jira.mjs';
import { commandText } from './slack.mjs';
import { isLive, isOpen } from './state.mjs';

/** Written by `tend` only: { message, tries, since }, so that nothing is woken twice for the same reason. */
const TEND = 'ticket-relay-tend';
const TRIES = 3;
const DAY = 86_400_000;

/** @returns {Promise<string[]>} the tickets whose workflow was started */
export async function tend({ jira, slack, config, host, log }) {
  const keys = await jira.search('labels = "' + OPEN_LABEL + '"');
  if (keys.length === 0) return [];
  // A run that still waits for a runner has not started its session yet.
  const active = (await host.activeRuns()).join(' ').split(/[^A-Z0-9_-]+/);
  const { user_id: bot } = await slack.me();
  const started = [];

  for (const key of keys) {
    try {
      const { session, state } = await jira.ticket(key);
      if ((session && !isOpen(session)) || isLive(session, host.timing) || active.includes(key)) continue;
      let before = (await jira.read(key, TEND)) ?? {};
      if (Date.now() - (before.since ?? 0) > DAY) before = { message: before.message, tries: 0, since: Date.now() };

      if (session?.status === 'parked') {
        const oldest = [session.cursor ?? '0', before.message ?? '0'].sort().at(-1);
        const message = await newestCommand(state.channel, oldest, session);
        if (!message) continue;
        await jira.write(key, TEND, { message, tries: 0, since: Date.now() });
      } else {
        if (before.tries >= TRIES) continue;
        const tries = before.tries + 1;
        await jira.write(key, TEND, { ...before, tries });
        if (tries === TRIES) await slack.post(state.channel, '⚠️ This session stopped unexpectedly ' + TRIES + ' times today. This is the last automatic start; after that, run the workflow by hand.');
      }
      await host.dispatch(key);
      started.push(key);
      log.info('Started the workflow for ' + key + ' (' + (session?.status ?? 'never began') + ').');
    } catch (error) {
      log.warn(key + ': ' + /** @type {Error} */ (error).message);
    }
  }
  return started;

  /** The newest command after `oldest` by somebody who may give one. */
  async function newestCommand(channel, oldest, session) {
    const messages = await slack.history(channel, oldest);
    const owner = config.slack.commands === 'owner' ? (await slack.userByEmail(session.person?.email)).id : null;
    for (const message of messages.reverse()) {
      if (commandText(message, { prefix: config.slack.prefix, bot }) !== null && !(await slack.refusal(message.user, { owner }))) return message.ts;
    }
    return null;
  }
}
