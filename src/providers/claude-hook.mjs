// @ts-check
/**
 * Claude Code's PermissionRequest hook: asks the bridge, prints its decision.
 * Uses node:http, because `fetch` gives up after five minutes without an answer.
 * Without an answer it prints nothing, and the request is refused as usual.
 */

import http from 'node:http';

let body = '';
for await (const part of process.stdin) body += part;

const request = http.request(process.env.TICKET_RELAY_HOOK ?? '', {
  method: 'POST',
  headers: { authorization: 'Bearer ' + process.env.TICKET_RELAY_HOOK_TOKEN },
}, async (response) => {
  let text = '';
  for await (const part of response) text += part;
  if (response.statusCode !== 200) return;
  console.log(JSON.stringify({ hookSpecificOutput: { hookEventName: 'PermissionRequest', decision: JSON.parse(text) } }));
});
request.on('error', () => {});
request.end(body);
