/**
 * The whole flow with a real agent, and imitations of Jira, Slack and GitHub:
 *   npm run try -- claude      npm run try -- codex
 * Uses the login on this machine and a little of its plan. Checks a permission request, a commit and its
 * push, a crash in the middle, and that the same conversation goes on afterwards.
 */
import os from 'node:os';
import { organization } from './helpers.mjs';

const provider = process.argv[2];
if (!['claude', 'codex'].includes(provider)) { console.error('Usage: npm run try -- claude|codex'); process.exit(2); }
const began = Date.now();
const say = (text) => console.log(String(Math.round((Date.now() - began) / 1000)).padStart(3) + ' s  ' + text);

const cleanUp = [];
const org = await organization({ after: (job) => cleanUp.push(job) }, { provider, config: { accounts: { mode: 'machine' }, agent: {
  args: { claude: ['--model', 'haiku'], codex: [] },
  taskCommand: 'This is a connection test. Run exactly this shell command once: node -e "require(\'fs\').writeFileSync(\'hello.txt\',\'hi\')" . ' +
    'If it is refused, stop and say so. Then commit hello.txt with git. Finish with one short sentence and a Milestone line.',
} } });

// This machine's own environment, without what another agent session put there.
const own = Object.fromEntries(Object.entries(process.env).filter(([name]) => !/^(CLAUDE|ANTHROPIC|CODEX|OPENAI|GITHUB|TICKET_RELAY)/.test(name)));
const more = { ...own, HOME: os.homedir(), USERPROFILE: os.homedir(), TICKET_RELAY_CLAUDE_BIN: undefined, TICKET_RELAY_CODEX_BIN: undefined,
  GIT_CONFIG_GLOBAL: undefined, TICKET_RELAY_TIMING: '{"beat":2,"dead":6,"settle":0.5}' };

let answering = true;
let asked = 0;
const answer = (async () => {
  const known = new Set();
  while (answering) {
    for (const text of org.texts('SHOP-2')) {
      const code = /yes ([0-9a-f]{3})` or/.exec(text)?.[1];
      if (!code || known.has(code)) continue;
      known.add(code);
      asked++;
      say('asked for permission: ' + text.split('\n')[2].slice(0, 90));
      org.say('SHOP-2', org.ana.id, '@ai yes ' + code);
    }
    await new Promise((resolve) => setTimeout(resolve, 300));
  }
})();

let bridge;
try {
  [bridge] = await org.workflow('SHOP-2', more);
  await org.until('the pushed commit', () => org.branch()?.includes('hello.txt'), 90);
  say('committed and pushed, after ' + asked + ' permission requests');
  await org.until('the milestone', () => org.texts('SHOP-1').length > 2, 15);
  const id = org.session().agentSession;
  bridge.child.kill('SIGKILL');
  await bridge.done;
  await new Promise((resolve) => setTimeout(resolve, 6500));
  const before = org.texts('SHOP-2').length;
  org.say('SHOP-2', org.ana.id, '@ai Without looking at files: which file did you create? One word.');
  [bridge] = await org.workflow('SHOP-2', more);
  await org.until('an answer from memory', () => org.texts('SHOP-2').slice(before).some((text) => text.includes('hello.txt')), 60);
  if (org.session().agentSession !== id) throw new Error('A new conversation answered.');
  say('killed, started again, and it still knows');
  org.say('SHOP-2', org.ana.id, '@ai end');
  if ((await bridge.done).code !== 0 || org.session().status !== 'ended') throw new Error('It did not end cleanly.');
  say('ended. All good.');
} catch (error) {
  console.error(error.message + '\n' + (bridge?.log().slice(-1500) ?? ''));
  process.exitCode = 1;
}
answering = false;
await answer;
for (const job of cleanUp) await job();
process.exit();
