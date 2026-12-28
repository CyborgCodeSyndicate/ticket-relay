/** `codex app-server`. Every message is checked against the fields the real protocol schema requires. */
import fs from 'node:fs';
import path from 'node:path';
import readline from 'node:readline';
import { work } from './agent.mjs';

if (process.argv.includes('--version')) { console.log('codex-cli 0.163.0'); process.exit(); }
if (process.argv[2] !== 'app-server') { console.error('unexpected arguments'); process.exit(2); }

const REQUIRED = JSON.parse(fs.readFileSync(new URL('./codex-required.json', import.meta.url), 'utf8'));
const store = path.join(process.env.CODEX_HOME, 'threads');
fs.mkdirSync(store, { recursive: true });
const send = (message) => process.stdout.write(JSON.stringify(message) + '\n');
const waiting = new Map();
let count = 0;
let turn = null;
let loggedIn = Boolean(process.env.CODEX_ACCESS_TOKEN);
let ready = false;
const ask = (method, params) => new Promise((resolve) => { const id = 'server-' + ++count; waiting.set(id, resolve); send({ id, method, params }); });

const missing = (method, params) => (REQUIRED[method] ?? ['(unknown method)']).filter((name) => params?.[name] === undefined);
const load = (id) => JSON.parse(fs.readFileSync(path.join(store, id + '.json'), 'utf8'));

async function run(threadId, text) {
  const memory = [...load(threadId), text];
  fs.writeFileSync(path.join(store, threadId + '.json'), JSON.stringify(memory));
  const mine = turn;
  const common = { threadId, turnId: mine.id };
  const result = await work(text, {
    memory,
    ask: async (command) => {
      const { decision } = await ask('item/commandExecution/requestApproval', { ...common, itemId: 'i' + ++count, command, startedAtMs: Date.now() });
      await new Promise((resolve) => setTimeout(resolve, 200));
      return { decision, steered: mine.steered };
    },
    question: async () => {
      const { answers } = await ask('item/tool/requestUserInput', { ...common, itemId: 'i' + ++count, isBlocking: true, questions: [{ id: 'q1', header: 'Pick', question: 'Which one?', options: [{ label: 'red' }, { label: 'blue' }] }] });
      return answers.q1.answers[0];
    },
  });
  if (turn !== mine) return;
  turn = null;
  if (!result.failed) send({ method: 'item/completed', params: { ...common, completedAtMs: Date.now(), item: { type: 'agentMessage', id: 'm' + ++count, text: result.text } } });
  send({ method: 'turn/completed', params: { threadId, turn: { id: mine.id, items: [], status: result.failed ? 'failed' : 'completed', error: result.failed ? { message: result.text } : null } } });
}

const METHODS = {
  initialize: () => ({ userAgent: 'fake' }),
  'account/login/start': ({ type, apiKey }) => { loggedIn = type === 'apiKey' && Boolean(apiKey); fs.writeFileSync(path.join(process.env.CODEX_HOME, 'auth.json'), '{}'); return { type }; },
  'thread/start': () => { const id = 'thread-' + process.pid + '-' + ++count; fs.writeFileSync(path.join(store, id + '.json'), '[]'); return { thread: { id } }; },
  'thread/resume': ({ threadId }) => { load(threadId); return { thread: { id: threadId } }; },
  'turn/start': ({ threadId, input }) => {
    if (!loggedIn) throw new Error('not logged in');
    turn = { id: 'turn-' + ++count, steered: '' };
    run(threadId, input[0].text);
    return { turn: { id: turn.id, items: [], status: 'inProgress' } };
  },
  'turn/steer': ({ expectedTurnId, input }) => { if (turn?.id !== expectedTurnId) throw new Error('no such turn'); turn.steered = input[0].text; return { turnId: turn.id }; },
  'turn/interrupt': ({ threadId, turnId }) => {
    if (turn?.id !== turnId) throw new Error('no such turn');
    turn = null;
    send({ method: 'turn/completed', params: { threadId, turn: { id: turnId, items: [], status: 'interrupted' } } });
    return {};
  },
};

readline.createInterface({ input: process.stdin }).on('line', (line) => {
  const { id, method, params, result } = JSON.parse(line);
  if (method === 'initialized') { ready = true; return; }
  if (!method) { waiting.get(id)?.(result); waiting.delete(id); return; }
  const lacks = missing(method, params);
  if (lacks.length > 0) return send({ id, error: { code: -32600, message: method + ' lacks ' + lacks.join(', ') } });
  if (method !== 'initialize' && !ready) return send({ id, error: { code: -32600, message: 'not initialized' } });
  try { send({ id, result: METHODS[method](params) }); } catch (error) { send({ id, error: { code: -32600, message: error.message } }); }
}).on('close', () => process.exit());
