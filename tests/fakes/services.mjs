/** Jira, Slack and GitHub in memory, behind one local server. Only what Ticket Relay uses, and strict about it. */

import http from 'node:http';

const NAMES = { summary: 'Summary', assignee: 'Assignee', customfield_1: 'Repository' };

export async function startServices() {
  const issues = new Map();
  const channels = new Map(); // id → { name, members, messages, reactions }
  const users = new Map();
  const world = { issues, channels, users, dispatches: [], fires: [], runs: [], calls: [], fail: [], isPrivate: true };
  let clock = Math.floor(Date.now() / 1000);
  let count = 0;
  const stamp = () => {
    clock = Math.max(clock, Math.floor(Date.now() / 1000));
    return clock + '.' + String(++count).padStart(6, '0');
  };

  world.person = (name, more = {}) => {
    const id = 'U' + (users.size + 1);
    const email = name.toLowerCase().replace(/ /g, '.') + '@example.com';
    users.set(id, { id, name, real_name: name, team_id: 'T1', profile: { email }, ...more });
    return { id, jira: { accountId: 'J' + id, displayName: name, emailAddress: email } };
  };
  world.issue = (key, fields = {}) => {
    const { done = false, level = 0, parent, labels = [], assignee, watchers = [], repository, summary = 'Title of ' + key, description = '' } = fields;
    issues.set(key, { key, done, level, parent, labels, assignee, watchers, repository, summary, description, properties: {}, changes: [] });
    return issues.get(key);
  };
  /** Somebody sets a ticket's labels, and Jira remembers it. */
  world.relabel = (key, labels) => {
    const issue = issues.get(key);
    issue.changes.unshift({ id: String(10_000 + ++count), items: [{ field: 'labels', fromString: issue.labels.join(' '), toString: labels.join(' ') }] });
    issue.labels = labels;
  };
  world.channelOf = (key) => channels.get(issues.get(key).properties['ticket-relay']?.channel);
  world.texts = (key) => (world.channelOf(key)?.messages ?? []).filter((m) => m.bot_id).map((m) => m.text);
  world.say = (key, user, text) => {
    const message = { type: 'message', user, text, ts: stamp() };
    world.channelOf(key).messages.push(message);
    return message;
  };

  /** What an agent elsewhere writes, in its person's name, into the thread the bridge gave it. */
  world.answer = (key, user, text) => {
    const { messages } = world.channelOf(key);
    const thread = messages.findLast((m) => m.bot_id && m.text.includes('answers in this thread')).ts;
    messages.push({ type: 'message', user, text: text + '\n*Sent using* Claude', thread_ts: thread, ts: stamp() });
    return thread;
  };

  const jira = (method, url, body) => {
    const route = url.pathname.replace('/rest/api/2/', '');
    if (route === 'myself') return { displayName: 'Relay service' };
    if (route === 'mypermissions') return { permissions: { EDIT_ISSUES: { havePermission: true } } };
    if (route === 'search/jql') {
      const jql = url.searchParams.get('jql');
      const parent = /^parent = (\S+)$/.exec(jql)?.[1];
      const label = /^labels = "(.+)"$/.exec(jql)?.[1];
      return { issues: [...issues.values()].filter((i) => (parent ? i.parent === parent : i.labels.includes(label))).map(({ key }) => ({ key })) };
    }
    const [, key, rest = ''] = /^issue\/([^/]+)\/?(.*)$/.exec(route) ?? [];
    const issue = issues.get(key);
    if (!issue) return null;
    if (rest === 'watchers') return { watchers: issue.watchers };
    if (rest.startsWith('properties/')) {
      const name = rest.slice('properties/'.length);
      if (method === 'PUT') { issue.properties[name] = body; return {}; }
      return issue.properties[name] && { key: name, value: issue.properties[name] };
    }
    if (method === 'PUT') {
      for (const { add, remove } of body.update.labels) {
        if (add && !issue.labels.includes(add)) issue.labels.push(add);
        if (remove) issue.labels = issue.labels.filter((label) => label !== remove);
      }
      return {};
    }
    return {
      key, names: NAMES, properties: structuredClone(issue.properties),
      ...(url.searchParams.get('expand')?.includes('changelog') && { changelog: { histories: issue.changes } }),
      fields: {
        summary: issue.summary, description: issue.description, labels: issue.labels, customfield_1: issue.repository ?? null,
        issuetype: { name: issue.level > 0 ? 'Epic' : 'Task', hierarchyLevel: issue.level },
        status: issue.done ? { name: 'Done', statusCategory: { key: 'done' } } : { name: issue.status ?? 'To Do', statusCategory: { key: 'new' } },
        subtasks: [...issues.values()].filter((i) => i.parent === key && i.level < 0).map((i) => ({ key: i.key })),
        parent: issue.parent && { key: issue.parent }, assignee: issue.assignee ?? null,
      },
    };
  };

  const slack = (method, p) => {
    const channel = channels.get(p.channel);
    switch (method) {
      case 'auth.test': return { user_id: 'UBOT', user: 'relay', team: 'Acme', team_id: 'T1' };
      case 'conversations.create': {
        if (!/^[a-z0-9_-]{1,80}$/.test(p.name)) return 'invalid_name_specials';
        if ([...channels.values()].some((c) => c.name === p.name)) return 'name_taken';
        const id = 'C' + (channels.size + 1);
        channels.set(id, { id, name: p.name, isPrivate: p.is_private === 'true', members: [], messages: [], reactions: [] });
        return { channel: { id } };
      }
      case 'users.conversations': return { channels: [...channels.values()].map(({ id, name }) => ({ id, name })) };
      case 'users.lookupByEmail': {
        const user = [...users.values()].find((u) => u.profile.email === p.email);
        return user ? { user } : 'users_not_found';
      }
      case 'users.info': return users.has(p.user) ? { user: users.get(p.user) } : 'user_not_found';
      case 'conversations.invite': {
        if (channel.members.includes(p.users)) return 'already_in_channel';
        channel.members.push(p.users);
        return {};
      }
      case 'chat.postMessage': {
        if (!channel) return 'channel_not_found';
        const said = p.markdown_text ?? p.text;
        if (!said || said.length > 12_000) return 'msg_too_long';
        const ts = stamp();
        channel.messages.push({ type: 'message', bot_id: 'B1', user: 'UBOT', text: said, ts });
        return { ts };
      }
      case 'reactions.add': channel.reactions.push([p.timestamp, p.name]); return {};
      case 'conversations.history': {
        const newest = channel.messages.filter((m) => !m.thread_ts && m.ts > (p.oldest ?? '0')).slice(-Number(p.limit)).reverse();
        return { messages: newest };
      }
      case 'conversations.replies': return { messages: channel.messages.filter((m) => (m.ts === p.ts) || (m.thread_ts === p.ts && m.ts > (p.oldest ?? '0'))) };
      default: return 'unknown_method';
    }
  };

  const server = http.createServer(async (request, response) => {
    let text = '';
    for await (const part of request) text += part;
    const url = new URL(request.url, 'http://localhost');
    const send = (status, body, headers = {}) => { response.writeHead(status, { 'content-type': 'application/json', ...headers }); response.end(body === undefined ? '' : JSON.stringify(body)); };
    world.calls.push(request.method + ' ' + url.pathname);
    const failure = world.fail.find((f) => f.times > 0 && (request.method + ' ' + url.pathname).includes(f.match));
    if (failure) { failure.times--; return send(failure.status, {}, failure.headers); }

    if (url.pathname.startsWith('/rest/')) {
      const answer = jira(request.method, url, text && JSON.parse(text));
      return answer ? send(200, answer) : send(404, {});
    }
    if (url.pathname.startsWith('/slack/')) {
      const answer = slack(url.pathname.slice('/slack/'.length), Object.fromEntries(new URLSearchParams(text)));
      return send(200, typeof answer === 'string' ? { ok: false, error: answer } : { ok: true, ...answer },
        { 'x-oauth-scopes': 'chat:write,reactions:write,users:read,users:read.email,groups:write,groups:read,groups:history' });
    }
    const task = /^\/v1\/claude_code\/routines\/(\w+)\/fire$/.exec(url.pathname)?.[1];
    if (task) {
      if (request.headers.authorization !== 'Bearer sk-ant-oat01-task' || !request.headers['anthropic-version']) return send(401, { error: { message: 'wrong token' } });
      world.fires.push({ task, text: JSON.parse(text).text });
      return send(200, { type: 'routine_fire', claude_code_session_id: 'session_' + world.fires.length, claude_code_session_url: 'https://claude.ai/code/session_' + world.fires.length });
    }
    if (url.pathname.endsWith('/dispatches')) { world.dispatches.push(JSON.parse(text)); return send(204); }
    if (url.pathname.endsWith('/runs')) return send(200, { workflow_runs: url.searchParams.get('status') === 'queued' ? world.runs.map((display_title) => ({ display_title })) : [] });
    return send(404, {});
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  world.url = 'http://127.0.0.1:' + server.address().port;
  world.close = () => { server.closeAllConnections(); server.close(); };
  return world;
}
