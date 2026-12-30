/** A story, its sub-tasks in several repositories, and the session for all of it. */
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { describe, test } from 'node:test';
import { organization } from './helpers.mjs';

const TASK = 'https://api.anthropic.com/v1/claude_code/routines/trig_1/fire';

/** The story SHOP-10 with the sub-tasks SHOP-11 in `shop` and SHOP-12 in `api`. */
async function story(t, more = {}) {
  const org = await organization(t, { repositories: ['shop', 'api'], ...more, config: { jira: { repositoryField: 'Repository' }, ...more.config } });
  const bo = org.person('Bo Li');
  const parent = org.issue('SHOP-10', { summary: 'Vouchers', assignee: org.ana.jira, watchers: [org.ana.jira, bo.jira] });
  const sub = (key, repository, labels = ['ai-ready']) => org.issue(key, { level: -1, parent: 'SHOP-10', labels, assignee: org.ana.jira, repository });
  return { org, bo, parent, front: sub('SHOP-11', 'shop'), back: sub('SHOP-12', 'api') };
}
const prompts = (org) => {
  const store = path.join(org.folder, 'home', 'fake-claude');
  return fs.readdirSync(store).flatMap((name) => JSON.parse(fs.readFileSync(path.join(store, name), 'utf8')));
};

