// @ts-check
/** Permission requests in Slack. Each has its own code, so an old "yes" can never approve a new request. */

import { randomBytes } from 'node:crypto';
import { sleep } from './http.mjs';

const DETAIL = 2500;

/** Is this one of the allowed commands, with nothing but plain arguments behind it? */
export function isAllowed(command, allowed) {
  // Codex shows the shell around the command too.
  const [, inner] = /^\S*\b(?:ba|z)?sh -l?c (?:'([^']*)'|"([^"$`\\]*)"|(\S+))$/.exec(command.trim())?.filter((part) => part !== undefined) ?? [null, command.trim()];
  if (/[;&|<>$`\\\n\r(){}]/.test(inner)) return false;
  return allowed.some((entry) => inner === entry || inner.startsWith(entry + ' '));
}

/** @param {(text: string) => Promise<unknown>} post  gives null when Slack did not take it @param {string} prefix @param {string[]} [allowed] */
export function createApprovals(post, prefix, allowed = []) {
  const open = new Map();
  let everything = false;
  let closed = '';

  return {
    get waiting() { return open.size > 0; },

    async ask({ tool, detail }) {
      if (closed) return { allow: false, reason: closed };
      if (everything || isAllowed(detail, allowed)) return { allow: true, reason: '' };
      let code;
      do code = randomBytes(2).toString('hex').slice(0, 3); while (open.has(code));
      // Inside a code block a fence must not end it early.
      const shown = detail.slice(0, DETAIL).replace(/```/g, "'''");
      const text = [
        '**Permission needed: ' + tool + '**',
        '```\n' + shown + '\n```',
        ...(detail.length > DETAIL ? ['⚠️ ' + (detail.length - DETAIL) + ' more characters are not shown here.'] : []),
        'Reply `' + prefix + ' yes ' + code + '` or `' + prefix + ' no ' + code + ' <why>`. `' + prefix + ' yes ' + code + ' all` also allows everything else until this session pauses or ends.',
      ].join('\n');
      // Nobody can answer what nobody saw.
      while ((await post(text)) === null) {
        if (closed) break;
        await sleep(2000);
      }
      if (closed) return { allow: false, reason: closed };
      return new Promise((resolve) => open.set(code, resolve));
    },

    /** The reply to a message that answers a request, or null when it is an ordinary command. */
    answer(text, name) {
      const match = /^(yes|no)(?:\s+([0-9a-f]{3})(?:\s+(.*))?)?$/is.exec(text.trim());
      if (!match) return null;
      const [, word, code, rest = ''] = match;
      if (!code) return open.size > 0 ? 'Add the code of the request, such as `' + prefix + ' ' + word.toLowerCase() + ' ' + [...open.keys()][0] + '`.' : null;
      const resolve = open.get(code.toLowerCase());
      if (!resolve) return 'No request with the code ' + code + ' is open.';
      const allow = word.toLowerCase() === 'yes';
      if (allow && rest && rest.trim().toLowerCase() !== 'all') return 'Not understood. Use `yes ' + code + '`, `yes ' + code + ' all`, or `no ' + code + ' <why>`.';
      open.delete(code.toLowerCase());
      resolve({ allow, reason: allow ? '' : rest.trim() || name + ' refused it.' });
      if (allow && rest) {
        everything = true;
        for (const other of open.values()) other({ allow: true, reason: '' });
        open.clear();
        return 'Allowed by ' + name + ', and everything else until this session pauses or ends.';
      }
      return (allow ? 'Allowed by ' : 'Refused by ') + name + '.';
    },

    /** Refuse what is open; with `forGood`, everything that follows too. */
    refuse(reason, forGood = false) {
      if (forGood) closed = reason;
      for (const resolve of open.values()) resolve({ allow: false, reason });
      open.clear();
    },
  };
}
