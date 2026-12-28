# Contributing

Node 22 or newer and git; nothing to install.

```bash
npm run check   # files, templates, links
npm test        # about 80 seconds, offline
```

The tests start the real program against imitations of Jira, Slack and GitHub (`tests/fakes/services.mjs`)
and of the agents (`tests/fakes/claude.mjs`, `codex.mjs`). They need no account.

`npm run try -- claude` (or `codex`) runs the flow with the real agent and your own login.

Coding agents find their instructions in [`AGENTS.md`](AGENTS.md); [`docs/HANDOVER.md`](docs/HANDOVER.md) explains the state and the
decisions.

Ground rules: no npm dependencies; plain JavaScript with JSDoc types; the smallest change that does it; and
nothing that belongs to one company in the code. What differs between companies is a setting with a default.

## Where things are

| | |
| --- | --- |
| `src/plan.mjs` | which sessions must start |
| `src/session.mjs` | the bridge |
| `src/work.mjs` | what a ticket means: repositories, branch, channel, account |
| `src/state.mjs` | the session's record in Jira, and the lease |
| `src/providers/` | the agents |
| `src/jira.mjs`, `slack.mjs`, `host.mjs`, `workspace.mjs` | Jira, Slack, GitHub and the machine, git |
| `src/brief.mjs`, `session-rules.md` | everything the agent is told |

## Adding an agent

1. Write `src/providers/<name>.mjs` with the five members of `Provider`, described in
   [`src/providers/index.mjs`](src/providers/index.mjs). The agent must run without a screen, keep a
   conversation that can be resumed by an id, and either ask for permission through something you can answer
   or run where it needs none.
2. Add it to `providers` in that file, and its name to the choices in `src/config.mjs` and the schema.
3. Write an imitation in `tests/fakes/` that is strict about the real protocol, and run the everyday flow
   of `tests/flow.mjs` with it.
