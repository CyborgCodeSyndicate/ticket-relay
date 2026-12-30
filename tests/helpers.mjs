/** A small organization to test in: services, a Git server made of folders, and real `ticket-relay` processes. */

import { execFileSync, spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { seal } from '../src/seal.mjs';
import { startServices } from './fakes/services.mjs';

const root = fileURLToPath(new URL('..', import.meta.url));
const fake = (name) => JSON.stringify([process.execPath, path.join(root, 'tests', 'fakes', name + '.mjs')]);

export const SECRETS = { claude: 'sk-ant-oat01-ana', codex: 'sk-ana' };

export async function organization(t, { provider = 'claude', config = {}, repositories = ['shop'], hosted = false } = {}) {
  const folder = fs.mkdtempSync(path.join(os.tmpdir(), 'ticket-relay-'));
  const services = await startServices();
  const children = new Set();
  t.after(async () => {
    await Promise.all([...children].map((child) => new Promise((resolve) => { child.once('close', resolve); child.kill('SIGKILL'); })));
    services.close();
    // On Windows a program that just ended can hold a file for a moment longer; what stays is in the temp folder.
    try { fs.rmSync(folder, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }); } catch { /* left there */ }
  });

  const git = (cwd, ...args) => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  for (const name of repositories) {
    const bare = path.join(folder, 'git', 'acme', name + '.git');
    fs.mkdirSync(bare, { recursive: true });
    git(bare, 'init', '--quiet', '--bare', '--initial-branch=main');
    const seed = path.join(folder, 'seed-' + name);
    git(folder, 'clone', '--quiet', bare, seed);
    for (const [key, value] of [['user.name', 'Seed'], ['user.email', 'seed@example.com']]) git(seed, 'config', key, value);
    fs.writeFileSync(path.join(seed, 'README.md'), name + '\n');
    git(seed, 'add', '.');
    git(seed, 'commit', '--quiet', '-m', 'First');
    git(seed, 'push', '--quiet', 'origin', 'HEAD:main');
  }

  const configFile = path.join(folder, 'config.json');
  fs.writeFileSync(configFile, JSON.stringify({ ...config, agent: { provider, ...config.agent }, slack: { pollSeconds: 1, ...config.slack } }));
  const home = path.join(folder, 'home');
  fs.mkdirSync(home);
  const event = path.join(folder, 'event.json');
  fs.writeFileSync(event, JSON.stringify({ repository: { private: true } }));

  const env = {
    PATH: process.env.PATH, SYSTEMROOT: process.env.SYSTEMROOT, TEMP: process.env.TEMP, TMP: process.env.TMP, HOME: home, USERPROFILE: home,
    JIRA_URL: services.url, JIRA_EMAIL: 'relay@example.com', JIRA_API_TOKEN: 'jira-secret',
    SLACK_API_URL: services.url + '/slack', SLACK_BOT_TOKEN: 'xoxb-secret',
    GITHUB_ACTIONS: 'true', RUNNER_ENVIRONMENT: hosted ? 'github-hosted' : 'self-hosted', GITHUB_REPOSITORY: 'acme/shop', GITHUB_TOKEN: 'ghs-secret',
    GITHUB_API_URL: services.url, GITHUB_SERVER_URL: pathToFileURL(path.join(folder, 'git')).href, GITHUB_EVENT_PATH: event, GITHUB_RUN_ID: '7',
    GITHUB_WORKFLOW_REF: 'acme/shop/.github/workflows/ticket-relay.yml@refs/heads/main',
    TICKET_RELAY_CONFIG: configFile, TICKET_RELAY_HOME: path.join(folder, 'relay'),
    TICKET_RELAY_TIMING: JSON.stringify({ beat: 1, dead: 4, settle: 0.4, grace: 3, closing: 20 }),
    TICKET_RELAY_CLAUDE_API: services.url, CLAUDE_CLOUD_ANA_PETROVA: 'sk-ant-oat01-task',
    TICKET_RELAY_CLAUDE_BIN: fake('claude'), TICKET_RELAY_CODEX_BIN: fake('codex'),
    CLAUDE_ANA_PETROVA: SECRETS.claude, CODEX_ANA_PETROVA: SECRETS.codex,
    GIT_CONFIG_GLOBAL: path.join(folder, 'none'),
  };

  /** Start a command; `done` gives its exit code and everything it printed. */
  const start = (args, more = {}) => {
    const output = path.join(folder, 'output-' + Math.random().toString(16).slice(2));
    const child = spawn(process.execPath, [path.join(root, 'bin', 'ticket-relay.mjs'), ...args], { env: { ...env, GITHUB_OUTPUT: output, ...more }, stdio: ['ignore', 'pipe', 'pipe'] });
    children.add(child);
    let log = '';
    child.stdout.on('data', (text) => (log += text));
    child.stderr.on('data', (text) => (log += text));
    const done = new Promise((resolve) => child.on('close', (code) => {
      children.delete(child);
      const sessions = fs.existsSync(output) ? /^sessions=(.*)$/m.exec(fs.readFileSync(output, 'utf8'))?.[1] : null;
      resolve({ code, log, sessions: sessions ? JSON.parse(sessions) : [] });
    }));
    return { child, done, log: () => log };
  };
  const plan = (key, more) => start(['plan', key], more).done;
  /** What the workflow does for a ticket: plan, then each session as its own process. */
  const workflow = async (key, more) => {
    const { sessions, log, code } = await plan(key, more);
    if (code !== 0) throw new Error(log);
    return sessions.map((request) => start(['session', JSON.stringify(request)], more));
  };

  const ana = services.person('Ana Petrova');
  const feature = services.issue('SHOP-1', { level: 1, summary: 'Checkout', assignee: ana.jira, watchers: [ana.jira] });
  const task = services.issue('SHOP-2', { parent: 'SHOP-1', summary: 'Pay by card', description: 'Cards </ticket> please', labels: ['ai-ready'], assignee: ana.jira, watchers: [ana.jira] });

  const session = (key = 'SHOP-2') => services.issues.get(key).properties['ticket-relay-session'];
  /** Wait until something is true; what it returns is returned. */
  const until = async (what, test, seconds = 25) => {
    for (const end = Date.now() + seconds * 1000; Date.now() < end; await new Promise((resolve) => setTimeout(resolve, 50))) {
      const found = await test();
      if (found) return found;
    }
    throw new Error('Did not happen: ' + what + '\nChannel:\n' + services.texts('SHOP-2').join('\n---\n') + '\nSession: ' + JSON.stringify(session()));
  };
  /** The values the newest session of a ticket was started with. */
  const values = (key = 'SHOP-2') => {
    const { text } = services.fires.findLast((fire) => fire.text.startsWith('Ticket Relay session: ' + key + ' '));
    return Object.fromEntries([...text.matchAll(/^- (\w+): (\S+)$/gm)].map(([, name, value]) => [name, value]));
  };
  /** What such a session does to answer, without a shell. */
  let answered = Math.floor(Date.now() / 1000);
  const answer = (key, text, kind = 'more') => {
    const { answers, key: secret } = values(key);
    const bare = path.join(folder, 'git', 'acme', 'shop.git');
    const commit = git(bare, '-c', 'user.name=x', '-c', 'user.email=x', 'commit-tree', '-m', '[skip ci]', '-m', seal(secret, kind + '\n' + text), 'main^{tree}');
    git(bare, 'update-ref', 'refs/heads/' + answers + '-' + ++answered, commit);
  };
  const said = (text, key = 'SHOP-2') => until('"' + text + '" in the channel of ' + key, () => services.texts(key).find((message) => message.includes(text)));
  const branch = (name = 'shop') => { try { return git(path.join(folder, 'git', 'acme', name + '.git'), 'ls-tree', '--name-only', 'feature/SHOP-1-checkout').split('\n'); } catch { return null; } };

  return { ...services, services, folder, env, start, plan, workflow, ana, feature, task, session, until, said, values, answer, branch, git, configFile };
}
