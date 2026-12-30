import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { describe, test } from 'node:test';
import { unseal } from '../src/seal.mjs';
import { organization } from './helpers.mjs';

const TASK = 'https://api.anthropic.com/v1/claude_code/routines/trig_1/fire';
const cloud = (t, more = {}) => organization(t, { provider: 'claude-cloud', hosted: true, ...more, config: { agent: { cloudTask: TASK }, ...more.config } });

/** What the bridge left for the session, oldest first, read the way the session does it. */
function news(org, fire) {
  const [, reference] = /^- news: (\S+)$/m.exec(fire.text);
  const [, key] = /^- key: (\S+)$/m.exec(fire.text);
  const url = pathToFileURL(path.join(org.folder, 'git', 'acme', 'shop.git')).href;
  const [commit] = org.git(org.folder, 'ls-remote', url, reference).split('\t');
  return commit ? org.git(path.join(org.folder, 'git', 'acme', 'shop.git'), 'log', '--reverse', '--format=%B', commit).split('\n').filter(Boolean).map((line) => unseal(key, line)) : [];
}

describe('sessions in the Claude app', { concurrency: 4 }, () => {
  test('from a label to a summary: the link is posted, and the bot posts what the session says', async (t) => {
    const org = await cloud(t);
    const [bridge] = await org.workflow('SHOP-2');
    await org.said('https://claude.ai/code/session_1');
    const [fire] = org.fires;
    assert.equal(fire.task, 'trig_1');
    assert.match(fire.text, /feature\/SHOP-1-checkout/);
    assert.match(fire.text, /Pay by card/);
    assert.match(fire.text, /background command \(run_in_background\) with a time limit of 7200000 ms/);
    assert.match(fire.text, /"From the app: " and their message, word for word/);
    org.answer('SHOP-2', '**Plan**: a form.\nMilestone: the plan is ready');
    await org.said('**Plan**: a form.');
    org.answer('SHOP-2', 'second');
    await org.said('second');
    const bare = path.join(org.folder, 'git', 'acme', 'shop.git');
    await org.until('no answer is left behind', () => !org.git(bare, 'for-each-ref', 'refs/heads/ticket-relay'));
    assert.equal(org.services.texts('SHOP-2').filter((text) => text.includes('a form')).length, 1);
    await org.until('the milestone', () => org.services.texts('SHOP-1').some((text) => text.includes('the plan is ready')));

    org.say('SHOP-2', org.ana.id, '@ai go on, but secretly');
    await org.until('the first command', () => news(org, fire).length === 1);
    org.say('SHOP-2', org.ana.id, '@ai and tests');
    await org.until('the second command', () => news(org, fire).length === 2);
    assert.match(news(org, fire)[0], /^<slack-message from="Ana Petrova">\ngo on, but secretly\n/);
    assert.ok(!/secretly/.test(org.git(bare, 'log', '--all', '--format=%B')), 'nobody can read it in the repository');

    org.task.done = true;
    await org.plan('SHOP-2');
    await org.until('the last signal', () => news(org, fire).length === 3);
    org.answer('SHOP-2', 'all built', 'last');
    assert.equal((await bridge.done).code, 0);
    assert.ok(org.services.texts('SHOP-2').findIndex((text) => text === 'all built') < org.services.texts('SHOP-2').findIndex((text) => text.includes('Session ended')));
    assert.match(news(org, fire).at(-1), /closing summary.*stop the waiting command/s);
    assert.equal(org.session().status, 'ended');
    assert.equal(org.fires.length, 1);
    assert.ok(!/secretly/.test(bridge.log()), bridge.log());
  });

  test('the scripts of a session: it hears each piece of news once, and what it says is posted', { skip: process.platform === 'win32' }, async (t) => {
    const org = await cloud(t);
    await org.workflow('SHOP-2');
    await org.said('session_1');
    const [say, listen] = [...org.fires[0].text.matchAll(/```sh\n(#!\/bin\/sh[\s\S]+?)\n```/g)].map((match) => match[1]
      .replaceAll('/tmp/ticket-relay-seen', path.join(org.folder, 'seen')).replace(/\+ 7000/, '+ 2').replace('sleep 10', 'sleep 1'));
    const clone = path.join(org.folder, 'elsewhere');
    org.git(org.folder, 'clone', '--quiet', '--depth=1', pathToFileURL(path.join(org.folder, 'git', 'acme', 'shop.git')).href, clone);
    const { news: from, answers, key } = org.values();
    const wait = () => execFileSync('sh', ['-c', listen, 'wait.sh', from, key, '100'], { cwd: clone, encoding: 'utf8' }).trim();
    execFileSync('sh', ['-c', say, 'say.sh', answers, key], { cwd: clone, input: 'The **plan** – "ready"?\n\n1. `yes`\n2. $no\n' });
    await org.said('The **plan** – "ready"?\n\n1. `yes`\n2. $no');
    assert.equal(wait(), 'Nothing yet. Run it again.');
    org.say('SHOP-2', org.ana.id, '@ai one');
    await org.until('one', () => news(org, org.fires[0]).length === 1);
    assert.equal(wait(), '<slack-message from="Ana Petrova">\none\n</slack-message>');
    org.say('SHOP-2', org.ana.id, '@ai two');
    await org.until('two', () => news(org, org.fires[0]).length === 2);
    assert.equal(wait(), '<slack-message from="Ana Petrova">\ntwo\n</slack-message>');
    assert.equal(wait(), 'Nothing yet. Run it again.');
  });

  test('with the plugin the first message only holds the values, and the hook reads the name of the session', async (t) => {
    const org = await cloud(t, { config: { agent: { cloudTask: TASK, cloudPlugin: true } } });
    org.task.summary = 'Pay "by" card – fast';
    await org.workflow('SHOP-2');
    await org.said('session_1');
    const { text } = org.fires[0];
    assert.match(text, /Load the skill `ticket-relay:remote-session`/);
    assert.ok(!/How you work|#!\/bin\/sh/.test(text));
    if (process.platform === 'win32') return;
    const hook = (prompt) => execFileSync('sh', [fileURLToPath(new URL('../plugin/scripts/name-session.sh', import.meta.url))], { input: JSON.stringify({ session_id: 's', prompt, cwd: '/' }), encoding: 'utf8' });
    const wrapped = 'Carry out "this"\n\n<payload>\n' + text.replace(/^/gm, '    ') + '\n</payload>';
    assert.equal(JSON.parse(hook(wrapped)).hookSpecificOutput.sessionTitle, 'SHOP-2 Pay by card – fast');
    assert.equal(hook('Hello'), '');
  });

  test('a new run keeps the session; after a pause a new one takes over', async (t) => {
    const org = await cloud(t, { config: { agent: { cloudTask: TASK }, session: { maxHours: 0.002 } } });
    const [bridge] = await org.workflow('SHOP-2');
    await org.said('session_1');
    await bridge.done;
    assert.equal(org.session().status, 'relaunching');
    await org.workflow('SHOP-2', { TICKET_RELAY_HOME: org.folder + '/second' });
    org.say('SHOP-2', org.ana.id, '@ai still there?');
    await org.until('the command', () => news(org, org.fires[0]).length === 1);
    assert.equal(org.fires.length, 1);
  });

  test('after a long silence the same session gets the new message only, when idleMinutes is long', async (t) => {
    const org = await cloud(t, { config: { agent: { cloudTask: TASK }, session: { idleMinutes: 1440, maxHours: 0.002 } } });
    const [bridge] = await org.workflow('SHOP-2');
    await org.said('session_1');
    await bridge.done; // the job reached its limit; the session knows nothing of it
    assert.deepEqual(news(org, org.fires[0]), []);
    await org.workflow('SHOP-2', { TICKET_RELAY_HOME: org.folder + '/second' });
    org.say('SHOP-2', org.ana.id, '@ai the person is back');
    await org.until('the message', () => news(org, org.fires[0]).length === 1);
    assert.match(news(org, org.fires[0])[0], /the person is back/);
    assert.equal(org.fires.length, 1);
    assert.ok(!org.texts('SHOP-2').some((text) => text.includes('Paused')));
  });

  test('a pause tells the session, and a message starts a new one that knows the channel', async (t) => {
    const org = await cloud(t, { config: { agent: { cloudTask: TASK }, session: { idleMinutes: 0.05 } } });
    const [bridge] = await org.workflow('SHOP-2');
    await org.said('session_1');
    await org.until('the pause', () => news(org, org.fires[0]).length === 1);
    org.answer('SHOP-2', 'I built the form.', 'last');
    await org.said('**Paused.**');
    await bridge.done;
    assert.match(news(org, org.fires[0]).at(-1), /pauses.*stop the waiting command/s);
    org.say('SHOP-2', org.ana.id, '@ai go on');
    await org.workflow('SHOP-2', { TICKET_RELAY_HOME: org.folder + '/second' });
    await org.said('session_2');
    assert.match(org.fires[1].text, /You or Ticket Relay: I built the form/);
    assert.match(org.fires[1].text, /go on/);
  });

  test('with waitHours the run goes on listening after a pause, also after it moved', async (t) => {
    const org = await cloud(t, { config: { agent: { cloudTask: TASK }, session: { idleMinutes: 0.05, waitHours: 1, maxHours: 0.004 } } });
    const [bridge] = await org.workflow('SHOP-2');
    await org.said('session_1');
    await org.until('the pause', () => news(org, org.fires[0]).length === 1);
    org.answer('SHOP-2', 'half of it is built', 'last');
    await org.said('a new session goes on from here');
    await bridge.done;
    assert.equal(org.session().status, 'relaunching');
    assert.equal(org.fires.length, 1);
    await org.workflow('SHOP-2', { TICKET_RELAY_HOME: org.folder + '/second' });
    org.say('SHOP-2', org.ana.id, '@ai build the rest');
    await org.said('session_2');
    assert.match(org.fires[1].text, /half of it is built/);
    assert.match(org.fires[1].text, /build the rest/);
    assert.equal(org.session().asleep, 0);
  });

  test('a message wakes a paused agent in the same run, and Done ends one that sleeps', async (t) => {
    const org = await cloud(t, { config: { agent: { cloudTask: TASK }, session: { idleMinutes: 0.05, waitHours: 1 } } });
    const [bridge] = await org.workflow('SHOP-2');
    for (const count of [1, 2]) {
      await org.said('session_' + count);
      await org.until('pause ' + count, () => news(org, org.fires[count - 1]).length === 1);
      org.answer('SHOP-2', 'part ' + count, 'last');
      await org.until('sleep ' + count, () => org.services.texts('SHOP-2').filter((text) => text.includes('goes on from here')).length === count);
      if (count === 1) org.say('SHOP-2', org.ana.id, '@ai go on');
    }
    org.task.done = true;
    await org.plan('SHOP-2');
    assert.equal((await bridge.done).code, 0);
    assert.equal(org.session().status, 'ended');
    assert.equal(org.fires.length, 2);
  });

  test('a start that fails is said in the channel, and the next try says everything again', async (t) => {
    const org = await cloud(t);
    org.services.fail.push({ match: '/fire', status: 500, times: 1 });
    await org.workflow('SHOP-2');
    await org.said('Claude did not start the session (HTTP 500)');
    org.say('SHOP-2', org.ana.id, '@ai continue');
    await org.said('session_1');
    assert.match(org.fires[0].text, /Pay by card/);
    assert.match(org.fires[0].text, /continue/);
  });

  test('a wrong token, or no task, is said in the channel', async (t) => {
    const org = await cloud(t);
    await org.workflow('SHOP-2', { CLAUDE_CLOUD_ANA_PETROVA: 'sk-ant-oat01-other' });
    await org.said('The token does not belong to this task');
    const none = await organization(t, { provider: 'claude-cloud' });
    await none.workflow('SHOP-2');
    await none.said('No scheduled task is known');
  });
});
