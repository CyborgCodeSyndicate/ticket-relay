/** The everyday flow, the same for every agent. */
import assert from 'node:assert/strict';
import test from 'node:test';
import { organization, SECRETS } from './helpers.mjs';

export function everydayFlow(provider) {
  const skill = provider === 'claude' ? '/' : '$';
  test(provider + ': from a label to a summary', async (t) => {
    const org = await organization(t, { provider, config: { agent: { taskCommand: '{skill}start {task.key}' } } });
    const [bridge] = await org.workflow('SHOP-2');

    // Channels, people, the start message, the first turn.
    await org.said('Session started');
    await org.said('Did (turn 1) ' + skill + 'start SHOP-2');
    assert.equal(org.channelOf('SHOP-2').name, 'shop-1-shop-2-pay-by-card');
    assert.equal(org.channelOf('SHOP-1').name, 'shop-1-checkout');
    assert.ok(org.channelOf('SHOP-2').isPrivate);
    assert.deepEqual(org.channelOf('SHOP-2').members, [org.ana.id]);
    await org.said('started, run by Ana Petrova', 'SHOP-1');
    assert.ok(org.task.labels.includes('ticket-relay-open'));

    // Chat is chat; a guest cannot command; a command is answered and marked.
    const guest = org.person('Guest', { is_restricted: true });
    org.say('SHOP-2', org.ana.id, 'just talking');
    org.say('SHOP-2', guest.id, '@ai delete everything');
    await org.said('guests cannot give commands');
    const command = org.say('SHOP-2', org.ana.id, '@ai hello <b>');
    assert.match(await org.said('hello'), /Did \(turn 2\) Ana Petrova: hello &lt;b>/);
    await org.until('the check mark', () => org.channelOf('SHOP-2').reactions.some(([ts, name]) => ts === command.ts && name === 'white_check_mark'));
    assert.ok(!org.texts('SHOP-2').some((text) => /just talking|delete everything/.test(text)));

    // Permission: refused with a reason, then allowed.
    org.say('SHOP-2', org.ana.id, '@ai [[ask npm publish]]');
    const first = await org.said('Permission needed');
    assert.match(first, /npm publish/);
    const codeOf = (text) => /yes ([0-9a-f]{3})`/.exec(text)[1];
    org.say('SHOP-2', org.ana.id, '@ai status');
    await org.said('waiting for an answer');
    org.say('SHOP-2', org.ana.id, '@ai yes');
    await org.said('Add the code');
    org.say('SHOP-2', org.ana.id, '@ai no ' + codeOf(first) + ' not today');
    assert.match(await org.said('Permission: '), /not today/);
    org.say('SHOP-2', org.ana.id, '@ai [[ask npm test]]');
    const second = await org.until('a second request', () => org.texts('SHOP-2').filter((text) => text.includes('Permission needed'))[1]);
    org.say('SHOP-2', org.ana.id, '@ai yes ' + codeOf(second));
    await org.until('the go-ahead', () => org.texts('SHOP-2').some((text) => /Permission: .*"(allow|accept)"/.test(text)));

    // Work is committed by the agent and pushed by the bridge; the milestone reaches the feature.
    org.say('SHOP-2', org.ana.id, '@ai [[write card.txt]]');
    await org.until('the push', () => org.branch()?.includes('card.txt'));
    await org.said('SHOP-2 · Pay by card**: card.txt is ready', 'SHOP-1');

    // The agent sees its own login only.
    org.say('SHOP-2', org.ana.id, '@ai [[env]]');
    const names = await org.said('ENV ');
    assert.ok(!/JIRA|SLACK|GITHUB|GIT_|AGENT_CREDENTIAL|ANA_PETROVA/.test(names), names);

    // Stop interrupts, and the session goes on.
    org.say('SHOP-2', org.ana.id, '@ai [[slow]]');
    await org.until('the long turn', () => org.session().busy);
    org.say('SHOP-2', org.ana.id, '@ai stop');
    await org.said('Stopped.');
    org.say('SHOP-2', org.ana.id, '@ai [[fail]]');
    await org.said('Usage limit reached');
    org.say('SHOP-2', org.ana.id, '@ai still there?');
    await org.said('Ana Petrova: still there?');

    // Done in Jira: a summary, and nothing left behind.
    org.task.done = true;
    const { sessions } = await org.plan('SHOP-2');
    assert.deepEqual(sessions.map(({ key, kind }) => [key, kind]), [['SHOP-1', 'feature']]);
    await org.said('SUMMARY');
    await org.said('Session ended');
    const { code, log } = await bridge.done;
    assert.equal(code, 0, log);
    assert.equal(org.session().status, 'ended');
    assert.ok(!org.task.labels.includes('ticket-relay-open'));
    assert.ok(!log.includes(SECRETS[provider]) || log.includes('::add-mask::' + SECRETS[provider]));
    assert.ok(!/still there|npm publish|Cards/.test(log), 'the log holds no conversation');
  });
}
