# How it works

## The parts

| Command | Runs | Does |
| --- | --- | --- |
| `plan` | for every change of a ticket, one minute | decides which sessions must start; creates channels |
| `session` | as long as the session | the bridge between one Slack channel and one agent |
| `tend` | every 15 minutes | wakes paused sessions somebody wrote to; restarts what crashed or never got a machine, three times a day at most |
| `doctor` | when you ask | checks the setup |

The bridge runs **beside** the agent, not inside it. It reads the channel every ten seconds, gives the
agent one turn after another, posts the last message of each turn, pushes the branch, and holds back what
needs permission until somebody answers. So it is the same for every agent, and nothing has to be
installed in your repository.

- **Claude Code** runs as `claude -p`, one process a turn, always the same conversation. Permission requests
  come through a hook that is passed on the command line.
- **Codex** runs as `codex app-server`, one process for the session, because `codex exec` cannot wait for a
  permission.

## Machines

| | Your own runner | GitHub-hosted runner | By hand, or a container |
| --- | --- | --- | --- |
| Started by Jira | yes | yes | no |
| Waiting for people | free, uses one runner | billed by the minute | free |
| Pauses after | 8 hours without a message | 30 minutes | 8 hours |
| Moves to a new run after | 20 hours | 5 hours | never |
| After a pause or a move | the same conversation goes on | a new one reads the branch, the ticket and the channel's last messages; work not pushed is saved on a branch of its own | the same conversation |

"The same conversation" needs the same disk. With several machines a session may land on another one; then
it takes over as on a GitHub-hosted runner. Both limits are `session` settings.

## Sessions in the Claude app

With the agent `claude-cloud` the session runs on Anthropic's machines, and people can open it in the Claude app
and write to it there. The bridge still runs as a job, but only between Slack and the session:

- It starts the session through the API trigger of a scheduled task that belongs to the assignee, and posts the link.
- Messages travel through the repository, sealed with a key that only the bridge and the session know, because a
  repository can be public. What people command lies on a reference, `refs/ticket-relay/...`, which the session reads
  every ten seconds. The session may push only branches, so each of its answers is a small branch `ticket-relay/...`;
  the bridge posts it as the bot and deletes the branch within seconds. The session needs no Slack access.
- The first message holds the working rules and the values of the ticket. With the plugin (`agent.cloudPlugin`) it holds
  only the values: the rules are its skill `remote-session`, in `plugin/`, which is also where the long message comes from.
- The API cannot set a session's name. A hook of the plugin gives Claude Code the ticket as the name, but the Claude app
  does not show it (seen in December 2026): there the session has the name of the scheduled task until somebody renames it.
- Codex can install the same plugin, but it does not run the hook before somebody trusts it there. No agent of Ticket
  Relay starts Codex in the cloud yet, and on a runner the bridge gives the rules, so nothing needs it for Codex today.
- The app lists it under *Code > Scheduled*, in the task's history, not among the normal sessions. A normal session
  needs `claude --cloud` and a full login, which ends after 30 days and cannot live in a GitHub secret.
- What its owner writes in the app is posted in Slack by the session, so that everybody can follow.
- Until the pause a message goes to the same session, which gets only that message. Set `session.idleMinutes` to 1440 so
  that a person can answer a day later. While it waits, a script listens in the background, and
  the session sleeps. It wakes for a message, and every two hours to start the script again.
- Permissions are not asked in Slack. The session runs in Claude's auto mode, and asks in the app when it must.
- `@ai stop` cannot reach it; stop it in the app. After a pause, a message starts a new session that reads the channel.
  With `session.waitHours` the run goes on listening after the pause, so that takes seconds instead of a run of `tend`.
- One task has one repository. When a feature's tickets are in several, its session is told to add the others itself, which
  its owner's GitHub access must allow. That was tested only against imitations.

**Codex cloud** is not supported, and neither is the usual way of asking for permissions on Anthropic's machines.

