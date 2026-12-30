# Changelog

## 0.1.0 (not released)

First version: Jira tickets to Claude Code or Codex sessions, one Slack channel each, run by GitHub
Actions on your own or GitHub's machines.

- What passes between the jobs of the workflow no longer holds a name or an email, and commits in a public
  repository carry no email of a person.
- The template runs `tend` at minutes 7, 22, 37 and 52, away from the times when GitHub delays schedules.
- New agent `claude-cloud`: the session runs in the Claude app, where people can open it, and Slack stays connected.
- `session.waitHours`: a run goes on listening after a session in the Claude app paused, so that a message wakes it at once.
- A story with sub-tasks is a feature too, not only an epic.
- The summary of a finished ticket is posted in the feature's channel, and the feature's session starts with all of them.
- `jira.readyStatuses`: a status can start a session, instead of the label.
- A repository can choose its own `agent.taskCommand` when the workflow runs in another one.
- `claude-cloud`: the session of a feature in several repositories is told to add the others.
- A ticket that is opened again and done again brings a new session for its feature.
- Shared workflows, `relay.yml` and `relay-tend.yml`: a project needs only two short files.
- `claude-cloud`: what people write in the Claude app is posted in Slack too. While it waits, the session sleeps and a script listens.
- Every run of a ticket has a session and a channel of its own. A new run starts when the ticket is opened again, when its
  label is set again, or with *restart*.
- `claude-cloud`: only the bot writes in the channel, and there is no thread any more. The session's answers and people's
  commands travel through the repository, sealed. Sessions need no Slack connector.
- A plugin for the remote sessions, in `plugin/`: the working rules as a skill, and a hook that names the session after
  its ticket, which the Claude app does not show yet. `agent.cloudPlugin` turns it on.
- New agent `claude-app`: Claude Code on your own machine, as a session with the ticket's name that people can open in the
  Claude app. Each person uses their own login, and their tickets go to runners with their label. Not tried on a real server yet.
