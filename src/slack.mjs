// @ts-check
/** Slack: channels, messages, and who may give a command. */

import { request } from './http.mjs';

/** Slack allows 12,000 characters in a markdown message. */
const LIMIT = 11_000;

export function slackClient(token, api = process.env.SLACK_API_URL ?? 'https://slack.com/api') {
  const users = new Map();
  let me;

  const call = async (method, params = {}, { safe = true } = {}) => {
    const body = new URLSearchParams();
    for (const [key, value] of Object.entries(params)) if (value !== undefined && value !== null) body.set(key, String(value));
    const response = await request(api + '/' + method, {
      method: 'POST',
      headers: { authorization: 'Bearer ' + token, 'content-type': 'application/x-www-form-urlencoded' },
      body: body.toString(),
    }, { safe });
    const answer = await response.json().catch(() => ({ ok: false, error: 'HTTP ' + response.status }));
    if (!answer.ok) throw Object.assign(new Error('Slack ' + method + ': ' + answer.error), { code: answer.error });
    return { ...answer, scopes: response.headers.get('x-oauth-scopes') };
  };

  const slack = {
    /** The bot itself: { user_id, team_id, enterprise_id, scopes }. */
    me: async () => (me ??= await call('auth.test')),

    /** Post markdown; long texts become several messages. Returns the last one's timestamp. */
    async post(channel, text) {
      let ts;
      for (const part of split(text)) {
        ({ ts } = await call('chat.postMessage', { channel, markdown_text: quiet(part), unfurl_links: false, unfurl_media: false }, { safe: false }));
      }
      return ts;
    },

    /** Say again what an agent wrote in a thread. Its text is in Slack's own notation already. */
    repeat: (channel, text) => call('chat.postMessage', { channel, text: quiet(text), unfurl_links: false, unfurl_media: false }, { safe: false }),

    /** Messages in a thread after `oldest`, oldest first. */
    async replies(channel, thread, oldest) {
      const { messages } = await call('conversations.replies', { channel, ts: thread, oldest, limit: 200 });
      return messages.filter((message) => message.ts > oldest && message.ts !== thread).sort((a, b) => (a.ts < b.ts ? -1 : 1));
    },

    react: (channel, timestamp, name) => call('reactions.add', { channel, timestamp, name }).catch(() => {}),

    /** Messages after `oldest`, oldest first, replies in threads not included. */
    async history(channel, oldest) {
      const messages = [];
      let cursor;
      do {
        const page = await call('conversations.history', { channel, oldest, limit: 200, cursor });
        messages.push(...page.messages);
        cursor = page.response_metadata?.next_cursor;
      } while (cursor);
      return messages.filter((message) => message.ts > oldest).sort((a, b) => (a.ts < b.ts ? -1 : 1));
    },

    /** The newest messages, oldest first. */
    recent: async (channel, limit) => (await call('conversations.history', { channel, limit })).messages.reverse(),

    async user(id) {
      if (!users.has(id)) users.set(id, (await call('users.info', { user: id })).user);
      return users.get(id);
    },

    userByEmail: async (email) => (await call('users.lookupByEmail', { email })).user,

    /** The channel's id, created when it does not exist yet. */
    async openChannel(name, isPrivate) {
      try {
        return (await call('conversations.create', { name, is_private: isPrivate })).channel.id;
      } catch (error) {
        if (/** @type {any} */ (error).code !== 'name_taken') throw error;
      }
      let cursor;
      do {
        const page = await call('users.conversations', { types: 'public_channel,private_channel', exclude_archived: true, limit: 200, cursor });
        const found = page.channels.find((channel) => channel.name === name);
        if (found) return found.id;
        cursor = page.response_metadata?.next_cursor;
      } while (cursor);
      throw new Error('Slack already has a channel #' + name + ' that this app is not in. Rename it, or invite the app.');
    },

    async invite(channel, user) {
      try {
        await call('conversations.invite', { channel, users: user });
      } catch (error) {
        if (!['already_in_channel', 'cant_invite_self'].includes(/** @type {any} */ (error).code)) throw error;
      }
    },

    /** Why this person may not command the session, or null when they may. */
    async refusal(userId, { owner }) {
      const [user, bot] = await Promise.all([
        slack.user(userId).catch((error) => { if (error.code === 'user_not_found') return { deleted: true }; throw error; }), slack.me()]);
      if (user.is_bot || user.deleted) return 'not a person';
      const sameCompany = user.team_id === bot.team_id || (bot.enterprise_id && user.enterprise_user?.enterprise_id === bot.enterprise_id);
      if (user.is_restricted || user.is_ultra_restricted || user.is_stranger || !sameCompany) return 'guests cannot give commands';
      if (owner && owner !== userId) return 'only the owner of the account can give commands here';
      return null;
    },
  };
  return slack;
}

/** An agent's text must never call a whole channel. */
const quiet = (text) => text.replace(/<!/g, '<\u200b!');

/** Cut at line ends where possible. */
export function split(text, limit = LIMIT, most = 4) {
  const parts = [];
  let rest = text.trim() || '(no text)';
  while (rest.length > limit && parts.length < most - 1) {
    const cut = rest.lastIndexOf('\n', limit);
    const end = cut > limit / 2 ? cut : limit;
    parts.push(rest.slice(0, end));
    rest = rest.slice(end).trimStart();
  }
  parts.push(rest.length > limit ? rest.slice(0, limit) + '\n\n… (' + (rest.length - limit) + ' more characters not shown)' : rest);
  return parts;
}

const decode = (text) => text.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');

/** The command in a message, or null when it is only people talking. */
export function commandText(message, { prefix, bot }) {
  if (message.bot_id || !message.user || (message.subtype && message.subtype !== 'file_share')) return null;
  const text = decode(message.text ?? '').trim();
  for (const start of [prefix, '<@' + bot + '>']) {
    if (!text.toLowerCase().startsWith(start.toLowerCase())) continue;
    const rest = text.slice(start.length);
    if (rest === '' || /^[\s:,]/.test(rest)) return rest.replace(/^[\s:,]+/, '').trim();
  }
  return null;
}
