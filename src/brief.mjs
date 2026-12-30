// @ts-check
/** Every text the agent receives. */

import fs from 'node:fs';
import { fill } from './config.mjs';

export const loadRules = () => fs.readFileSync(new URL('../session-rules.md', import.meta.url), 'utf8');

const safe = (text) => text.replace(/</g, '&lt;');

/** What the work is; the same text starts a session and rebuilds a lost one. */
export function describe({ issue, feature, kind, repositories, branch, tasks, allDone, elsewhere = false }) {
  const ticket = (t) => ['<ticket key="' + t.key + '" url="' + t.url + '">', safe(t.summary), '', safe(t.description).slice(0, 20_000), '</ticket>'].join('\n');
  return [
    'Work branch, already checked out: ' + branch,
    repositories.length > 1 ? (elsewhere ? 'Repositories: ' : 'Repositories, each in its own folder here: ') + repositories.join(', ') : 'Repository: ' + repositories[0],
    '',
    'From Jira, a description of the work:',
    ticket(issue),
    ...(kind === 'task' && feature.key !== issue.key ? ['', 'It belongs to this feature:', ticket(feature)] : []),
    ...(tasks?.length ? ['', 'Its tickets' + (allDone ? ', all done: ' : ': ') + tasks.map((t) => t.key + ' ' + safe(t.summary)).join('; ')] : []),
    ...(tasks ?? []).filter((t) => t.session?.summary).flatMap((t) => ['', '<ticket-summary key="' + t.key + '">', safe(t.session.summary), '</ticket-summary>']),
  ].join('\n');
}

/** For a feature whose tickets are still being worked on. */
const OPENING = 'This session is for the whole feature below. Its tickets are worked on in sessions of their own, on the same branch. ' +
  'Leave that work to them and change nothing by yourself. Read the feature, say in a few lines what it is about, then wait for commands. You will be told when every ticket is done.';

const firstCommand = (work, config, skill) => work.kind === 'feature' && !work.allDone ? OPENING :
  fill(work.kind === 'task' ? config.agent.taskCommand : config.agent.featureCommand, {
    feature: work.feature, task: work.kind === 'task' ? work.issue : undefined, repository: work.repositories[0], skill,
  });

export const firstPrompt = (work, config, skill) => firstCommand(work, config, skill) + '\n\n' + describe(work);

/** For a feature's session that has waited for this. What goes to an agent elsewhere can be public, so it holds nothing from Jira. */
export const ticketsDonePrompt = (work, config, skill) => work.elsewhere
  ? firstCommand(work, config, skill) + '\n\nTicket Relay posted the closing summary of each ticket in the Slack channel of this session. Read them there first, and fetch the branch again.'
  : firstPrompt(work, config, skill);

export const resumePrompt = () =>
  'The machine stopped while you were working, and this session goes on now. Look at the state of the repository, then continue. ' +
  'If you were waiting for a permission or an answer, ask again: earlier requests are no longer valid.';

/** For a new agent session that takes over from one whose memory is gone. */
export function handoverPrompt(work, messages, config, skill) {
  const lines = messages.map(({ from, text }) => from + ': ' + safe(text).slice(0, 3000)).join('\n\n');
  return 'You take over a ticket from an earlier session whose memory is gone. What it did is on the branch, and in the last messages of the Slack channel below. ' +
    'Read both before you act. The first command was: ' + firstCommand(work, config, skill) + '\n\n' + describe(work) + '\n\n<channel-history>\n' + lines + '\n</channel-history>';
}

export const closingPrompt = () =>
  'This session pauses now, and its memory will be lost. Commit all work, unfinished work too. Then write the handover for whoever continues: ' +
  'what is done, what is left, decisions people made, what you were about to do. Do not start anything new.';

export const donePrompt = (elsewhere = false) =>
  'The ticket is done in Jira. Write the closing summary for the people in the channel: what was built, decisions taken, anything left open. ' +
  'It is also posted in the feature\'s channel, and the session for the whole feature starts from it. Do not change anything.' + (elsewhere ? ' Post it as your last message, then stop the waiting command and end your turn.' : '');

/** For an agent that runs elsewhere and waits: nobody will write to it any more. */
export const leavePrompt = (paused) =>
  (paused ? 'Nobody wrote for a while, so this session pauses.' : 'A person ended this session.') +
  ' Commit and push all work, unfinished work too. Say what is done and what is left in your last message, in a few lines. Then stop the waiting command, if one runs, and end your turn.';

export const behindPrompt = (branch, dirty) =>
  'Somebody else pushed to ' + branch + (dirty
    ? ', and you have changes that are not committed. Commit them'
    : ', and your commits conflict with theirs. Run `git rebase origin/' + branch + '`, or finish the rebase that is already in progress; resolve the conflicts so that both changes are kept, and check the result') +
  '. Then end your turn in one or two lines; Ticket Relay pushes again.';

export const isSkill = (text, skill) => text.startsWith(skill) && /^.[a-z][\w:-]*(\s|$)/i.test(text);

/** Several commands in one turn; one that names a skill goes in alone and as it is, so that the skill runs. */
export function commandsPrompt(commands, skill) {
  if (commands.length === 1 && isSkill(commands[0].text, skill)) return commands[0].text;
  return commands.map(({ from, text }) => '<slack-message from="' + from.replace(/["<>]/g, '') + '">\n' + safe(text) + '\n</slack-message>').join('\n\n');
}

/** The lines meant for the feature's channel. */
/** What an agent elsewhere left in its thread, without the lines that are not for people. Null when it is somebody's chat. */
export function relayed(text) {
  const match = /^[\s*_]*Relay(, last)?:[*_]*\s*([\s\S]*)$/i.exec(text ?? '');
  return match && { last: Boolean(match[1]), text: match[2].replace(/\n[^\n]*\bSent using\b[^\n]*\s*$/, '').trim() };
}

export const milestones = (text) => [...text.matchAll(/^\s*(?:[-*]\s+)?\**Milestone:\**\s*(.+?)\s*$/gim)].map((match) => match[1].replace(/\*+$/, ''));
