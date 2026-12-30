// @ts-check
/**
 * Claude Code on Anthropic's own machines. The session is in the Claude app, where people can open it.
 *
 * It is started through the API trigger of a scheduled task that belongs to the person. Nothing can be sent to
 * it or read from it afterwards. So it answers in a Slack thread, through its Slack connector, and the bridge
 * repeats that in the channel. Between two steps it waits for news: the bridge writes them to a git reference
 * that is no branch.
 */

import { randomBytes } from 'node:crypto';
import fs from 'node:fs';
import { request } from '../http.mjs';

const API = () => process.env.TICKET_RELAY_CLAUDE_API ?? 'https://api.anthropic.com';

/** @type {import('./index.mjs').Provider} */
export const claudeCloud = {
  id: 'claude-cloud',
  elsewhere: true,
  skillPrefix: '/',
  version: () => 'Claude Code in the Claude app',

  credential(secret) {
    if (!secret.startsWith('sk-ant-oat')) throw new Error('The secret for the Claude app is not the token of a scheduled task. It starts with `sk-ant-oat`.');
    return { kind: 'subscription', env: {}, apiKey: secret };
  },

  async open({ sessionId, credential, task, place, news }) {
    const id = /(?:^|\/)(trig_\w+)(?:\/fire)?$/.exec(task ?? '')?.[1];
    if (!id) throw new Error('No scheduled task is known for this person. Put its Fire URL into the configuration as `cloudTask`.');
    if (!credential.apiKey) throw new Error('Sessions in the Claude app need the token of a scheduled task; `"accounts": { "mode": "machine" }` has none.');
    // The second half names the reference, so that a session that was replaced hears nothing more.
    let [session, name = '', thread = ''] = (sessionId ?? '').split('#');
    const reference = () => 'refs/ticket-relay/' + place.key + '-' + name;

    return {
      get id() { return session && [session, name, thread].join('#'); },
      get thread() { return thread; },
      get url() { return session && 'https://claude.ai/code/' + session; },
      async turn(text, messages = []) {
        if (session) {
          await news(reference(), JSON.stringify(messages.length > 0 ? { messages } : { text }));
          return { status: 'completed', text: '' };
        }
        name = randomBytes(6).toString('hex');
        thread = await place.thread();
        const response = await request(API() + '/v1/claude_code/routines/' + id + '/fire', {
          method: 'POST',
          headers: { authorization: 'Bearer ' + credential.apiKey, 'anthropic-version': '2026-10-21', 'content-type': 'application/json' },
          body: JSON.stringify({ text: (rules({ ...place, thread, reference: reference() }) + '\n\n' + text).slice(0, 65_000) }),
        }, { safe: false });
        const answer = await response.json().catch(() => ({}));
        if (!response.ok || !answer.claude_code_session_id) {
          const hint = { 401: ' The token does not belong to this task.', 404: ' The task does not exist.', 429: ' Too many sessions were started in the last hour.' }[response.status] ?? '';
          return { status: 'failed', text: 'Claude did not start the session (HTTP ' + response.status + ').' + hint + ' ' + (answer.error?.message ?? '') };
        }
        session = answer.claude_code_session_id;
        return { status: 'completed', text: '**[Open the session in the Claude app](https://claude.ai/code/' + session + ')**\nClaude answers here and there. If it needs a permission, it asks in the app.' };
      },
      interrupt() {},
      async close() {},
    };
  },
};

const file = (name) => fs.readFileSync(new URL('../../plugin/skills/remote-session/' + name, import.meta.url), 'utf8');

/** The rules themselves, for a session without the plugin: its skill, and its script to save. */
const written = () => file('SKILL.md').replace(/^---\n.*?\n---\n+/s, '')
  .replace('The script `scripts/wait.sh` beside this file is', 'The script /tmp/ticket-relay-wait.sh is').replace('"${CLAUDE_SKILL_DIR}/scripts/wait.sh"', '/tmp/ticket-relay-wait.sh') +
  '\nSave it there first, once:\n\n```sh\n' + file('scripts/wait.sh') + '```\n\nThe values:';

/** What the session has to know, because no bridge stands beside it. */
export const rules = ({ title, channel, thread, branch, base, silence, reference, repositories, home, plugin }) => [
  // The plugin's hook reads this line.
  'Ticket Relay session: ' + title.replace(/["\\`\s]+/g, ' ').slice(0, 120).trim(),
  '',
  plugin
    ? 'Load the skill `ticket-relay:remote-session` before anything else, and work as it says until this session ends. If you do not have it, post "Relay, last: The plugin of Ticket Relay is missing in this session." in the Slack thread below, and end your turn. Its values:'
    : written(),
  '- branch: ' + branch,
  '- base: ' + (base ? 'origin/' + base : 'the default branch'),
  '- repositories: ' + [home, ...repositories.filter((name) => name !== home)].join(', '),
  '- Slack channel: ' + channel,
  '- Slack thread: ' + thread,
  '- news reference: ' + reference,
  '- silence: ' + silence,
  '',
  'Your work:',
].join('\n');
