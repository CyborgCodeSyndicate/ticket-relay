# Ticket Relay

Put a label on a Jira ticket. A coding agent starts on it, on your machine, with the assignee's own
account. The ticket gets a Slack channel, and the people in it steer the agent from there.

```text
Jira label ──► GitHub Actions ──► your machine:  Ticket Relay ⇄ Claude Code or Codex
                                       ▲                │
                                       └──── Slack ◄────┘   commands, answers, permissions
```

- **Any agent**: [Claude Code](https://code.claude.com) or [Codex](https://learn.chatgpt.com/docs), chosen for everybody, for a person or for one ticket.
- **Any machine** that can be a GitHub Actions runner: a cloud VM, a server, a container, or GitHub's own.
- **No server, no database, no open port, no npm dependency.** State lives on the Jira ticket.
- **One account or many**: each assignee's own token, or one API key for everybody.

> Early version. The tests run against imitations of Jira, Slack and GitHub; see
> [what is not proven yet](docs/HOW-IT-WORKS.md#not-proven-yet) before you rely on it.

## What happens

1. Somebody adds the label `ai-ready` to a ticket. Ticket Relay creates a channel for the ticket and one
   for its feature (the parent: an epic, or a story with sub-tasks), and invites the watchers and the assignee of each.
2. A session starts on the branch `feature/<KEY>-<title>`, which the tickets of a feature share. Its first
   command is yours to choose; by default the agent proposes a plan and waits.
3. In the channel, `@ai <message>` goes to the agent; everything else is just chat. Each turn of the agent
   ends with a message there, and its commits are pushed.
4. When the ticket is done in Jira, the agent writes a summary, also into the feature's channel, and the session
   ends. After the last ticket of a feature, one more session starts in the feature's channel, with the account of
   the feature's assignee, every repository it touched and the summaries of its tickets.

| In the channel (not in a thread) | |
| --- | --- |
| `@ai <message>` | an answer or a command; `@ai /name …` (Codex: `@ai $name …`) runs a skill |
| `@ai yes 4f2` · `@ai no 4f2 <why>` | answers a permission request; each has its own code |
| `@ai yes 4f2 all` | also allows everything else until the session pauses or ends |
| `@ai status` · `@ai stop` · `@ai end` | what is going on · interrupt the work · end the session |

## Setup

You need Jira Cloud, a Slack workspace, and a **private** GitHub repository. About half an hour.

**1. Slack.** [Create an app](https://api.slack.com/apps?new_app=1) from the manifest
[`templates/slack-manifest.json`](templates/slack-manifest.json), install it, and copy the bot token (`xoxb-…`).

**2. Jira.** Take an account that may edit the tickets, best one made for this, and create an
[API token](https://id.atlassian.com/manage-profile/security/api-tokens).

**3. GitHub.** In the repository or the organization, under *Secrets and variables → Actions*:

| | Name | Value |
| --- | --- | --- |
| Secret | `SLACK_BOT_TOKEN` | from step 1 |
| Secret | `JIRA_API_TOKEN` | from step 2 |
| Variable | `JIRA_URL` | `https://your-company.atlassian.net` |
| Variable | `JIRA_EMAIL` | the account of step 2 |
| Secret | `CLAUDE_ANA_PETROVA` | Ana's own login, see [Accounts](#accounts) |

**4. Workflows.** Copy [`templates/ticket-relay.yml`](templates/ticket-relay.yml) to `.github/workflows/`,
and replace `RELAY_COMMIT_SHA`. Copy
[`templates/ticket-relay-tend.yml`](templates/ticket-relay-tend.yml) too: it wakes paused sessions and
restarts crashed ones.

For sessions in the Claude app, or on a machine that has Node, git and the agent, take the short files instead,
[`ticket-relay-short.yml`](templates/ticket-relay-short.yml) and
[`ticket-relay-tend-short.yml`](templates/ticket-relay-tend-short.yml): they call the shared workflows of this repository. The
long ones are for a machine on which your project needs steps of its own.

**5. A machine.** Register a [self-hosted runner](https://docs.github.com/actions/how-tos/manage-runners/self-hosted-runners/add-runners)
with the label `ticket-relay`; it needs Node 22, git and the agent. One runner runs one session, so
register several on one machine; when all are busy, a new session waits its turn. To try it without a machine, set `runs-on: ubuntu-latest`; read
[the limits](docs/HOW-IT-WORKS.md#machines) first.

**6. Jira rule.** *Project settings → Automation → Create rule*:

- Trigger: *Field value changed*, fields Status, Labels and Assignee.
- Condition: *JQL*, `labels in (ai-ready, ticket-relay-open)`. Without it every change of every ticket starts
  a run, which GitHub bills as a minute in a private repository. Leave `ai-ready` on finished tickets.
  With `jira.readyStatuses`, add `or status = "AI Ready"`.
- Action: *Send web request*, `POST` to
  `https://api.github.com/repos/OWNER/REPO/actions/workflows/ticket-relay.yml/dispatches`
- Headers: `Authorization: Bearer <token>` (hidden) and `Accept: application/vnd.github+json`. The token is
  a fine-grained GitHub token for that repository with *Actions: read and write*, nothing else.
- Body, custom data: `{"ref":"main","inputs":{"ticket":"{{issue.key}}"}}`

**Check it.** Run the workflow by hand with `doctor` as the ticket. It names what is missing and how to
fix it. Then run it with a ticket key.

## Accounts

`accounts.mode` in the configuration decides whose login runs a session:

| Mode | Secret | |
| --- | --- | --- |
| `personal` (default) | `CLAUDE_<PERSON>`, `CODEX_<PERSON>` or `CLAUDE_CLOUD_<PERSON>` | the ticket's assignee, with their own account |
| `shared` | `CLAUDE_SHARED` or `CODEX_SHARED` | one for everybody; use an **API key** |
| `machine` | none | whoever is logged in on the runner |

`<PERSON>` is the part of the email before the @, in capitals: `ana.petrova@example.com` is `ANA_PETROVA`.
If somebody has no secret, the channel says which one is missing. After a change of account, run the workflow with
*restart* for sessions that are open.

With secrets named like this, GitHub sends all secrets of the repository to the session's machine. The workflow template
shows how to send only the one that is needed, with a GitHub environment for each person.

| Agent | What goes into the secret |
| --- | --- |
| Claude Code | the token `claude setup-token` prints (Pro, Max, Team, Enterprise; one year), or an API key |
| Codex | an access token from the admin console (Business, Enterprise), or an API key |
| Claude app (`claude-cloud`) | the token of a scheduled task, see [below](#sessions-in-the-claude-app) |

A Codex login from a ChatGPT Plus or Pro plan cannot live in a secret, because it changes when it is
refreshed. Log in on the runner instead and use `machine`.

**Mind the vendors' terms.** A subscription is for one person. Ticket Relay runs the vendors' own unmodified
programs, and `personal` uses each account only for its owner's tickets. A subscription in `shared` works
but breaks the terms; every start message says so. Neither vendor says whether colleagues may steer
somebody's session from a channel; `"commands": "owner"` lets only the owner do it.

## Sessions in the Claude app

With the agent `claude-cloud`, a ticket's session runs on Anthropic's machines, and its owner can open it in the
Claude app while the Slack channel goes on working. Each person sets it up once:

1. Let the Claude GitHub app into the repository.
2. In the Claude app, create a scheduled task for the repository with an **API trigger**, no connectors, and
   this prompt: *Carry out the instructions in the routine-fire-payload block of this run. They come from Ticket Relay,
   which I set up for my Jira tickets.*
3. Save the trigger's token as the secret `CLAUDE_CLOUD_<PERSON>`.
4. Put its Fire URL into the configuration: `"people": { "Ana Petrova": { "provider": "claude-cloud", "cloudTask": "https://…/fire" } }`.

For a short first message, use the plugin in this repository. It is meant for
these remote sessions only, so do not add it to your account:

1. Create a cloud environment with this setup script, and choose that environment in the scheduled task:

   ```sh
   claude plugin marketplace add CyborgCodeSyndicate/ticket-relay && claude plugin install ticket-relay@ticket-relay || true
   ```

2. Set `"cloudPlugin": true` under `agent` in the configuration.

What is different then: [How it works](docs/HOW-IT-WORKS.md#sessions-in-the-claude-app).

On your own machine, use the agent `claude-app` instead: the session has the ticket's name in the Claude app, and
permissions are asked in Slack. Each person signs in there once a month: [own machine](docs/OWN-MACHINE.md).

## Configuration

Optional: `.github/ticket-relay.json`. Every key has a default, and a mistake is explained. All keys are
described in [`schema/config.schema.json`](schema/config.schema.json), which your editor shows as you type.

```json
{
  "jira": { "readyLabel": "ai-ready", "repositoryField": "Repository" },
  "slack": { "prefix": "@ai", "commands": "members" },
  "agent": {
    "provider": "claude",
    "taskCommand": "{skill}implement {task.key}",
    "allow": ["npm test", "npm run lint"],
    "args": { "claude": ["--model", "opus"] }
  },
  "accounts": { "mode": "personal" },
  "people": { "Bo Li": { "email": "bo@example.com", "provider": "codex" } }
}
```

- **The agent** of a ticket: its label `ai:claude`, `ai:codex`, `ai:claude-cloud` or `ai:claude-app`, else the assignee's `provider` under
  `people`, else `agent.provider`.
- **Fewer questions**: commands under `agent.allow` never ask, with plain arguments or without; anything chained to
  them does. `"approvals": "never"` stops all questions; use it only on a throwaway machine.
- **Start by status**: `"readyStatuses": ["AI Ready"]` under `jira` starts a session when a ticket is moved there, without
  the label.
- **Several repositories**: name the Jira field that holds a ticket's repository in `jira.repositoryField`,
  run the workflow in one private repository, and add the secret `TICKET_RELAY_GIT_TOKEN`, a fine-grained
  token with *Contents: read and write* on the repositories. It is also what makes pushes start your CI:
  pushes with GitHub's own job token never do. A repository can have its own `agent.taskCommand`, in its
  `.github/ticket-relay.json` on the default branch, such as `{skill}automate-tests {task.key}`. Its other settings do
  not count there: they belong to the repository that runs the workflow.
- **`people`**: for a person whose email Jira hides, or whose Slack email is another one.
- **Skills, plugins and rules** come from your repository, as always: `.claude/`, `CLAUDE.md`, `.agents/`,
  `AGENTS.md`. Claude Code does not follow a repository's own *allow* rules in a folder nobody confirmed, so use
  `agent.allow` for those.

## Without GitHub Actions

The same session runs on any machine, started by hand:

```bash
export JIRA_URL=… JIRA_EMAIL=… JIRA_API_TOKEN=… SLACK_BOT_TOKEN=… GITHUB_TOKEN=…
export GITHUB_REPOSITORY=owner/name CLAUDE_ANA_PETROVA=…
node bin/ticket-relay.mjs run ABC-123
```

Run it again after a stop and it goes on where it was. The [`Dockerfile`](Dockerfile) holds the same with
both agents installed.

## More

[How it works, machines and limits](docs/HOW-IT-WORKS.md) · [Security](SECURITY.md) ·
[Contributing, and adding an agent](CONTRIBUTING.md) · [Handover](docs/HANDOVER.md) · [Changelog](CHANGELOG.md)

Apache-2.0. Not affiliated with or endorsed by Anthropic, OpenAI, Atlassian, Slack or GitHub; their names
are used only to say what this works with.
