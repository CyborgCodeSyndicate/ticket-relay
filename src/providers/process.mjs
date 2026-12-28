// @ts-check
/** Starting and stopping an agent's command line program. */

import { spawn, spawnSync } from 'node:child_process';

export class SessionLost extends Error {}

/** The program for a provider; TICKET_RELAY_CLAUDE_BIN / _CODEX_BIN may replace it, as a JSON list. */
export function program(name) {
  const own = process.env['TICKET_RELAY_' + name.toUpperCase() + '_BIN'];
  const [file, ...first] = own ? JSON.parse(own) : [name];
  // On Windows npm installs a .cmd file, which only a shell can start.
  return { file, first, shell: !own && process.platform === 'win32' && name === 'codex' };
}

export function start(name, args, { cwd, env }) {
  const { file, first, shell } = program(name);
  const quoted = shell ? args.map((arg) => (/[\s"&|<>^%]/.test(arg) ? '"' + arg.replace(/"/g, '\\"') + '"' : arg)) : args;
  // Its own process group, so that stopping it also stops what it started.
  const child = spawn(file, [...first, ...quoted], { cwd, env, shell, stdio: ['pipe', 'pipe', 'pipe'], detached: process.platform !== 'win32', windowsHide: true });
  child.stdin.on('error', () => {});
  return child;
}

export function version(name, env) {
  const { file, first, shell } = program(name);
  const found = spawnSync(file, [...first, '--version'], { env, shell, encoding: 'utf8', timeout: 20_000, windowsHide: true });
  if (found.status !== 0) throw new Error('`' + name + '` is not installed on this machine, or does not start.');
  return found.stdout.trim().split('\n')[0];
}

/** Ask it to stop, and make it stop ten seconds later. */
export function stop(child) {
  if (child.exitCode !== null || child.signalCode !== null || !child.pid) return;
  if (process.platform === 'win32') {
    spawnSync('taskkill', ['/T', '/F', '/PID', String(child.pid)], { windowsHide: true });
    return;
  }
  const send = (signal) => { try { process.kill(-child.pid, signal); } catch { /* already gone */ } };
  send('SIGINT');
  const timer = setTimeout(() => send('SIGKILL'), 10_000);
  child.once('exit', () => clearTimeout(timer));
}
