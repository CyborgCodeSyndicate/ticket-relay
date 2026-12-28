import test from 'node:test';
import { everydayFlow } from './flow.mjs';
import { organization } from './helpers.mjs';
everydayFlow('codex');

test('codex: a question in the middle of a turn is answered from the channel', async (t) => {
  const org = await organization(t, { provider: 'codex' });
  await org.workflow('SHOP-2');
  await org.said('Did (turn 1)');
  org.say('SHOP-2', org.ana.id, '@ai [[question]]');
  await org.said('Which one?\n- red\n- blue');
  org.say('SHOP-2', org.ana.id, '@ai blue');
  await org.said('You chose blue');
});

test('codex: a process that dies is started again with the same thread', async (t) => {
  const org = await organization(t, { provider: 'codex' });
  await org.workflow('SHOP-2');
  await org.said('Did (turn 1)');
  org.say('SHOP-2', org.ana.id, '@ai [[crash]]');
  await org.said('Codex stopped unexpectedly');
  org.say('SHOP-2', org.ana.id, '@ai again');
  await org.said('Did (turn 3) Ana Petrova: again');
});
