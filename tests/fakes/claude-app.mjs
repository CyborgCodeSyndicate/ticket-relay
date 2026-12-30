/**
 * The interactive `claude` as Ticket Relay uses it: a terminal that takes a pasted text and Enter, stops with Escape,
 * and tells its hooks what happens. Files in <home>/fake-claude play the outside world:
 *   login.json   what `claude auth status` says      question   it asks something before it starts
 *   app-*        somebody writes this in the Claude app     started.jsonl   how it was started
 */
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { work } from './agent.mjs';

const store = path.join(process.env.HOME, 'fake-claude');
const file = (name) => path.join(store, name);

export async function run(args) {
  fs.mkdirSync(store, { recursive: true });
  if (args[0] === 'auth') {
    const state = fs.existsSync(file('login.json')) ? JSON.parse(fs.readFileSync(file('login.json'), 'utf8'))
      : { loggedIn: true, authMethod: 'claude.ai', loginExpiresAt: new Date(Date.now() + 20 * 86_400_000).toISOString() };
    console.log(JSON.stringify(state));
    process.exit(state.loggedIn ? 0 : 1);
  }
  const value = (flag) => (args.includes(flag) ? args[args.indexOf(flag) + 1] : undefined);
  fs.appendFileSync(file('started.jsonl'), JSON.stringify({ args, cwd: process.cwd(), env: Object.keys(process.env) }) + '\n');
  if (!process.stdin.isTTY || !process.stdout.isTTY) { console.error('needs a terminal'); process.exit(1); }
  if (process.env.CLAUDE_CODE_OAUTH_TOKEN || process.env.ANTHROPIC_API_KEY) { console.error('Remote Control needs a claude.ai login'); process.exit(1); }
  if (fs.existsSync(file('question'))) { console.log('Do you trust the files in this folder?'); await new Promise(() => setInterval(() => {}, 1000)); }
  const resume = value('--resume');
  const id = resume ?? value('--session-id');
  const saved = file(id + '.json');
  if (resume && !fs.existsSync(saved)) { console.log('No conversation found with session ID: ' + id); process.exit(1); }
  const memory = resume ? JSON.parse(fs.readFileSync(saved, 'utf8')) : [];

  const { hooks } = JSON.parse(value('--settings'));
  const hook = (event, more = {}) => new Promise((resolve) => {
    const child = spawn(hooks[event][0].hooks[0].command, { shell: true, env: { ...process.env, CLAUDE_CODE_BRIDGE_SESSION_ID: 'session_app1' }, stdio: ['pipe', 'pipe', 'ignore'] });
    let out = '';
    child.stdout.on('data', (text) => (out += text)).on('end', () => resolve(out.trim()));
    child.stdin.end(JSON.stringify({ session_id: id, hook_event_name: event, ...more }));
  });

  let running = null;
  const waiting = [];
  async function submit(prompt) {
    if (running) return waiting.push(prompt);
    const own = (running = {});
    memory.push(prompt);
    fs.writeFileSync(saved, JSON.stringify(memory));
    await hook('UserPromptSubmit', { prompt });
    const result = await work(prompt, { memory, question: async () => '', ask: async (command) => JSON.parse(await hook('PermissionRequest', { tool_name: 'Bash', tool_input: { command } })).hookSpecificOutput.decision });
    if (running !== own) return;
    running = null;
    if (result.failed) await hook('StopFailure', { error: 'rate_limit', last_assistant_message: result.text });
    else await hook('Stop', { last_assistant_message: result.text });
    if (waiting.length > 0) submit(waiting.shift());
  }

  let line = '';
  let pasting = false;
  process.stdin.setRawMode(true).setEncoding('utf8').on('data', (data) => {
    for (const part of data.split(/(\x1b\[20[01]~|\r|\x1b)/)) {
      if (part === '\x1b[200~') pasting = true;
      else if (part === '\x1b[201~') pasting = false;
      else if (part === '\r' && !pasting) { if (line) submit(line); line = ''; }
      else if (part === '\x1b') { if (running) { running = null; hook('Interrupt', { source: 'user', reason: 'stop' }); } }
      else line += part;
    }
  });
  process.stdout.write('\x1b[?2004hClaude Code\n');
  setInterval(() => {
    for (const name of fs.readdirSync(store).filter((name) => name.startsWith('app-'))) {
      const text = fs.readFileSync(file(name), 'utf8');
      fs.rmSync(file(name));
      submit(text);
    }
  }, 100);
  await hook('SessionStart', { source: resume ? 'resume' : 'startup' });
  await new Promise(() => {});
}