describe('a story with sub-tasks', { concurrency: 4 }, () => {
  test('from the first sub-task to one session with every repository and every summary', async (t) => {
    const { org, bo, parent, front, back } = await story(t);
    const [one] = await org.workflow('SHOP-11');
    await org.said('Did (turn 1)', 'SHOP-11');
    assert.equal(org.channelOf('SHOP-10').name, 'shop-10-vouchers');
    assert.deepEqual(org.channelOf('SHOP-10').members, [org.ana.id, bo.id]);
    await org.said('Each ticket gets its own channel', 'SHOP-10');
    assert.deepEqual((await org.plan('SHOP-10')).sessions, [], 'the story has no session of its own yet');
    const [two] = await org.workflow('SHOP-12');
    await org.said('Did (turn 1)', 'SHOP-12');

    front.done = true;
    assert.deepEqual((await org.plan('SHOP-11')).sessions, [], 'SHOP-12 is still open');
    await one.done;
    assert.match(await org.said('SHOP-11 · Title of SHOP-11**: done', 'SHOP-10'), /SUMMARY/);

    back.done = true;
    const [last] = await org.workflow('SHOP-12');
    await two.done;
    await org.said('Did (turn 1) Every ticket of the feature', 'SHOP-10');
    await org.said('Repositories: acme/shop, acme/api', 'SHOP-10');
    const first = prompts(org).find((text) => text.startsWith('Every ticket of the feature'));
    for (const key of ['SHOP-11', 'SHOP-12']) assert.match(first, new RegExp('<ticket-summary key="' + key + '">\nSUMMARY'), 'it waited for the last summary');

    org.say('SHOP-10', org.ana.id, '@ai fix both');
    await org.said('Ana Petrova: fix both', 'SHOP-10');
    parent.done = true;
    await org.plan('SHOP-10');
    assert.equal((await last.done).code, 0);
    assert.equal(org.session('SHOP-10').status, 'ended');
  });

  test('a story that is marked itself is worked on as a ticket', async (t) => {
    const { org, parent } = await story(t);
    parent.labels.push('ai-ready');
    parent.repository = 'shop';
    assert.deepEqual((await org.plan('SHOP-10')).sessions.map((request) => request.kind), ['task']);
  });

  test('the last story of an epic is done: the epic gets its session, although the story only held sub-tasks', async (t) => {
    const { org, parent, front, back } = await story(t);
    parent.parent = 'SHOP-1';
    org.task.repository = 'shop';
    await org.plan('SHOP-2'); // a ticket right below the epic, so the epic has its channel
    for (const ticket of [org.task, front, back, parent]) ticket.done = true;
    assert.deepEqual((await org.plan('SHOP-10')).sessions.map(({ key, kind }) => [key, kind]), [['SHOP-1', 'feature']]);
  });

  test('the same story again: a ticket that was opened again and is done again brings a new session for the story', async (t) => {
    const { org, front, back } = await story(t);
    back.done = true;
    for (const round of [1, 2]) {
      const [one] = await org.workflow('SHOP-11');
      await org.said('Did (turn 1)', 'SHOP-11');
      for (const key of ['SHOP-10', 'SHOP-11']) assert.equal(org.channelOf(key).name.endsWith('-2'), round === 2, key + ' has a channel for each round');
      front.done = true;
      const requests = await org.workflow('SHOP-11');
      assert.equal(requests.length, 1, 'round ' + round);
      await one.done;
      await org.said('Did (turn 1) Every ticket', 'SHOP-10');
      org.say('SHOP-10', org.ana.id, '@ai end');
      await requests[0].done;
      assert.deepEqual((await org.plan('SHOP-11')).sessions, [], 'another change of a finished ticket starts nothing');
      front.done = false;
    }
  });

  test('the story\'s session can start with its first ticket: it waits for commands, and is told when all is done', async (t) => {
    const { org, front, back } = await story(t, { config: { jira: { repositoryField: 'Repository' }, agent: { featureStart: 'with-tickets' } } });
    const [one, feature] = await org.workflow('SHOP-11');
    await Promise.all([org.said('Did (turn 1)', 'SHOP-11'), org.said('Did (turn 1) This session is for the whole feature', 'SHOP-10')]);
    const { sessions } = await org.plan('SHOP-12');
    assert.deepEqual(sessions.map(({ key }) => key), ['SHOP-12'], 'the story has its session already');
    const two = org.start(['session', JSON.stringify(sessions[0])]);
    await org.said('Did (turn 1)', 'SHOP-12');
    org.say('SHOP-10', org.ana.id, '@ai how is it going');
    await org.said('Ana Petrova: how is it going', 'SHOP-10');
    front.done = true;
    await org.plan('SHOP-11');
    await one.done;
    back.done = true;
    assert.deepEqual((await org.plan('SHOP-12')).sessions, []);
    await two.done;
    await org.said('Did (turn 3) Every ticket of the feature', 'SHOP-10');
    const told = prompts(org).filter((text) => text.startsWith('Every ticket of the feature'));
    assert.equal(told.length, 1);
    for (const key of ['SHOP-11', 'SHOP-12']) assert.match(told[0], new RegExp('<ticket-summary key="' + key + '">\nSUMMARY'));
    assert.deepEqual((await org.plan('SHOP-12')).sessions, []);
    assert.equal(org.channelOf('SHOP-10').name, 'shop-10-vouchers');
    org.say('SHOP-10', org.ana.id, '@ai end');
    await feature.done;
  });

  test('a status can start a session instead of the label', async (t) => {
    const { org } = await story(t, { config: { jira: { repositoryField: 'Repository', readyStatuses: ['AI Ready'] } } });
    const third = org.issue('SHOP-13', { level: -1, parent: 'SHOP-10', assignee: org.ana.jira, repository: 'shop' });
    assert.match((await org.plan('SHOP-13')).log, /is not in the status AI Ready/);
    third.status = 'ai ready';
    assert.equal((await org.plan('SHOP-13')).sessions.length, 1);
  });

  test('a repository can choose its own first command; its other settings do not count', async (t) => {
    const { org } = await story(t, { config: { jira: { repositoryField: 'Repository' }, agent: { taskCommand: '{skill}implement {task.key}' } } });
    const seed = path.join(org.folder, 'seed-api');
    fs.mkdirSync(path.join(seed, '.github'));
    fs.writeFileSync(path.join(seed, '.github', 'ticket-relay.json'), JSON.stringify({ agent: { taskCommand: '{skill}automate-tests {task.key}', approvals: 'never' } }));
    org.git(seed, 'add', '.');
    org.git(seed, 'commit', '--quiet', '-m', 'Own command');
    org.git(seed, 'push', '--quiet', 'origin', 'HEAD:main');
    await Promise.all([org.workflow('SHOP-11'), org.workflow('SHOP-12')]);
    await org.said('Did (turn 1) /implement SHOP-11', 'SHOP-11');
    await org.said('Did (turn 1) /automate-tests SHOP-12', 'SHOP-12');
    org.say('SHOP-12', org.ana.id, '@ai [[ask deploy]]');
    await org.said('Permission needed', 'SHOP-12');
  });

  test('in the Claude app: the summary of a sleeping ticket counts, and the story\'s session is told every repository', async (t) => {
    const { org, front, back } = await story(t, { provider: 'claude-cloud', hosted: true, config: { jira: { repositoryField: 'Repository' }, agent: { cloudTask: TASK }, session: { idleMinutes: 0.05, waitHours: 1 } } });
    back.done = true;
    const [one] = await org.workflow('SHOP-11');
    await org.said('session_1', 'SHOP-11');
    const bare = (name) => path.join(org.folder, 'git', 'acme', name + '.git');
    const references = (name) => execFileSync('git', ['for-each-ref', 'refs/ticket-relay'], { cwd: bare(name), encoding: 'utf8' });
    await org.until('the pause', () => references('shop'));
    org.services.answer('SHOP-11', org.ana.id, 'Relay, last: the form is *built*');
    await org.said('goes on from here', 'SHOP-11');
    front.done = true;
    await org.workflow('SHOP-11');
    assert.equal((await one.done).code, 0);
    assert.match(await org.said('*SHOP-11 · Title of SHOP-11*: done', 'SHOP-10'), /the form is \*built\*/);
    await org.said('session_2', 'SHOP-10');
    const { text } = org.fires[1];
    assert.match(text, /name this session, .*: `SHOP-10 Vouchers`/);
    assert.match(text, /several repositories: acme\/shop, acme\/api\. This session starts in acme\/shop/);
    assert.match(text, /<ticket-summary key="SHOP-11">\nthe form is \*built\*/);
    assert.ok(!/each in its own folder/.test(text));
    assert.ok(!/several repositories/.test(org.fires[0].text));
    org.say('SHOP-10', org.ana.id, '@ai deploy');
    await org.until('the command, where the session listens', () => references('shop').trim().split('\n').length === 2);
    assert.equal(references('api'), '');
  });
});
