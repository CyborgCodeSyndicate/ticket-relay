// @ts-check
/**
 * Codex: `codex app-server`, one process for the whole session, spoken to in
 * JSON lines. Unlike `codex exec` it can ask for permission and wait.
 */

import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline';
import { SessionLost, start, stop, version } from './process.mjs';

/** @type {import('./index.mjs').Provider} */
export const codex = {
  id: 'codex',
  skillPrefix: '$',
  version: (env) => version('codex', env),

  credential(secret) {
    const [, name, value] = /^(CODEX_ACCESS_TOKEN|OPENAI_API_KEY|CODEX_API_KEY)=(.+)$/s.exec(secret) ?? [, null, secret];
    if (name ? name !== 'CODEX_ACCESS_TOKEN' : value.startsWith('sk-')) return { kind: 'apiKey', env: {}, apiKey: value };
    return { kind: 'accessToken', env: { CODEX_ACCESS_TOKEN: value } };
  },

  async open(options) {
    const own = options.credential.kind !== 'machine';
    const env = { ...options.env };
    if (own) {
      // A home of its own: this login must not replace the one on the machine.
      env.CODEX_HOME = path.join(options.privateDir, 'codex');
      fs.mkdirSync(env.CODEX_HOME, { recursive: true, mode: 0o700 });
      fs.writeFileSync(path.join(env.CODEX_HOME, 'config.toml'), '[projects.' + JSON.stringify(options.cwd) + ']\ntrust_level = "trusted"\n');
    }
    const settings = {
      cwd: options.cwd,
      developerInstructions: options.rules,
      ...(options.approvals === 'never'
        ? { approvalPolicy: 'never', sandbox: 'danger-full-access' }
        : { approvalPolicy: 'on-request', sandbox: 'workspace-write', config: { sandbox_workspace_write: { network_access: true } } }),
    };
    const items = new Map();
    let peer = null;
    let running = null; // { turnId, text, finish }

    async function connect(threadId) {
      const child = start('codex', ['app-server', ...options.args], { cwd: options.cwd, env });
      const next = talk(child, {
        onNotification,
        onRequest,
        onExit(reason) {
          if (peer === next) peer = null;
          running?.finish({ status: running.stopped ? 'interrupted' : 'failed', text: 'Codex stopped unexpectedly. ' + reason });
        },
      });
      try {
        await next.call('initialize', { clientInfo: { name: 'ticket_relay', title: 'Ticket Relay', version: '0.1.0' } });
        next.notify('initialized');
        if (options.credential.apiKey) await next.call('account/login/start', { type: 'apiKey', apiKey: options.credential.apiKey });
        let thread;
        if (threadId) {
          try {
            ({ thread } = await next.call('thread/resume', { threadId, ...settings }));
          } catch (error) {
            throw next.alive() ? new SessionLost(threadId) : error;
          }
        } else ({ thread } = await next.call('thread/start', settings));
        peer = next;
        return thread.id;
      } catch (error) {
        stop(child);
        throw error;
      }
    }

    function onNotification(method, params) {
      if (params?.item) items.set(params.item.id, params.item);
      if (!running || params?.threadId !== session.id) return;
      if (method === 'item/completed' && params.item.type === 'agentMessage') running.text = params.item.text;
      if (method === 'turn/completed') {
        const { status, error } = params.turn;
        running.finish({ status: status === 'completed' || status === 'interrupted' ? status : 'failed', text: error?.message ?? running.text });
      }
    }

    async function onRequest(method, params) {
      if (method === 'item/commandExecution/requestApproval' || method === 'item/fileChange/requestApproval' || method === 'item/permissions/requestApproval') {
        const { allow, reason } = await options.onApproval(describe(method, params, items.get(params.itemId)));
        // "decline" carries no words, so the reason is handed to the running turn.
        if (!allow && reason && peer && running?.turnId) {
          peer.call('turn/steer', { threadId: session.id, expectedTurnId: running.turnId, input: [{ type: 'text', text: 'The request was refused: ' + reason }] }).catch(() => {});
        }
        if (method === 'item/permissions/requestApproval') return { permissions: allow ? params.permissions : {}, scope: 'turn' };
        return { decision: allow ? 'accept' : 'decline' };
      }
      if (method === 'item/tool/requestUserInput') {
        const text = params.questions.map(({ question, options: choices }) => question + (choices ?? []).map((choice) => '\n- ' + choice.label).join('')).join('\n\n');
        const answer = await options.onQuestion(text);
        return { answers: Object.fromEntries(params.questions.map(({ id }) => [id, { answers: [answer] }])) };
      }
      if (method === 'mcpServer/elicitation/request') return { action: 'decline', content: null };
      throw new Error('Not supported: ' + method);
    }

    const session = {
      id: '',
      async turn(text) {
        if (!peer) await connect(session.id);
        return await new Promise((resolve, reject) => {
          running = { text: '', turnId: null, stopped: false, finish(result) { running = null; items.clear(); resolve(result); } };
          const mine = running;
          peer.call('turn/start', { threadId: session.id, input: [{ type: 'text', text }] }).then(({ turn }) => {
            mine.turnId = turn.id;
            if (mine.stopped) session.interrupt();
          }, (error) => { if (running === mine) { running = null; reject(error); } });
        });
      },
      interrupt() {
        if (!running || running.asked) return;
        running.stopped = true;
        running.asked = running.turnId !== null;
        const mine = running;
        if (mine.turnId && peer) peer.call('turn/interrupt', { threadId: session.id, turnId: mine.turnId }).catch(() => {});
        // It may hang while it waits for an answer: then the process goes.
        setTimeout(() => { if (running === mine) peer?.stop(); }, 5000).unref();
      },
      async close() {
        peer?.stop();
        if (own) fs.rmSync(path.join(env.CODEX_HOME ?? '', 'auth.json'), { force: true });
      },
    };
    session.id = await connect(options.sessionId);
    return session;
  },
};

