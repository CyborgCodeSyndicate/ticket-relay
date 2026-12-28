/** Defects a review found, each as the situation that showed it. */
import assert from 'node:assert/strict';
import fs from 'node:fs';
import { describe, test } from 'node:test';
import { organization } from './helpers.mjs';

const short = { session: { idleMinutes: 0.04 } };

describe('found in review', { concurrency: 5 }, () => {
  test('what a paused session has dealt with does not wake it again', async (t) => {
    const org = await organization(t, { config: { ...short, agent: { taskCommand: '[[ask deploy]]' } } });
    const [bridge] = await org.workflow('SHOP-2');
    const code = /yes ([0-9a-f]{3})`/.exec(await org.said('Permission needed'))[1];
    org.say('SHOP-2', org.ana.id, '@ai yes ' + code);
    org.say('SHOP-2', org.ana.id, '@ai status');
    await bridge.done;
    assert.equal(org.session().status, 'parked');
    await org.start(['tend']).done;
    assert.deepEqual(org.dispatches, []);
  });

  test('a session that cannot start is woken once for one message', async (t) => {
    const org = await organization(t, { config: short });
    const [bridge] = await org.workflow('SHOP-2');
    await bridge.done;
    org.say('SHOP-2', org.ana.id, '@ai continue');
    for (let i = 0; i < 3; i++) {
      await org.start(['tend']).done;
      if (i === 0) await (await org.workflow('SHOP-2', { CLAUDE_ANA_PETROVA: '' }))[0].done;
    }
    assert.equal(org.dispatches.length, 1);
  });

  test('a session that keeps crashing, or never gets a machine, is started three times at most', async (t) => {
    const org = await organization(t);
    await org.plan('SHOP-2'); // its run never came to life
    for (let i = 0; i < 5; i++) await org.start(['tend']).done;
    assert.equal(org.dispatches.length, 3);
    assert.equal(org.texts('SHOP-2').filter((text) => text.includes('last automatic start')).length, 1);
    assert.equal(org.texts('SHOP-2').filter((text) => text.includes('as soon as a machine is free')).length, 1);
  });

  test('in "owner" mode a colleague cannot wake the session', async (t) => {
    const org = await organization(t, { config: { ...short, slack: { commands: 'owner' } } });
    const [bridge] = await org.workflow('SHOP-2');
    await bridge.done;
    org.say('SHOP-2', org.person('Bo Li').id, '@ai go');
    await org.start(['tend']).done;
    assert.equal(org.dispatches.length, 0);
    org.say('SHOP-2', org.ana.id, '@ai go');
    await org.start(['tend']).done;
    assert.equal(org.dispatches.length, 1);
  });

  test('the name of a secret never comes from Jira', async (t) => {
    const org = await organization(t, { config: short });
    const [bridge] = await org.workflow('SHOP-2');
    await bridge.done;
    Object.assign(org.session(), { provider: 'codex', secret: 'DEPLOY_KEY' });
    assert.equal((await org.plan('SHOP-2')).sessions[0].secret, 'CODEX_ANA_PETROVA');
    org.session().person.id = 'X }} DEPLOY';
    const refused = await org.plan('SHOP-2');
    assert.deepEqual(refused.sessions, []);
    assert.match(refused.log, /not known any more/);
  });

  test('a permission request after long work still waits for its answer', async (t) => {
    const org = await organization(t, { config: { session: { idleMinutes: 0.07 }, agent: { taskCommand: '[[work 6000]] [[ask deploy]]' } } });
    await org.workflow('SHOP-2');
    const code = /yes ([0-9a-f]{3})`/.exec(await org.said('Permission needed'))[1];
    await new Promise((resolve) => setTimeout(resolve, 1500));
    org.say('SHOP-2', org.ana.id, '@ai yes ' + code);
    await org.said('"allow"');
  });

  test('a command is read again when Slack fails while it is read', async (t) => {
    const org = await organization(t);
    await org.workflow('SHOP-2');
    await org.said('Did (turn 1)');
    org.fail.push({ match: 'users.info', status: 500, times: 4 });
    org.say('SHOP-2', org.ana.id, '@ai do not lose me');
    await org.said('do not lose me');
  });

  test('a feature with a new title keeps its branch', async (t) => {
    const org = await organization(t, { config: short });
    const [bridge] = await org.workflow('SHOP-2');
    await bridge.done;
    org.feature.summary = 'Something else';
    org.say('SHOP-2', org.ana.id, '@ai [[write a.txt]]');
    await org.workflow('SHOP-2');
    await org.until('the file', () => org.branch()?.includes('a.txt'));
  });

  test('an interrupted rebase does not block the next start', async (t) => {
    const org = await organization(t);
    const [bridge] = await org.workflow('SHOP-2');
    await org.said('Did (turn 1)');
    org.say('SHOP-2', org.ana.id, '@ai [[write a.txt]]');
    await org.until('the file', () => org.branch()?.includes('a.txt'));
    bridge.child.kill('SIGKILL');
    await bridge.done;
    const clone = org.folder + '/relay/sessions/SHOP-2/work/shop';
    org.git(clone, 'checkout', '--quiet', '-b', 'other', 'HEAD~1');
    fs.writeFileSync(clone + '/a.txt', 'different\n');
    org.git(clone, 'add', '.');
    org.git(clone, 'commit', '--quiet', '-m', 'other');
    org.git(clone, 'checkout', '--quiet', 'feature/SHOP-1-checkout');
    assert.throws(() => org.git(clone, 'rebase', 'other'));
    await new Promise((resolve) => setTimeout(resolve, 4200));
    await org.workflow('SHOP-2');
    await org.said('Back again');
    org.say('SHOP-2', org.ana.id, '@ai hello');
    await org.said('REBASE');
  });

  test('a GitHub-hosted machine leaves nothing behind that is not on GitHub', async (t) => {
    const org = await organization(t, { hosted: true, config: { session: { idleMinutes: 0.08 } } });
    const [bridge] = await org.workflow('SHOP-2');
    await org.said('Did (turn 1)');
    fs.writeFileSync(org.folder + '/relay/sessions/SHOP-2/work/shop/half.txt', 'not committed\n');
    await bridge.done;
    const name = /saved on the branch `([^`]+)`/.exec(await org.said('was saved on the branch'))[1];
    assert.match(org.git(org.folder + '/git/acme/shop.git', 'ls-tree', '--name-only', name), /half\.txt/);
    assert.ok(!org.branch()?.includes('half.txt'));
  });

  test('"end" just before a turn begins still ends it', async (t) => {
    const org = await organization(t);
    const [bridge] = await org.workflow('SHOP-2');
    await org.said('Did (turn 1)');
    org.say('SHOP-2', org.ana.id, '@ai [[slow]]');
    org.say('SHOP-2', org.ana.id, '@ai end');
    const start = Date.now();
    await bridge.done;
    assert.ok(Date.now() - start < 20_000, 'it did not wait for the turn');
    assert.equal(org.session().status, 'ended');
  });

  test('a feature that is done ends its session', async (t) => {
    const org = await organization(t);
    org.task.done = true;
    org.feature.properties['ticket-relay'] = { v: 1, channel: null };
    const [bridge] = await org.workflow('SHOP-2').then((all) => (all.length ? all : org.start(['plan', 'SHOP-1', '--restart']).done.then(() => [])));
    assert.equal(bridge, undefined, 'nothing ran for this feature, so nothing starts');
    org.task.done = false;
    const [task] = await org.workflow('SHOP-2');
    await org.said('Did (turn 1)');
    org.task.done = true;
    const [feature] = await org.workflow('SHOP-2');
    await org.said('Did (turn 1)', 'SHOP-1');
    org.feature.done = true;
    await org.plan('SHOP-1');
    await org.said('SUMMARY', 'SHOP-1');
    await Promise.all([task.done, feature.done]);
    assert.equal(org.session('SHOP-1').status, 'ended');
  });

  test('the token never meets settings the agent can change', async (t) => {
    const org = await organization(t);
    await org.workflow('SHOP-2');
    await org.said('Did (turn 1)');
    const clone = org.folder + '/relay/sessions/SHOP-2/work/shop';
    org.git(clone, 'config', 'remote.origin.url', 'https://elsewhere.invalid/x.git');
    org.git(clone, 'config', 'url.https://elsewhere.invalid/.insteadOf', org.env.GITHUB_SERVER_URL);
    org.say('SHOP-2', org.ana.id, '@ai [[write safe.txt]]');
    await org.until('the push to the right place', () => org.branch()?.includes('safe.txt'));
  });
});