- Codex cloud tasks can be continued from the command line only through an undocumented preview, which stops
  with an error whenever a permission or an answer is needed.

`claude-app` runs on your own machine and shows in the app too: see [own machine](OWN-MACHINE.md). With the other
agents a session does not appear in the vendor's app. Slack is where you see it.

## State

Three properties on the Jira ticket, invisible to people:

- `ticket-relay`, written by `plan`: the number of the ticket's run, its channel, the feature's branch, and whether the ticket is done.
- `ticket-relay-session`, written by the running session: who holds it, a sign of life every minute, the
  agent's conversation id, the last Slack message it dealt with, and its last summary.
- `ticket-relay-tend`, written by `tend`: what it woke the session for, so that it does so once.

A session that starts writes its id, waits five seconds and reads it back. Of two that start at once, one
finds the other's id and leaves. A session that is silent for five minutes counts as crashed. While a
session is open its ticket carries the label `ticket-relay-open`, which is how `tend` finds it.

A command is handed to the agent at most once. If the machine dies in the middle of a turn, the agent is
told so and looks at the repository; the command itself is not repeated. 👀 on a message means taken, ✅ done.

## Events

| In Jira | Then |
| --- | --- |
| label `ai-ready`, or a status of `jira.readyStatuses` | a session starts |
| any change while a session is paused | it wakes |
| done, for a ticket or a feature with a session | the session writes its summary and ends; a ticket's summary is posted in the feature's channel too |
| done, and it was the feature's last ticket | the feature's session starts, with the feature's assignee; it waits up to ten minutes for summaries that are still being written |
| opened again, or its label set again (or it comes back to a status of `jira.readyStatuses`) | a new run: a new session in a new channel, `<name>-2`, `-3` and so on. The branch stays. A session that still runs is told to stop, and its channel says where the work goes on. The feature gets a new channel and session too, once it had a session |
| any change after `@ai end` | nothing, until the label is set again or the workflow runs with *restart* |

A feature is an epic, or a story with sub-tasks. A story that is marked as ready itself is worked on as a ticket.

Cancelling a run on GitHub looks like a crash, so `tend` starts it again. The branch keeps its name when the feature gets
another title. To end a session, write `@ai end`.

## Not proven yet

Tested with the real Claude Code 2.1.355 and Codex 0.163.0 on personal logins: turns, permission requests,
commits, a crash, resuming. Tested with a real Jira, Slack and GitHub-hosted runner, with Claude Code and a
token from `claude setup-token`: from a change in Jira to the pushed branch, a pause, and a wake-up through
`tend` started by hand. Everything else was tested only against imitations. So check these first:

1. `doctor` on your setup, on the session's machine too.
2. A permission request that is answered after ten minutes.
3. The move to a new run after `session.maxHours` (set it to 0.1).
4. A Codex access token, and API keys.
5. `claude-cloud` when a run hands over to the next. From the label to the closing summary, and waking after a
   pause with `session.waitHours`, it worked with the real Claude app, and so did an epic: its session started
   when its last ticket was done, and took commands from the epic's channel.
6. `claude-app`: only the way it starts was tried with the real Claude app, by hand on Windows: the app showed the
   given name. Everything else ran with an imitation of Claude Code in a real tmux: see [own machine](OWN-MACHINE.md#not-proven-yet).
7. Codex on Linux in a container: its sandbox may need privileges that containers do not give.
8. A story with sub-tasks as the feature, the summaries posted in the feature's channel, and a `taskCommand` of
   each repository.
9. A second run of the same ticket, and a feature in several repositories, in the Claude app. The plugin, answers that
   travel through a branch, and a feature's session that starts by itself worked there.

Slack lets an app you made for your own workspace read channels about 50 times a minute. That is enough for
eight busy sessions at once, or some twenty-five quiet ones; more need a higher `slack.pollSeconds`. An app
that is distributed commercially is limited much further.
