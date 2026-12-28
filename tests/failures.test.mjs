import assert from 'node:assert/strict';
import fs from 'node:fs';
import { describe, test } from 'node:test';
import { organization } from './helpers.mjs';

describe('when something is wrong', { concurrency: 4 }, () => {
  test('nobody assigned, then no secret: each is said once in the channel', async (t) => {
    const org = await organization(t);
    org.task.assignee = null;
    const first = await org.plan('SHOP-2');
    assert.equal(first.code, 1);
    await org.plan('SHOP-2');
    assert.equal(org.texts('SHOP-2').filter((text) => text.includes('Nobody is set as Assignee')).length, 1);
    org.task.assignee = org.person('Bo Li').jira;
    const [bridge] = await org.workflow('SHOP-2');
    assert.equal((await bridge.done).code, 1);
    await org.said('no GitHub secret `CLAUDE_BO_LI`');
    assert.equal(org.session(), undefined, 'nothing was started');
  });

  test('what goes through the log of GitHub names nobody, and a public repository gets no email', async (t) => {
    const org = await organization(t, { config: { allowPublicRepository: true } });
    fs.writeFileSync(org.env.GITHUB_EVENT_PATH, JSON.stringify({ repository: { private: false, visibility: 'public' } }));
    const { sessions, log } = await org.plan('SHOP-2');
    assert.ok(!/@|Petrova/.test(JSON.stringify(sessions) + log), JSON.stringify(sessions) + log);
    const bridge = org.start(['session', JSON.stringify(sessions[0])]);
    await org.said('account of Ana Petrova');
    org.say('SHOP-2', org.ana.id, '@ai [[write card.txt]]');
    await org.until('the push', () => org.branch()?.includes('card.txt'));
    const bare = org.folder + '/git/acme/shop.git';
    assert.equal(org.git(bare, 'log', '-1', '--format=%an %ae', 'feature/SHOP-1-checkout'), 'Ana Petrova ticket-relay@localhost');
    assert.ok(!/@example|Petrova/.test(bridge.log()), bridge.log());
  });

  test('a ticket given to somebody else before its session starts does not run on the wrong account', async (t) => {
    const org = await organization(t);
    const { sessions } = await org.plan('SHOP-2');
    org.task.assignee = org.person('Bo Li').jira;
    const { code } = await org.start(['session', JSON.stringify(sessions[0])]).done;
    assert.equal(code, 1);
    await org.said('given to somebody else');
  });

  test('a ticket chooses its agent by label, a person by the configuration', async (t) => {
    const org = await organization(t, { config: { people: { 'Ana Petrova': { provider: 'codex' } } } });
    assert.equal((await org.plan('SHOP-2')).sessions[0].secret, 'CODEX_ANA_PETROVA');
    org.task.labels.push('AI:Claude'.toLowerCase());
    assert.equal((await org.plan('SHOP-2')).sessions[0].secret, 'CLAUDE_ANA_PETROVA');
    org.task.labels.splice(-1, 1, 'ai:other');
    assert.match((await org.plan('SHOP-2')).log, /names no agent/);
  });

  test('strange tickets and a public repository are refused before anything happens', async (t) => {
    const org = await organization(t);
    for (const key of ['SHOP-2; rm -rf /', '$(id)', '../x', '']) assert.match((await org.plan(key)).log, /Not a Jira key/, key);
    fs.writeFileSync(org.env.GITHUB_EVENT_PATH, JSON.stringify({ repository: { private: false, visibility: 'public' } }));
    assert.match((await org.plan('SHOP-2')).log, /This repository is public/);
    assert.deepEqual(org.calls, []);
  });

  test('no label, or a repository that is not one', async (t) => {
    const org = await organization(t, { config: { jira: { repositoryField: 'Repository' } } });
    org.task.repository = '../../etc';
    assert.match((await org.plan('SHOP-2')).log, /not a repository name/);
    org.task.labels = [];
    assert.match((await org.plan('SHOP-2')).log, /has no label/);
    assert.match((await org.plan('SHOP-1')).log, /starts when all its tickets are done/);
  });

  test('Jira and Slack stumble, and the session goes on', async (t) => {
    const org = await organization(t);
    org.fail.push({ match: 'conversations.create', status: 429, headers: { 'retry-after': '1' }, times: 1 }, { match: 'GET /rest', status: 503, times: 2 });
    await org.workflow('SHOP-2');
    await org.said('Did (turn 1)');
    org.fail.push({ match: 'ticket-relay-session', status: 500, times: 4 }, { match: 'conversations.history', status: 500, times: 3 });
    org.say('SHOP-2', org.ana.id, '@ai are you there');
    await org.said('are you there');
    org.fail.push({ match: 'chat.postMessage', status: 500, times: 1 });
    org.say('SHOP-2', org.ana.id, '@ai once more');
    await org.said('once more');
  });

  test('the agent is missing, or a branch cannot be prepared', async (t) => {
    const org = await organization(t, { config: { git: { base: 'nowhere' } } });
    const [missing] = await org.workflow('SHOP-2', { TICKET_RELAY_CLAUDE_BIN: '["no-such-program"]' });
    assert.equal((await missing.done).code, 1);
    await org.said('`claude` is not installed');
    const [bridge] = await org.workflow('SHOP-2');
    assert.equal((await bridge.done).code, 1);
    await org.said('has no branch nowhere');
    assert.equal(org.session().status, 'parked');
    fs.writeFileSync(org.configFile, JSON.stringify({ slack: { pollSeconds: 1 } }));
    await org.workflow('SHOP-2');
    await org.said('Did (turn 1)');
  });

  test('only the owner of the account may command, when so configured', async (t) => {
    const org = await organization(t, { config: { slack: { commands: 'owner' } } });
    const bo = org.person('Bo Li');
    await org.workflow('SHOP-2');
    await org.said('Did (turn 1)');
    org.say('SHOP-2', bo.id, '@ai mine');
    await org.said('only the owner of the account');
    org.say('SHOP-2', org.ana.id, '@ai yours');
    await org.said('Ana Petrova: yours');
  });

  test('state of a newer version is not touched', async (t) => {
    const org = await organization(t);
    org.task.properties['ticket-relay'] = { v: 2 };
    assert.match((await org.plan('SHOP-2')).log, /newer Ticket Relay/);
  });

  test('doctor finds what is missing, and passes a good setup', async (t) => {
    const org = await organization(t);
    const good = await org.start(['doctor', 'SHOP-2']).done;
    assert.equal(good.code, 0, good.log);
    assert.match(good.log, /SHOP-2 has every configured field/);
    const bad = await org.start(['doctor'], { SLACK_BOT_TOKEN: '', TICKET_RELAY_CLAUDE_BIN: '["no-such-program"]' }).done;
    assert.equal(bad.code, 1);
    assert.match(bad.log, /FAIL Slack: SLACK_BOT_TOKEN not set/);
    assert.match(bad.log, /FAIL Agent: `claude` is not installed/);
    assert.deepEqual((await org.plan('doctor')).sessions, [{ key: 'doctor' }]);
  });
});
