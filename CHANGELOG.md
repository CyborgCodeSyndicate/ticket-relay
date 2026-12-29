# Changelog

## 0.1.0 (not released)

First version: Jira tickets to Claude Code or Codex sessions, one Slack channel each, run by GitHub
Actions on your own or GitHub's machines.

- What passes between the jobs of the workflow no longer holds a name or an email, and commits in a public
  repository carry no email of a person.
- The template runs `tend` at minutes 7, 22, 37 and 52, away from the times when GitHub delays schedules.
- New agent `claude-cloud`: the session runs in the Claude app, where people can open it, and Slack stays connected.
- `session.waitHours`: a run goes on listening after a session in the Claude app paused, so that a message wakes it at once.
