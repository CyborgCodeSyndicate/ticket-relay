// @ts-check
/**
 * Claude Code: the unmodified command line program, one process for each turn.
 *
 * What needs permission goes through a PermissionRequest hook, which asks this
 * process over localhost and waits, for days if it must.
 */

import { randomUUID } from 'node:crypto';
import { hookServer } from './hooks.mjs';
import { SessionLost, start, stop, version } from './process.mjs';

/** Local git bookkeeping needs no question; pushing is not the agent's job. */
export const ALLOWED = ['add', 'commit', 'status', 'diff', 'log', 'show'].map((verb) => 'Bash(git ' + verb + ':*)');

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
    const hooks = await hookServer(['PermissionRequest'], options.onApproval);
    const env = { ...options.env, ...hooks.env };
    let resume = options.sessionId !== null;
    let child = null;
    let stopped = false;

    const session = {
      id: options.sessionId ?? randomUUID(),
      async turn(text) {
        const args = [
          '-p', '--output-format', 'json',
          '--permission-mode', options.approvals === 'never' ? 'bypassPermissions' : 'acceptEdits',
          '--settings', hooks.settings,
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
        hooks.close();
      },
    };
    return session;
  },
};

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
