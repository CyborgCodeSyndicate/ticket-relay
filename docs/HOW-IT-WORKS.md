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

**The vendors' own cloud machines** (Claude Code on the web, Codex cloud) are not supported. They are built
to be steered from the vendor's app, and what this project needs is missing there today:

- Claude's cloud sessions can be started from outside, but reading their answers and sending messages needs
  a full login on some other machine, and the session's machine sleeps when it is idle.
- Codex cloud tasks can be continued from the command line only through an undocumented preview, which stops
  with an error whenever a permission or an answer is needed.

A session on your own machine does not appear in the vendor's app. Slack is where you see it.

## State

Three properties on the Jira ticket, invisible to people:

- `ticket-relay`, written by `plan`: the channel, the feature's branch, and whether the ticket is done.
- `ticket-relay-session`, written by the running session: who holds it, a sign of life every minute, the
  agent's conversation id, and the last Slack message it dealt with.
- `ticket-relay-tend`, written by `tend`: what it woke the session for, so that it does so once.

A session that starts writes its id, waits five seconds and reads it back. Of two that start at once, one
finds the other's id and leaves. A session that is silent for five minutes counts as crashed. While a
session is open its ticket carries the label `ticket-relay-open`, which is how `tend` finds it.

A command is handed to the agent at most once. If the machine dies in the middle of a turn, the agent is
told so and looks at the repository; the command itself is not repeated. 👀 on a message means taken, ✅ done.

## Events

| In Jira | Then |
| --- | --- |
| label `ai-ready` | a session starts |
| any change while a session is paused | it wakes |
| done, for a ticket or a feature with a session | the session writes its summary and ends |
| done, and it was the feature's last ticket | the feature's session starts, with the feature's assignee |
| opened again | a new session starts, if the label is still there |
| any change after `@ai end` | nothing; run the workflow with *restart* |

Cancelling a run on GitHub looks like a crash, so `tend` starts it again. The branch keeps its name when the feature gets
another title. To end a session, write `@ai end`.

## Not proven yet

Tested with the real Claude Code 2.1.355 and Codex 0.163.0 on personal logins: turns, permission requests,
commits, a crash, resuming. Tested with a real Jira, Slack and GitHub-hosted runner, with Claude Code and a
token from `claude setup-token`: from a change in Jira to the pushed branch, a pause, and a wake-up through
`tend` started by hand. Everything else was tested only against imitations. So check these first:

1. `doctor` on your setup, on the session's machine too.
2. A permission request that is answered after ten minutes.
3. `tend` on its schedule; the move to a new run after `session.maxHours` (set it to 0.1).
4. A Codex access token, and API keys.
5. Codex on Linux in a container: its sandbox may need privileges that containers do not give.

Slack lets an app you made for your own workspace read channels about 50 times a minute. That is enough for
eight busy sessions at once, or some twenty-five quiet ones; more need a higher `slack.pollSeconds`. An app
that is distributed commercially is limited much further.
