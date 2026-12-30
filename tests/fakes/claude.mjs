/** `claude -p` as Ticket Relay uses it: same flags, same hook protocol, same result, same errors. */
import { execSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { work } from './agent.mjs';

const args = process.argv.slice(2);
if (args.includes('--remote-control') || args[0] === 'auth') await (await import('./claude-app.mjs')).run(args);
if (args.includes('--version')) { console.log('2.1.355 (Claude Code)'); process.exit(); }
const flags = {};
const VALUED = ['--output-format', '--permission-mode', '--settings', '--append-system-prompt', '--allowedTools', '--disallowedTools', '--name', '--session-id', '--resume', '--model'];
while (args.length > 0) {
  const flag = args.shift();
  if (flag === '-p') flags.print = true;
  else if (flag === '--add-dir') while (args[0] && !args[0].startsWith('--')) args.shift();
  else if (VALUED.includes(flag)) flags[flag] = args.shift();
  else { console.error("error: unknown option '" + flag + "'"); process.exit(1); }
}
if (!process.env.CLAUDE_CODE_OAUTH_TOKEN && !process.env.ANTHROPIC_API_KEY) { console.error('not logged in'); process.exit(1); }

let prompt = '';
for await (const part of process.stdin) prompt += part;
const store = path.join(process.env.HOME ?? process.env.USERPROFILE, 'fake-claude');
fs.mkdirSync(store, { recursive: true });
const id = flags['--resume'] ?? flags['--session-id'];
const file = path.join(store, id + '.json');
if (flags['--resume'] && !fs.existsSync(file)) { console.error('No conversation found with session ID: ' + id); process.exit(1); }
if (flags['--session-id'] && fs.existsSync(file)) { console.error('Error: Session ID ' + id + ' is already in use.'); process.exit(1); }
const memory = flags['--resume'] ? JSON.parse(fs.readFileSync(file, 'utf8')) : [];
memory.push(prompt);
fs.writeFileSync(file, JSON.stringify(memory));

const result = await work(prompt, {
  memory,
  async ask(command) {
    if (flags['--permission-mode'] === 'bypassPermissions') return { behavior: 'allow' };
    const hook = JSON.parse(flags['--settings']).hooks.PermissionRequest[0].hooks[0];
    const input = JSON.stringify({ session_id: id, hook_event_name: 'PermissionRequest', tool_name: 'Bash', tool_input: { command } });
    const out = execSync(hook.command, { input, encoding: 'utf8', timeout: hook.timeout * 1000 });
    return out.trim() ? JSON.parse(out).hookSpecificOutput.decision : { behavior: 'deny', message: 'no answer' };
  },
  question: async () => 'nothing',
});
console.log(JSON.stringify({ type: 'result', subtype: 'success', is_error: result.failed === true, result: result.text, session_id: id }));
process.exit(result.failed ? 1 : 0);
