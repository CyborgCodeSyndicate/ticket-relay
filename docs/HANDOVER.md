# Handover

For whoever continues, a person or a coding agent. State of 28 December 2026, version 0.1.0.

## Where things stand

The product is complete for a first release. On 28 December 2026 it ran for the first time against a real
Jira, Slack and GitHub, on GitHub-hosted runners, with Claude Code. No release is published yet.

| Proven | How |
| --- | --- |
| The whole flow, both agents, failures and races | 54 tests with imitated services, on Windows, Linux and macOS |
| Real Claude Code 2.1.355 and Codex 0.163.0: turns, permission requests, commits, crash, resume | `npm run try`, with personal logins |
| Claude Code with a real Jira, Slack and GitHub Actions: a change in Jira starts the session, channel, plan, a command, a permission request, commit and push, a pause with a handover, waking up | one test ticket; the token came from `claude setup-token` |
| The workflow files are valid | `actionlint` 1.7.12 |

| Not proven | Why it matters |
| --- | --- |
| `claude-app` on a real server | the real app showed the given name, by hand on Windows; the rest ran with an imitation in a real tmux. The list is in [own machine](OWN-MACHINE.md#not-proven-yet) |
| A permission answered with yes in a real Slack | the request was only left open there, until the session paused |
| `tend` on its schedule | works, but GitHub runs it far too rarely: once in the first ten hours instead of every 15 minutes. So paused sessions wake late, unless `session.waitHours` keeps the run listening |
| The real services with Codex, or on a runner of your own | only imitations so far |
| Codex access tokens, API keys | only a login on a machine was tried |
| A permission request that waits for hours | thirty minutes were tried; the limit is set to a week |
| Codex newer than 0.163.0 | newer versions handle a project's trust differently |
| Codex's own sandbox inside a container | it may need privileges containers do not have |

Seen in the first real run: a session that paused with a request open and is woken by a message answers
twice, once for "continue" and once for the message.

## The idea in five sentences

A Jira rule starts a GitHub workflow for a ticket. `plan` decides which sessions must start and makes the
Slack channels. `session` runs on the user's machine as long as the session lives: it reads the channel,
gives the agent one turn after another, posts the answers, holds back what needs permission, and pushes the
branch. All memory is on the Jira ticket. `tend` wakes what was paused and restarts what crashed.
[How it works](HOW-IT-WORKS.md) has the details.

## Decisions, and what was rejected

| Decision | Because | Rejected |
| --- | --- | --- |
| A bridge beside the agent | the same for every agent; can wake an idle one | hooks inside the agent: they cannot wake Codex, and die when a cloud machine sleeps |
| A GitHub job is the host | GitHub already starts processes on any machine and hands them secrets | a server of our own: a public address, its own secrets, its own operation |
| Read Slack every ten seconds | needs no public address, and works with many processes | Socket Mode: each event reaches only one of several open connections |
| The vendors' unmodified programs | the documented way to use one's own plan | their SDKs: meant for API keys, and a dependency |
| `codex app-server` | it can wait for a permission | `codex exec`: it cannot |
| No remote plugin inside the agent | the bridge does all of it; nothing to install in a repository | a plugin for each agent |
| State in Jira properties, with a lease | no database | a database; GitHub `concurrency`, which would block a restart and wake paused sessions |
| The bridge pushes, through a mirror | the agent needs no GitHub login, and cannot redirect ours | handing the agent a token |
| JSON for the configuration | the parser is built in, and editors check it with the schema | YAML: a dependency |
| `claude-cloud` and the bridge leave each other sealed messages in the repository | Anthropic's API starts a session, but cannot read it or write to it | a full Claude login in a GitHub secret; the person's Slack connector, which writes in their name |

## Known limits, accepted for now

- **GitHub sends every secret of the repository to the session's machine**, because the secret's name is
  worked out at run time. The template shows the stricter way, one GitHub environment for each person.
- The agent runs as the same user as the bridge. A determined agent can find the bridge's tokens.
  Running it as another user would close that; it needs a prepared machine.
- On a GitHub-hosted machine the conversation is lost at each pause. A new one reads the channel.
- Moving a shared account from a subscription to an API key may need a *restart* of open sessions.
- Replies in Slack threads are not read. The start message says so.
- A command that arrives while the agent works waits for the next turn.

## What to do next, in this order

1. **Choose the owner.** Create the repository with the account that should own it. Look at
   `git config user.email` first: commits carry that address for good. Confirm that whoever holds the rights
   to the idea and to earlier versions of it agrees to publish it under Apache-2.0.
2. Check that the name is still free.
3. Run the test workflow; it covers Windows, Linux and macOS.
4. Follow the README in a test Jira project, a test Slack workspace and a private test repository. Start
   with `doctor`, then the list in [Not proven yet](HOW-IT-WORKS.md#not-proven-yet). Write down what the
   README got wrong.
5. Raise the versions of the agents in the `Dockerfile`, the template and `TESTED` in `src/doctor.mjs`, with
   `npm run try` for each.
6. Tag `v0.1.0`, and put its commit into the templates' instructions.

Good ideas after that: send a message into a running turn; run the agent as another user; keep the
conversation on GitHub-hosted machines (it would have to be encrypted); the vendors' cloud machines, once
they can ask for permission.

## The configuration for coding agents in this repository

| File | For | Holds |
| --- | --- | --- |
| [`AGENTS.md`](../AGENTS.md) | both | commands, rules, what "done" means. The one place to change them |
| [`CLAUDE.md`](../CLAUDE.md) | Claude Code | brings in `AGENTS.md`, and adds what only concerns Claude Code |
| [`.claude/settings.json`](../.claude/settings.json) | Claude Code | checks run without a question; pushing and publishing ask; `.env` files stay closed |
| [`.codex/config.toml`](../.codex/config.toml) | Codex | works freely in the folder, asks beyond it; local network for the tests |

None of them names an account, so any login works. To continue, open the folder and say:

> Read docs/HANDOVER.md, run `npm run check` and `npm test`, then tell me what you would do next.

**Claude Code:** `cd ticket-relay`, `claude`, and accept the question whether you trust the folder.
**Codex:** `cd ticket-relay`, `codex`, and trust the folder too, or `.codex/config.toml` is not read.
To change the account: `claude auth login`, or `codex login`.
