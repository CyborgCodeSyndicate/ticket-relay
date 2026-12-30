import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { describe, test } from 'node:test';
import { organization } from './helpers.mjs';

const skip = spawnSync('tmux', ['-V']).status !== 0 && 'needs tmux';
// On the machines that test a release nothing may be skipped by accident.
if (skip && process.env.CI && process.platform === 'linux') throw new Error('Install tmux for these tests.');

async function machine(t, more = {}) {
  const org = await organization(t, { provider: 'claude-app', ...more });
  const store = path.join(org.folder, 'home', 'fake-claude');
  fs.mkdirSync(store, { recursive: true });
  fs.mkdirSync(org.env.TICKET_RELAY_HOME, { recursive: true });
  fs.writeFileSync(path.join(org.env.TICKET_RELAY_HOME, 'person'), 'ANA_PETROVA\n');
  Object.assign(org.env, { TICKET_RELAY_APP_WAIT: '{"start":6000,"taken":4000,"stopped":3000,"look":100}', ANTHROPIC_API_KEY: 'sk-ant-api-no' });
  const terminal = (key) => ['-L', 'ticket-relay-' + createHash('sha256').update(path.join(org.env.TICKET_RELAY_HOME, 'sessions', key)).digest('hex').slice(0, 12)];
  t.after(() => { for (const key of ['SHOP-2', 'SHOP-3', 'SHOP-10', 'SHOP-11', 'SHOP-12']) spawnSync('tmux', [...terminal(key), 'kill-server']); });
  let count = 0;
  return {
    ...org,
    write: (name, text) => fs.writeFileSync(path.join(store, name), text),
    inApp: (text) => { const name = path.join(store, 'new-' + ++count); fs.writeFileSync(name, text); fs.renameSync(name, path.join(store, 'app-' + count)); },
    started: () => fs.readFileSync(path.join(store, 'started.jsonl'), 'utf8').trim().split('\n').map((line) => JSON.parse(line)),
    running: (key) => spawnSync('tmux', [...terminal(key), 'list-panes']).status === 0,
  };
}

