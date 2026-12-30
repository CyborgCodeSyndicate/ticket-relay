# Sessions in the Claude app from your own machine

The agent `claude-app` runs Claude Code on a Linux or macOS machine of yours, such as an EC2 server. The session
appears in the Claude app under the ticket's name, `ABC-123 Pay by card`, and Slack works as with the agent
`claude`: commands, `stop`, permission requests, summaries. What people write in the app is shown in Slack.

It needs no scheduled task, no token in GitHub and no cloud environment. It does need a login on the machine, because
Remote Control, the part of Claude Code behind this, accepts neither a token from `claude setup-token` nor an API key.

## One user for each person

Every person's tickets run with that person's own login. So each person gets a user on the machine, with their own
sign-in, their own clones and their own GitHub runners. A ticket goes to the runners with its assignee's label.

| | For Ana Petrova, ana.petrova@example.com |
| --- | --- |
| Her id, as in the names of secrets | `ANA_PETROVA` |
| The label of her runners | `ticket-relay-ana-petrova` |

A user that is not set up for the ticket's assignee refuses it, and says so in the channel.

## Set it up

1. On the machine, install Node 22, git, tmux and [Claude Code](https://code.claude.com/docs/en/setup), and what your
   project needs to build. Claude Code must be 2.1.335 or newer.
2. For each person, make a user without administrator rights. As that user, run
   [`setup-person.sh`](../templates/setup-person.sh) with the person's id and the repositories.
3. The person signs in and starts Claude once in each repository, as the script says. Claude asks there whether the
   folder is trusted and whether Remote Control may be used; nobody else should answer that.
4. As that user, register [runners](https://docs.github.com/actions/how-tos/manage-runners/self-hosted-runners/add-runners)
   with the person's label, and install them as services. One runner runs one session at a time, so take two or three.
5. In `.github/ticket-relay.json`: `"agent": { "provider": "claude-app" }`, or only for one person under `people`, or
   for one ticket with the label `ai:claude-app`.

The workflow files find the right runner by themselves; the templates and the shared workflow both do.

## Good to know

- **A login ends after about 30 days**, however much it is used. From five days before, each session that starts
  says so in its channel. After the end, a ticket is not started until the person ran `claude auth login` again.
- **Each ticket has its own folder**, a git worktree of the person's clone, so the question about trust comes once
  for each repository. There its branch is called `ticket-relay/<KEY>`; it is pushed to the feature's branch.
- **Nothing is answered for you.** When Claude Code shows a question at its start, the session does not start, and the
  channel shows the screen and what to do.
- **A message from Slack waits** while Claude works on one from the app.
- `CLAUDE_CODE_OAUTH_TOKEN` and `ANTHROPIC_API_KEY` are kept away from the session.
- The agent can do what its user can do. Keep other secrets out of that user's reach, and
  [don't put runners of your own on a public repository](https://docs.github.com/actions/reference/security/secure-use#hardening-for-self-hosted-runners).

## Not proven yet

Tried with the real Claude app, by hand on Windows: a session started with a name shows that name. Tried with an
imitation of Claude Code, in a real tmux: everything else, in `tests/app.test.mjs`. So on the first real machine, check:

1. A first ticket from the label to the summary, with a message of several lines from Slack.
2. A permission request answered in Slack, and one answered in the app.
3. That the second ticket of a repository starts without a question about trust.
4. That a session goes on under the same name after its run was cancelled on GitHub.
5. Two people at once, and what a login that ended looks like.
