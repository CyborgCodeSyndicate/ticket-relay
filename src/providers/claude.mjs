// @ts-check
/**
 * Claude Code: the unmodified command line program, one process for each turn.
 *
 * What needs permission goes through a PermissionRequest hook, which asks this
 * process over localhost and waits, for days if it must.
 */

import { randomBytes, randomUUID } from 'node:crypto';
import http from 'node:http';
import { fileURLToPath } from 'node:url';
import { SessionLost, start, stop, version } from './process.mjs';

const HOOK = fileURLToPath(new URL('./claude-hook.mjs', import.meta.url));
const WEEK = 604_800;
/** Local git bookkeeping needs no question; pushing is not the agent's job. */
const ALLOWED = ['add', 'commit', 'status', 'diff', 'log', 'show'].map((verb) => 'Bash(git ' + verb + ':*)');

/** @type {import('./index.mjs').Provider} */
export const claude = {
  id: 'claude',
  skillPrefix: '/',
  version: (env) => version('claude', env),

  credential(secret) {
    const [, name, value] = /^(CLAUDE_CODE_OAUTH_TOKEN|ANTHROPIC_API_KEY)=(.+)$/s.exec(secret) ?? [, null, secret];
    if (name === 'CLAUDE_CODE_OAUTH_TOKEN' || (!name && value.startsWith('sk-ant-oat'))) return { kind: 'subscription', env: { CLAUDE_CODE_OAUTH_TOKEN: value } };
    if (name === 'ANTHROPIC_API_KEY' || value.startsWith('sk-ant-api')) return { kind: 'apiKey', env: { ANTHROPIC_API_KEY: value } };
    throw new Error('The Claude secret is neither a token from `claude setup-token` nor an API key.');
  },

  async open(options) {
    const token = randomBytes(24).toString('hex');
    const server = await listen(token, options.onApproval);
    const address = /** @type {import('node:net').AddressInfo} */ (server.address());
    const env = { ...options.env, TICKET_RELAY_HOOK: 'http://127.0.0.1:' + address.port + '/', TICKET_RELAY_HOOK_TOKEN: token };
    const hook = { type: 'command', command: quote(process.execPath) + ' ' + quote(HOOK), timeout: WEEK };
    let resume = options.sessionId !== null;
    let child = null;
    let stopped = false;

    const session = {
      id: options.sessionId ?? randomUUID(),
      async turn(text) {
        const args = [
          '-p', '--output-format', 'json',
          '--permission-mode', options.approvals === 'never' ? 'bypassPermissions' : 'acceptEdits',
          '--settings', JSON.stringify({ hooks: { PermissionRequest: [{ matcher: '', hooks: [hook] }] } }),
          '--append-system-prompt', options.rules,
          '--allowedTools', ALLOWED.join(','),
          // Nobody sits at a dialog: questions are asked in the closing message.
          '--disallowedTools', 'AskUserQuestion,EnterPlanMode',
          ...(options.dirs.length > 0 ? ['--add-dir', ...options.dirs] : []),
          '--name', options.title,
          resume ? '--resume' : '--session-id', session.id,
          ...options.args,
        ];
        stopped = false;
        child = start('claude', args, { cwd: options.cwd, env });
        const { code, out, err } = await finish(child, text);
        child = null;
        const result = parse(out);
        if (!result && /No conversation found/i.test(err + out)) throw new SessionLost(session.id);
        resume = true;
        if (stopped) return { status: 'interrupted', text: result?.result ?? '' };
        if (!result) return { status: 'failed', text: 'Claude Code ended without an answer (exit code ' + code + '). ' + err.trim().slice(-1500) };
        session.id = result.session_id ?? session.id;
        const good = result.is_error !== true && result.subtype === 'success';
        return { status: good ? 'completed' : 'failed', text: result.result || (good ? '' : 'Claude Code stopped: ' + (result.subtype ?? 'unknown reason')) };
      },
      interrupt() {
        if (!child || stopped) return;
        stopped = true;
        stop(child);
      },
      async close() {
        session.interrupt();
        server.closeAllConnections();
        server.close();
      },
    };
    return session;
  },
};

const quote = (text) => '"' + text + '"';

function finish(child, input) {
  return new Promise((resolve) => {
    let out = '';
    let err = '';
    child.stdout.setEncoding('utf8').on('data', (text) => (out += text));
    child.stderr.setEncoding('utf8').on('data', (text) => (err = (err + text).slice(-20_000)));
    child.on('error', (error) => resolve({ code: null, out, err: error.message }));
    child.on('close', (code) => resolve({ code, out, err }));
    child.stdin.end(input);
  });
}

function parse(out) {
  try {
    const value = JSON.parse(out);
    return Array.isArray(value) ? value.findLast((message) => message.type === 'result') : value;
  } catch {
    return null;
  }
}

/** Receives the hook's requests, and answers each when a person did. */
function listen(token, onApproval) {
  const server = http.createServer(async (incoming, response) => {
    if (incoming.headers.authorization !== 'Bearer ' + token) return response.writeHead(403).end();
    let body = '';
    for await (const part of incoming) body += part;
    try {
      const { tool_name: tool, tool_input: input } = JSON.parse(body);
      const { allow, reason } = await onApproval({ tool, detail: input?.command ?? JSON.stringify(input, null, 2) });
      response.end(JSON.stringify(allow ? { behavior: 'allow' } : { behavior: 'deny', message: reason }));
    } catch (error) {
      response.writeHead(500).end(/** @type {Error} */ (error).message);
    }
  });
  return /** @type {Promise<http.Server>} */ (new Promise((resolve, reject) => {
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => resolve(server));
  }));
}
