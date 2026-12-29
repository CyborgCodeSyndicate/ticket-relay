/**
 * What both fake agents do with a prompt. Markers in the prompt script them:
 *   [[ask X]]    needs permission to run X      [[slow]]   works for a minute
 *   [[write F]]  commits a file F               [[fail]]   ends with an error
 *   [[work MS]]  takes that long
 *   [[env]]      tells the names of its environment variables
 *   [[crash]]    dies                           [[question]] asks in the middle of a turn (Codex)
 */
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';

const marker = (text, name) => new RegExp('\\[\\[' + name + '(?: ([^\\]]+))?\\]\\]').exec(text);

export async function work(text, { memory, ask, question }) {
  // Quoted history must not trigger anything again.
  const now = text.replace(/<channel-history>[\s\S]*<\/channel-history>|<ticket-summary[\s\S]*?<\/ticket-summary>/g, '');
  if (marker(now, 'crash')) process.exit(9);
  const time = marker(now, 'work')?.[1];
  if (time) await new Promise((resolve) => setTimeout(resolve, Number(time)));
  if (marker(now, 'slow')) await new Promise((resolve) => setTimeout(resolve, 60_000));
  if (marker(now, 'fail')) return { failed: true, text: 'Usage limit reached' };
  const file = marker(now, 'write')?.[1];
  if (file) {
    fs.writeFileSync(file, 'made by the agent\n');
    execFileSync('git', ['add', file]);
    execFileSync('git', ['commit', '--quiet', '-m', 'Add ' + file]);
    return { text: 'Committed ' + file + '.\nMilestone: ' + file + ' is ready' };
  }
  if (marker(now, 'env')) return { text: 'ENV ' + Object.keys(process.env).sort().join(' ') };
  const command = marker(now, 'ask')?.[1];
  if (command) return { text: 'Permission: ' + JSON.stringify(await ask(command)) };
  if (marker(now, 'question')) return { text: 'You chose ' + (await question()) };
  const kind = /Write the closing summary/.test(now) ? 'SUMMARY' : /write the handover/.test(now) ? 'HANDOVER' : /You take over a ticket/.test(now) ? 'TOOK OVER'
    : /goes on now/.test(now) ? 'GOING ON' : /Somebody else pushed/.test(now) ? 'REBASE' : 'Did';
  const said = [...now.matchAll(/<slack-message from="([^"]*)">\n([\s\S]*?)\n<\/slack-message>/g)].map((m) => m[1] + ': ' + m[2]).join(' | ');
  return { text: kind + ' (turn ' + memory.length + ') ' + (said || now.split('\n')[0].slice(0, 80)) };
}
