import assert from 'node:assert/strict';
import { describe, test } from 'node:test';
import { organization } from './helpers.mjs';

describe('a session\'s life', { concurrency: 4 }, () => {
  for (const provider of ['claude', 'codex']) {
    test(provider + ': a crash is healed by tend, with the memory and the waiting command', async (t) => {
      const org = await organization(t, { provider });
      const [bridge] = await org.workflow('SHOP-2');
      await org.said('Did (turn 1)');
      const id = org.session().agentSession;
      org.say('SHOP-2', org.ana.id, '@ai [[slow]]');
      await org.until('the long turn', () => org.session().busy);
      org.say('SHOP-2', org.ana.id, '@ai waiting command');
      await org.until('eyes', () => org.channelOf('SHOP-2').reactions.length >= 2);
      bridge.child.kill('SIGKILL');
      await bridge.done;

      await org.start(['tend']).done;
      assert.equal(org.dispatches.length, 0, 'not declared dead too early');
      await new Promise((resolve) => setTimeout(resolve, 4500));
      org.runs.push('ticket-relay SHOP-2');
      await org.start(['tend']).done;
      assert.equal(org.dispatches.length, 0, 'a run is already on its way');
      org.runs.length = 0;
      await org.start(['tend']).done;
      org.runs.push('ticket-relay SHOP-2');
      assert.deepEqual(org.dispatches, [{ ref: 'main', inputs: { ticket: 'SHOP-2' } }]);

      await org.workflow('SHOP-2');
      await org.said('Back again after an interruption');
      await org.said('GOING ON (turn 3)');
      await org.said('Ana Petrova: waiting command');
      assert.equal(org.session().agentSession, id);
      assert.equal(org.texts('SHOP-2').filter((text) => text.includes('Session started')).length, 1);
      assert.equal(org.texts('SHOP-2').filter((text) => text.includes('waiting command')).length, 1);
    });

    test(provider + ': a time limit moves the session to the next run without a word', async (t) => {
      const org = await organization(t, { provider, config: { session: { maxHours: 0.002 } } });
      const [bridge] = await org.workflow('SHOP-2');
      await org.said('Did (turn 1)');
      const id = org.session().agentSession;
      assert.equal((await bridge.done).code, 0);
      assert.equal(org.session().status, 'relaunching');
      assert.equal(org.dispatches.length, 1);
      const before = org.texts('SHOP-2').length;
      await org.workflow('SHOP-2');
      org.say('SHOP-2', org.ana.id, '@ai and now?');
      await org.said('Did (turn 2) Ana Petrova: and now?');
      assert.equal(org.session().agentSession, id);
      assert.equal(org.texts('SHOP-2').length, before + 1);
    });
  }

  test('a GitHub-hosted machine: pause with a handover, wake by a message, a new agent takes over', async (t) => {
    const org = await organization(t, { hosted: true, config: { session: { idleMinutes: 0.05 } } });
    const [bridge] = await org.workflow('SHOP-2');
    await org.said('HANDOVER');
    await org.said('**Paused.**');
    assert.equal((await bridge.done).code, 0);
    const id = org.session().agentSession;
    await org.start(['tend']).done;
    assert.equal(org.dispatches.length, 0, 'nobody wrote');
    org.say('SHOP-2', org.ana.id, 'just chat');
    await org.start(['tend']).done;
    assert.equal(org.dispatches.length, 0, 'chat wakes nobody');
    org.say('SHOP-2', org.ana.id, '@ai go on');
    await org.start(['tend']).done;
    assert.equal(org.dispatches.length, 1);

    await org.workflow('SHOP-2', { TICKET_RELAY_HOME: org.folder + '/another-disk' });
    await org.said('TOOK OVER (turn 1) Ana Petrova: go on');
    assert.notEqual(org.session().agentSession, id);
  });

  test('a limit while a permission is open: the next run asks again', async (t) => {
    const org = await organization(t, { config: { session: { maxHours: 0.003 }, agent: { taskCommand: '[[ask deploy]]' } } });
    const [bridge] = await org.workflow('SHOP-2');
    await org.said('Permission needed');
    await bridge.done;
    assert.equal(org.session().busy, true);
    await org.workflow('SHOP-2');
    await org.said('GOING ON');
  });

  test('two starts at once leave one session', async (t) => {
    const org = await organization(t);
    const [one, two] = await Promise.all([org.plan('SHOP-2'), org.plan('SHOP-2')]);
    assert.equal(one.sessions.length + two.sessions.length, 2);
    const bridges = [...one.sessions, ...two.sessions].map((request) => org.start(['session', JSON.stringify(request)]));
    await org.said('Did (turn 1)');
    const { log } = await Promise.race(bridges.map((bridge) => bridge.done));
    assert.match(log, /already has a running session/);
    assert.equal(org.texts('SHOP-2').filter((text) => text.includes('Session started')).length, 1);
    assert.deepEqual((await org.plan('SHOP-2')).sessions, [], 'and a third event starts nothing');
  });

  test('restart replaces a running session', async (t) => {
    const org = await organization(t);
    const [old] = await org.workflow('SHOP-2');
    await org.said('Did (turn 1)');
    const id = org.session().agentSession;
    const [next] = (await org.start(['plan', 'SHOP-2', '--restart']).done).sessions;
    org.start(['session', JSON.stringify(next)]);
    assert.match((await old.done).log, /SHOP-2: lost/);
    await org.said('Did (turn 1)');
    assert.notEqual(org.session().agentSession, id);
  });

  test('the last two tickets are done at once: one session for the feature, with every repository', async (t) => {
    const org = await organization(t, { repositories: ['shop', 'api'], config: { jira: { repositoryField: 'Repository' } } });
    org.task.repository = { value: 'shop' };
    const other = org.issue('SHOP-3', { parent: 'SHOP-1', labels: ['ai-ready'], assignee: org.ana.jira, repository: { value: 'acme/api' } });
    const bridges = (await Promise.all([org.workflow('SHOP-2'), org.workflow('SHOP-3')])).flat();
    await Promise.all([org.said('Did (turn 1)'), org.said('Did (turn 1)', 'SHOP-3')]);
    org.task.done = true;
    assert.deepEqual((await org.plan('SHOP-2')).sessions, [], 'SHOP-3 is still open');
    other.done = true;
    const plans = await Promise.all([org.plan('SHOP-3'), org.plan('SHOP-2')]);
    const requests = plans.flatMap((plan) => plan.sessions);
    assert.deepEqual(requests.map((request) => request.key), ['SHOP-1', 'SHOP-1']);
    requests.forEach((request) => org.start(['session', JSON.stringify(request)]));
    await org.said('Repositories: acme/shop, acme/api', 'SHOP-1');
    await org.said('Did (turn 1) Every ticket of the feature', 'SHOP-1');
    assert.equal(org.texts('SHOP-1').filter((text) => text.includes('Session started')).length, 1);
    await Promise.all(bridges.map((bridge) => bridge.done));
  });

  test('two sessions on one branch: the second brings in the first one\'s work, a conflict goes to the agent', async (t) => {
    const org = await organization(t);
    org.issue('SHOP-3', { parent: 'SHOP-1', labels: ['ai-ready'], assignee: org.ana.jira });
    await Promise.all([org.workflow('SHOP-2'), org.workflow('SHOP-3')]);
    await Promise.all([org.said('Did (turn 1)'), org.said('Did (turn 1)', 'SHOP-3')]);
    org.say('SHOP-2', org.ana.id, '@ai [[write a.txt]]');
    await org.until('the first push', () => org.branch()?.includes('a.txt'));
    org.say('SHOP-3', org.ana.id, '@ai [[write b.txt]]');
    await org.until('both files', () => org.branch().includes('a.txt') && org.branch().includes('b.txt'));

    const seed = org.folder + '/seed-shop';
    org.git(seed, 'fetch', '--quiet');
    org.git(seed, 'checkout', '--quiet', 'feature/SHOP-1-checkout');
    (await import('node:fs')).writeFileSync(seed + '/c.txt', 'by a person\n');
    org.git(seed, 'add', '.');
    org.git(seed, 'commit', '--quiet', '-m', 'c');
    org.git(seed, 'push', '--quiet');
    org.say('SHOP-2', org.ana.id, '@ai [[write c.txt]]');
    await org.said('REBASE');
    await org.said('could not be combined');
    assert.equal(org.git(seed, 'show', 'origin/feature/SHOP-1-checkout:c.txt'), 'by a person', 'nothing was overwritten');
  });

  test('a ticket without a feature has one channel; "end" ends it for good, a reopened ticket starts anew', async (t) => {
    const org = await organization(t, { config: { accounts: { mode: 'shared' } } });
    const alone = org.issue('SHOP-9', { labels: ['AI-Ready'], summary: 'Fix it' });
    const more = { CLAUDE_SHARED: 'sk-ant-oat01-shared' };
    const [bridge] = await org.workflow('SHOP-9', more);
    assert.match(await org.said('Session started', 'SHOP-9'), /terms do not allow/);
    await org.said('Did (turn 1)', 'SHOP-9');
    assert.equal(org.channelOf('SHOP-9').name, 'shop-9-fix-it');
    org.say('SHOP-9', org.ana.id, '@ai end');
    await bridge.done;
    assert.deepEqual((await org.plan('SHOP-9')).sessions, [], 'ended by a person');
    alone.done = true;
    assert.deepEqual((await org.plan('SHOP-9')).sessions, []);
    alone.done = false;
    assert.equal((await org.plan('SHOP-9')).sessions.length, 1);
    assert.equal(org.channelOf('SHOP-9').name, 'shop-9-fix-it-2');
  });

  test('the label set again: a new session in a new channel, also while the last one runs or after "end"', async (t) => {
    const org = await organization(t);
    const [one] = await org.workflow('SHOP-2');
    await org.said('Did (turn 1)');
    const first = org.channelOf('SHOP-2');
    const id = org.session().agentSession;
    org.relabel('SHOP-2', ['ticket-relay-open']);
    assert.deepEqual((await org.plan('SHOP-2')).sessions, [], 'without the label nothing starts');
    org.relabel('SHOP-2', ['ticket-relay-open', 'ai-ready']);
    const requests = await Promise.all((await org.plan('SHOP-2')).sessions.concat((await org.plan('SHOP-2')).sessions));
    assert.equal(requests.length, 2, 'its own label brings a second request before the session began');
    const bridges = requests.map((request) => org.start(['session', JSON.stringify(request)]));
    assert.match((await one.done).log, /SHOP-2: lost/);
    await org.said('Did (turn 1)');
    assert.match((await Promise.race(bridges.map((bridge) => bridge.done))).log, /already has a running session/);
    assert.equal(org.channelOf('SHOP-2').name, first.name + '-2');
    assert.notEqual(org.session().agentSession, id);
    assert.match(first.messages.at(-1).text, /new run of SHOP-2 started/);
    assert.equal(org.texts('SHOP-2').filter((text) => text.includes('Session started')).length, 1);
    assert.deepEqual((await org.plan('SHOP-2')).sessions, [], 'any other change starts nothing');
    org.say('SHOP-2', org.ana.id, '@ai end');
    await org.said('Session ended');
    assert.deepEqual((await org.plan('SHOP-2')).sessions, []);
    org.relabel('SHOP-2', []);
    org.relabel('SHOP-2', ['ai-ready']);
    assert.equal((await org.plan('SHOP-2')).sessions.length, 1);
    assert.equal(org.channelOf('SHOP-2').name, first.name + '-3');
    assert.equal(org.channelOf('SHOP-1').name, 'shop-1-checkout', 'the feature had no session yet');
  });

  test('"end" written to a paused session ends it', async (t) => {
    const org = await organization(t, { config: { session: { idleMinutes: 0.03 } } });
    const [bridge] = await org.workflow('SHOP-2');
    await bridge.done;
    org.say('SHOP-2', org.ana.id, '@ai end');
    await org.start(['tend']).done;
    assert.equal(org.dispatches.length, 1);
    const [again] = await org.workflow('SHOP-2');
    assert.equal((await again.done).code, 0);
    assert.equal(org.session().status, 'ended');
  });

  test('done while the session sleeps: it wakes for its summary', async (t) => {
    const org = await organization(t, { config: { session: { idleMinutes: 0.03 } } });
    const [bridge] = await org.workflow('SHOP-2');
    await bridge.done;
    org.task.done = true;
    const { sessions } = await org.plan('SHOP-2');
    assert.deepEqual(sessions.map((request) => [request.key, request.mode]), [['SHOP-2', 'resume'], ['SHOP-1', 'fresh']]);
    const again = org.start(['session', JSON.stringify(sessions[0])]);
    await org.said('SUMMARY');
    assert.equal((await again.done).code, 0);
    await org.said('Session ended');
  });
});
