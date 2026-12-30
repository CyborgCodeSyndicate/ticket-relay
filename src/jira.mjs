// @ts-check
/** Jira Cloud: tickets, people, and what Ticket Relay remembers on a ticket. */

import { plain } from './config.mjs';
import { request } from './http.mjs';
import { roundOf } from './state.mjs';

/** Written by `plan` only: { v, round, channel, done, ticketsDone, notice, marked, branch }. */
export const TICKET = 'ticket-relay';
/** Written by the session that holds the lease only; see state.mjs. */
export const SESSION = 'ticket-relay-session';
/** On a ticket while its session is open, so that `tend` can find it. */
export const OPEN_LABEL = 'ticket-relay-open';

export const isKey = (text) => /^[A-Z][A-Z0-9_]*-\d+$/.test(text ?? '');

export function jiraClient({ url, email, token }) {
  const base = String(url ?? '').replace(/\/+$/, '');
  // Version 2 returns descriptions as text; version 3 returns a document tree.
  const call = async (method, route, body) => {
    const response = await request(base + '/rest/api/2/' + route, {
      method,
      headers: {
        authorization: 'Basic ' + Buffer.from(email + ':' + token).toString('base64'),
        'content-type': 'application/json',
        accept: 'application/json',
      },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
    if (response.status === 404 && method === 'GET' && route.includes('/properties/')) return null;
    if (!response.ok) {
      const error = new Error('Jira ' + method + ' ' + route.split('?')[0] + ': HTTP ' + response.status);
      throw Object.assign(error, { status: response.status });
    }
    const text = await response.text();
    return text ? JSON.parse(text) : null;
  };
  const known = (state) => {
    if (state?.v > 1) throw new Error('This ticket was handled by a newer Ticket Relay. Update the version your workflow uses.');
    return state;
  };

  const client = {
    myself: () => call('GET', 'myself'),

    async ticket(key) {
      const issue = await call('GET', 'issue/' + key + '?expand=names,changelog&properties=' + TICKET + ',' + SESSION);
      const { fields } = issue;
      const state = known(issue.properties?.[TICKET]) ?? {};
      const last = known(issue.properties?.[SESSION]) ?? null;
      const ids = Object.fromEntries(Object.entries(issue.names ?? {}).map(([id, name]) => [String(name).toLowerCase(), id]));
      const field = (name) => {
        const id = ids[name.toLowerCase()];
        if (!id) throw new Error(key + ' has no field named "' + name + '" in Jira. Check the field names in the configuration.');
        return fields[id];
      };
      return {
        key: issue.key,
        url: base + '/browse/' + issue.key,
        summary: fields.summary ?? issue.key,
        description: typeof fields.description === 'string' ? fields.description : '',
        isFeature: (fields.issuetype?.hierarchyLevel ?? 0) > 0,
        subtasks: (fields.subtasks ?? []).map((subtask) => subtask.key),
        parent: fields.parent?.key ?? null,
        status: fields.status?.name ?? '',
        category: fields.status?.statusCategory?.key ?? '',
        labels: (fields.labels ?? []).map((label) => label.toLowerCase()),
        state,
        /** The session of the ticket's present run; `last` can still be the one of an earlier run. */
        session: roundOf(last) === roundOf(state) ? last : null,
        last,
        /** The latest changes: [{ id, items: [{ field, fromString, toString }] }]. */
        changes: issue.changelog?.histories ?? [],
        field,
        /** The people in a field; "Watchers" is not a field but works like one. */
        people: async (name) =>
          name.toLowerCase() === 'watchers'
            ? (await call('GET', 'issue/' + key + '/watchers')).watchers
            : [field(name)].flat().filter(Boolean),
      };
    },

    /** Every ticket key a search finds. */
    async search(jql) {
      const keys = [];
      let next;
      do {
        const query = new URLSearchParams({ jql, maxResults: '100', fields: 'summary', ...(next && { nextPageToken: next }) });
        const page = await call('GET', 'search/jql?' + query);
        keys.push(...page.issues.map((issue) => issue.key));
        next = page.nextPageToken;
      } while (next);
      return keys;
    },

    read: async (key, property) => known((await call('GET', 'issue/' + key + '/properties/' + property))?.value) ?? null,
    write: (key, property, value) => call('PUT', 'issue/' + key + '/properties/' + property, { v: 1, ...value }),
    label: (key, action) => call('PUT', 'issue/' + key, { update: { labels: [{ [action]: OPEN_LABEL }] } }),
    mayEdit: async (key) => {
      const found = await call('GET', 'mypermissions?permissions=EDIT_ISSUES' + (key ? '&issueKey=' + key : ''));
      return found.permissions.EDIT_ISSUES.havePermission === true;
    },
  };
  return client;
}

/** The text in a field, whatever its kind: text, a choice, a list of choices, components. */
export function fieldText(value) {
  const first = [value].flat()[0];
  return String(first?.value ?? first?.name ?? first ?? '').trim();
}

/** A Jira user as Ticket Relay needs them; `known` is the configuration's `people`. */
export function toPerson(user, known) {
  const own = known[user.displayName] ?? {};
  const email = own.email ?? user.emailAddress ?? null;
  const id = plain(email ? email.split('@')[0] : user.displayName);
  return { name: user.displayName, email, provider: own.provider ?? null, id: id.toUpperCase().replace(/[^A-Z0-9]+/g, '_').replace(/^_|_$/g, '') };
}
