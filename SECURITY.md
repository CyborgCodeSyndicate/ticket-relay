# Security

Report a vulnerability through *Security → Report a vulnerability* on GitHub, not in an issue.

## What you should know before you use it

**Whoever can edit a ready ticket, or write in its channel, can make the agent work.** That is the purpose.
The agent runs on your runner with your code. So protect your main branch, review what the agent made, and
give the runner nothing it does not need.

| Risk | What Ticket Relay does | What is left to you |
| --- | --- | --- |
| Text in a ticket tries to give orders | It is marked as a description, and the agent is told what it may not do | Models can be fooled. Keep `agent.approvals` on `ask` |
| A stranger gives commands | Only full members of your workspace; no guests, no connected companies, no bots. Channels are private | Who is in the channel. `"commands": "owner"` is stricter |
| An old "yes" allows something new | Every request has its own code, and it is gone after a restart | `yes <code> all` allows everything until the next pause; `agent.allow` allows its commands always |
| The agent reads secrets | It gets its own login and a short list of harmless variables; not the tokens of Slack, Jira or GitHub | **The agent runs as the same user as Ticket Relay, so a determined one can find them.** Use narrow tokens |
| The runner gets everybody's secrets | It is GitHub's way with secret names that are worked out at run time | Use one GitHub environment for each person, as the workflow template shows |
| The agent pushes somewhere else | It has no GitHub login. The bridge pushes, never by force, from a repository of its own whose settings the agent does not touch | Branch protection |
| Somebody edits what is stored on the ticket | The secret's name is always worked out from the person and the agent, never read | Who may edit tickets decides whose account runs, as with the assignee |
| Ticket text ends up in a script | The key is checked, everything travels as a variable, git never runs through a shell | |
| A bad dependency | There are none. The templates pin actions to commits and agents to versions | Pin Ticket Relay to a commit too |

**The runner.** Use a machine or a user that does nothing else, and no runner that also serves public
repositories. Everybody whose sessions run on it can reach what is on it, other people's sessions included.
In `machine` mode that includes the login itself. The agent `claude-app` always uses the login of the machine's user, so
give each person a user of their own: [own machine](docs/OWN-MACHINE.md).

**Tokens.** The Jira account needs only the projects in use. The Jira rule's GitHub token needs only
*Actions* on one repository. `TICKET_RELAY_GIT_TOKEN` needs only *Contents* on the repositories in use.

**Public repositories** are refused, because everybody could read the logs and the branch.
`allowPublicRepository` turns that off.

**The Actions log** holds decisions and errors, never tickets, messages or what the agent wrote.