function describe(method, params, item) {
  const why = params.reason ? params.reason + '\n' : '';
  if (method === 'item/commandExecution/requestApproval') {
    const network = params.networkApprovalContext;
    return { tool: network ? 'network access' : 'command', detail: why + (network ? network.protocol + '://' + network.host + '\n' : '') + (params.command ?? item?.command ?? '') };
  }
  if (method === 'item/fileChange/requestApproval') {
    return { tool: 'file change', detail: why + (item?.changes ?? []).map((change) => change.path).join('\n') + (params.grantRoot ? '\nand everything below ' + params.grantRoot : '') };
  }
  return { tool: 'more access', detail: why + JSON.stringify(params.permissions, null, 2) };
}

/** JSON-RPC over the child's standard input and output, one message a line. */
function talk(child, { onNotification, onRequest, onExit }) {
  const waiting = new Map();
  let count = 0;
  let errors = '';
  let alive = true;
  const send = (message) => child.stdin.write(JSON.stringify(message) + '\n');
  const end = (reason) => {
    if (!alive) return;
    alive = false;
    for (const { reject } of waiting.values()) reject(new Error('Codex stopped: ' + reason));
    onExit(reason);
  };
  child.stderr.setEncoding('utf8').on('data', (text) => (errors = (errors + text).slice(-1500)));
  child.on('error', (error) => end(error.message));
  child.on('close', (code) => end('Exit code ' + code + '. ' + errors.trim()));
  readline.createInterface({ input: child.stdout }).on('line', async (line) => {
    let message;
    try { message = JSON.parse(line); } catch { return; }
    if (message.method && message.id !== undefined) {
      try {
        send({ id: message.id, result: await onRequest(message.method, message.params) });
      } catch (error) {
        send({ id: message.id, error: { code: -32601, message: /** @type {Error} */ (error).message } });
      }
    } else if (message.method) onNotification(message.method, message.params);
    else {
      const call = waiting.get(message.id);
      waiting.delete(message.id);
      if (message.error) call?.reject(new Error('Codex: ' + message.error.message));
      else call?.resolve(message.result);
    }
  });
  return {
    call: (method, params) => new Promise((resolve, reject) => {
      if (!alive) return reject(new Error('Codex is not running.'));
      const id = ++count;
      waiting.set(id, { resolve, reject });
      send({ id, method, params });
    }),
    notify: (method) => send({ method }),
    alive: () => alive,
    stop: () => stop(child),
  };
}