describe('sessions on an own machine, open in the Claude app', { concurrency: 4, skip }, () => {
  test('from a label to a summary, under the name of the ticket', async (t) => {
    const org = await machine(t);
    const { sessions } = await org.plan('SHOP-2');
    assert.equal(sessions[0].runner, 'ticket-relay-ana-petrova');
    assert.equal(sessions[0].secret, '');
    const bridge = org.start(['session', JSON.stringify(sessions[0])]);
    await org.said('Did (turn 1)');
    await org.said('https://claude.ai/code/session_app1');
    const [{ args, cwd, env }] = org.started();
    assert.equal(args[args.indexOf('--remote-control') + 1], 'SHOP-2 Pay by card');
    assert.ok(!env.some((name) => /TOKEN$|API_KEY/.test(name) && name !== 'TICKET_RELAY_HOOK_TOKEN'), env.join(' '));
    assert.match(org.git(cwd, 'rev-parse', '--git-common-dir'), /repositories\/acme\/shop\/\.git$/);

    org.say('SHOP-2', org.ana.id, '@ai [[write card.txt]]\nsecond line; and `$HOME`');
    await org.until('the push', () => org.branch()?.includes('card.txt'));
    await org.said('Committed card.txt.');
    await org.until('the milestone', () => org.texts('SHOP-1').some((text) => text.includes('card.txt is ready')));
    org.say('SHOP-2', org.ana.id, '@ai status');
    await org.said('Open it in the Claude app');

    org.say('SHOP-2', org.ana.id, '@ai [[ask rm x]]');
    const [, code] = /yes ([0-9a-f]{3})`/.exec(await org.said('rm x'));
    org.say('SHOP-2', org.ana.id, '@ai yes ' + code);
    await org.said('Permission: {"behavior":"allow"}');

    org.task.done = true;
    await org.plan('SHOP-2');
    assert.equal((await bridge.done).code, 0, bridge.log());
    await org.until('the summary', () => org.texts('SHOP-1').some((text) => text.includes('SUMMARY')));
    assert.equal(org.session().status, 'ended');
    assert.equal(org.started().length, 1, 'one session for the whole ticket');
    assert.equal(org.running('SHOP-2'), false);
    assert.equal(org.git(path.join(org.env.TICKET_RELAY_HOME, 'repositories', 'acme', 'shop'), 'worktree', 'list').split('\n').length, 1);
  });

  test('what people write in the app is shown in Slack, and waits its turn', async (t) => {
    const org = await machine(t);
    const [bridge] = await org.workflow('SHOP-2');
    await org.said('Did (turn 1)');
    org.inApp('[[work 1500]] hello from my phone');
    await org.said('**From the app:** [[work 1500]] hello from my phone');
    org.say('SHOP-2', org.ana.id, '@ai and from Slack');
    await org.said('Did (turn 2)');
    await org.said('Did (turn 3) Ana Petrova: and from Slack');
    org.inApp('[[write app.txt]]');
    await org.until('work from the app is pushed too', () => org.branch()?.includes('app.txt'));
    assert.ok(!org.texts('SHOP-2').some((text) => /From the app.*from Slack/s.test(text)));
    org.say('SHOP-2', org.ana.id, '@ai end');
    assert.equal((await bridge.done).code, 0);
  });

  test('stop, an error, and a bridge that dies: the same conversation goes on', async (t) => {
    const org = await machine(t);
    let [bridge] = await org.workflow('SHOP-2');
    await org.said('Did (turn 1)');
    org.say('SHOP-2', org.ana.id, '@ai [[slow]]');
    await org.until('the work', () => org.session().busy);
    await new Promise((resolve) => setTimeout(resolve, 1000));
    org.say('SHOP-2', org.ana.id, '@ai stop');
    await org.said('Stopped.');
    org.say('SHOP-2', org.ana.id, '@ai [[fail]]');
    await org.said('Usage limit reached');
    const id = org.session().agentSession;
    bridge.child.kill('SIGKILL');
    await bridge.done;
    assert.equal(org.running('SHOP-2'), true, 'the terminal outlives the bridge');
    await new Promise((resolve) => setTimeout(resolve, 4500));
    [bridge] = await org.workflow('SHOP-2');
    await org.said('Back again');
    org.say('SHOP-2', org.ana.id, '@ai still there');
    await org.said('Ana Petrova: still there');
    assert.equal(org.session().agentSession, id);
    assert.ok(org.started()[1].args.includes('--resume'));
    org.say('SHOP-2', org.ana.id, '@ai [[crash]]');
    await org.said('Claude Code ended.');
    org.say('SHOP-2', org.ana.id, '@ai once more');
    await org.said('Ana Petrova: once more');
    org.say('SHOP-2', org.ana.id, '@ai end');
    assert.equal((await bridge.done).code, 0);
  });

  test('two tickets of a feature at once share the branch, each in its own folder', async (t) => {
    const org = await machine(t);
    org.issue('SHOP-3', { parent: 'SHOP-1', summary: 'Pay later', labels: ['ai-ready'], assignee: org.ana.jira, watchers: [org.ana.jira] });
    const bridges = [...await org.workflow('SHOP-2'), ...await org.workflow('SHOP-3')];
    await org.said('Did (turn 1)');
    await org.said('Did (turn 1)', 'SHOP-3');
    org.say('SHOP-2', org.ana.id, '@ai [[write two.txt]]');
    await org.until('the first push', () => org.branch()?.includes('two.txt'));
    org.say('SHOP-3', org.ana.id, '@ai [[write three.txt]]');
    await org.until('both', () => org.branch()?.includes('two.txt') && org.branch()?.includes('three.txt'));
    for (const key of ['SHOP-2', 'SHOP-3']) org.say(key, org.ana.id, '@ai end');
    for (const bridge of bridges) assert.equal((await bridge.done).code, 0);
  });

  test('the session of a story starts by itself, with every repository', async (t) => {
    const org = await machine(t, { repositories: ['shop', 'api'], config: { jira: { repositoryField: 'Repository' } } });
    org.issue('SHOP-10', { summary: 'Vouchers', assignee: org.ana.jira, watchers: [org.ana.jira] });
    for (const [key, repository] of [['SHOP-11', 'shop'], ['SHOP-12', 'api']]) {
      const sub = org.issue(key, { level: -1, parent: 'SHOP-10', labels: ['ai-ready'], assignee: org.ana.jira, repository });
      const [bridge] = await org.workflow(key);
      await org.said('Did (turn 1)', key);
      sub.done = true;
      const { sessions } = await org.plan(key);
      assert.equal((await bridge.done).code, 0);
      if (key === 'SHOP-11') continue;
      assert.deepEqual(sessions.map((one) => [one.key, one.runner]), [['SHOP-10', 'ticket-relay-ana-petrova']]);
      const story = org.start(['session', JSON.stringify(sessions[0])]);
      await org.said('Did (turn 1)', 'SHOP-10');
      const { args, cwd } = org.started().at(-1);
      assert.equal(args[args.indexOf('--remote-control') + 1], 'SHOP-10 Vouchers');
      assert.equal(args.filter((arg) => arg === '--add-dir').length, 2);
      assert.ok(fs.existsSync(path.join(cwd, '.git')), 'it starts in a repository that is trusted already');
      org.say('SHOP-10', org.ana.id, '@ai end');
      assert.equal((await story.done).code, 0);
    }
  });

  test('a login that is missing, ends soon or belongs to somebody else is said in the channel', async (t) => {
    const org = await machine(t);
    org.write('login.json', '{"loggedIn":false}');
    assert.equal((await (await org.workflow('SHOP-2'))[0].done).code, 1);
    await org.said('Claude is not signed in on this machine. Ana Petrova must sign in');
    org.write('login.json', JSON.stringify({ loggedIn: true, authMethod: 'oauth_token' }));
    assert.equal((await (await org.workflow('SHOP-2'))[0].done).code, 1);
    await org.said('does not take (oauth_token)');
    fs.writeFileSync(path.join(org.env.TICKET_RELAY_HOME, 'person'), 'BO_LI');
    assert.equal((await (await org.workflow('SHOP-2'))[0].done).code, 1);
    await org.said('set up for BO_LI, and this ticket needs ANA_PETROVA');
    fs.writeFileSync(path.join(org.env.TICKET_RELAY_HOME, 'person'), 'ANA_PETROVA');
    org.write('login.json', JSON.stringify({ loggedIn: true, authMethod: 'claude.ai', loginExpiresAt: new Date(Date.now() + 2.5 * 86_400_000).toISOString() }));
    const [bridge] = await org.workflow('SHOP-2');
    await org.said('ends in 2 days');
    org.say('SHOP-2', org.ana.id, '@ai end');
    assert.equal((await bridge.done).code, 0);
  });

  test('a question on the first screen is shown, never answered', async (t) => {
    const org = await machine(t);
    org.write('question', '');
    const [bridge] = await org.workflow('SHOP-2');
    assert.equal((await bridge.done).code, 1);
    const text = await org.said('Do you trust the files in this folder?');
    assert.match(text, /run `claude` once in /);
    assert.equal(org.running('SHOP-2'), false);
  });
});
