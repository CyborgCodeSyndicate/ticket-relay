// @ts-check
/**
 * Claude Code's hook: tells the bridge what happens. For a permission request it prints the bridge's decision.
 * Uses node:http, because `fetch` gives up after five minutes without an answer.
 * Without an answer it prints nothing, and the request is refused as usual.
 */

import http from 'node:http';

let body = '';
for await (const part of process.stdin) body += part;

const request = http.request(process.env.TICKET_RELAY_HOOK ?? '', {
  method: 'POST',
  headers: { authorization: 'Bearer ' + process.env.TICKET_RELAY_HOOK_TOKEN, 'x-session': process.env.CLAUDE_CODE_BRIDGE_SESSION_ID ?? '' },
}, async (response) => {
  let text = '';
  for await (const part of response) text += part;
  if (response.statusCode !== 200 || !text) return;
  console.log(JSON.stringify({ hookSpecificOutput: { hookEventName: 'PermissionRequest', decision: JSON.parse(text) } }));
});
request.on('error', () => {});
request.end(body);
