# Ticket Relay: instructions for coding agents

This file is for every assistant that works **on** this repository. Codex reads it by itself; Claude
Code reads it through `CLAUDE.md`. If you are new here, read [`docs/HANDOVER.md`](docs/HANDOVER.md)
next: what exists, why it is built this way, what is proven and what is not, and what to do next.

(`session-rules.md` is something else: it is part of the product, the rules for the agent that a
user's ticket starts.)

## What it is

A label on a Jira ticket starts a Claude Code or Codex session on the user's own machine through GitHub
Actions. A small bridge process connects that session with one Slack channel. Any organization can use
it, with any mix of accounts.

## Commands

```bash
npm run check                          # files, templates, links; one second
npm test                               # all tests, offline, about 80 seconds
node --test tests/unit.test.mjs        # one file; start here
npm run try -- claude                  # real Claude Code or Codex against an imitated Jira and Slack
```

`npm run try` uses the login on your machine and a little of its plan. Everything else needs no account.

## Rules

- **Nothing of one company or person** in code, tests or docs: no names, addresses, keys, channels. What
  differs between organizations is a setting with a default in `src/config.mjs`. Tests use `example.com`.
- **No npm dependencies**, Node 22 or newer, plain JavaScript modules with JSDoc types, no build step: the
  GitHub action runs straight from its checkout.
- **Simple first.** Cut scope before you add an abstraction. The source is about 2,200 lines; keep it so.
- **Only `src/providers/` knows an agent**, and only `src/jira.mjs`, `slack.mjs` and `host.mjs` know their
  services. The bridge never says "if Claude".
- **Nothing from outside reaches a shell or a workflow expression.** Values travel as variables, git gets
  argument lists, ticket keys are checked.
- **The agent never gets** the tokens of Slack, Jira or GitHub. Git with the token runs in the mirror only,
  never in the agent's clone (`src/workspace.mjs`).
- **One writer for each Jira property**: `plan`, the session that holds the lease, `tend`.
- **Every fix gets a test** that fails without it. Put the situation in the name.
- The shared workflows pin this repository's own action to a commit. After a change in `src/`, move that pin in a
  second commit, or projects go on running the old code.
- A changed setting needs four places: `DEFAULTS`, `schema/config.schema.json`, the README, a test.
- Say in `docs/HOW-IT-WORKS.md` what is not proven. Never claim that something was tried when it was not.

## Never without being asked

Creating a repository, committing, pushing, publishing a package or release, calling a real Jira, Slack or
GitHub, or reading and printing anybody's token.

## Done means

`npm run check` and `npm test` pass, the docs say what the code does, and `CHANGELOG.md` has a line if users
notice the change. After a change in `src/providers/` also `npm run try` with that agent.
