@AGENTS.md

# Only for Claude Code

- `.claude/settings.json` lets the checks run without a question, and asks before anything leaves the
  machine. Your own additions belong in `.claude/settings.local.json`, which git ignores.
- `npm run try` starts a second `claude`. Inside a session of the desktop app that one cannot use the app's
  login: run `claude auth login` once in a terminal.
- To check the hook that asks for permission, look at `src/providers/claude.mjs` and `claude-hook.mjs`
  together. The fake in `tests/fakes/claude.mjs` really runs the hook.
