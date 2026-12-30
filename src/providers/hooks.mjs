// @ts-check
/** Claude Code's hooks report to this process over localhost; a permission request waits there, for days if it must. */

import { randomBytes } from 'node:crypto';
import http from 'node:http';
import { fileURLToPath } from 'node:url';

const HOOK = fileURLToPath(new URL('./claude-hook.mjs', import.meta.url));
const WEEK = 604_800;
const quote = (text) => '"' + text + '"';

/**
 * @param {string[]} events
 * @param {(what: {tool: string, detail: string}) => Promise<{allow: boolean, reason: string}>} onApproval
 * @param {(event: any, link: string|null) => void} [onEvent]  every event but a permission request
 */
export async function hookServer(events, onApproval, onEvent = () => {}) {
  const token = randomBytes(24).toString('hex');
  const server = http.createServer(async (incoming, response) => {
    if (incoming.headers.authorization !== 'Bearer ' + token) return response.writeHead(403).end();
    let body = '';
    for await (const part of incoming) body += part;
    try {
      const event = JSON.parse(body);
      if (event.hook_event_name !== 'PermissionRequest') {
        onEvent(event, String(incoming.headers['x-session'] || '') || null);
        return response.end();
      }
      const { tool_name: tool, tool_input: input } = event;
      const { allow, reason } = await onApproval({ tool, detail: input?.command ?? JSON.stringify(input, null, 2) });
      response.end(JSON.stringify(allow ? { behavior: 'allow' } : { behavior: 'deny', message: reason }));
    } catch (error) {
      response.writeHead(500).end(/** @type {Error} */ (error).message);
    }
  });
  await new Promise((resolve, reject) => { server.once('error', reject); server.listen(0, '127.0.0.1', () => resolve(null)); });
  const { port } = /** @type {import('node:net').AddressInfo} */ (server.address());
  const hook = { type: 'command', command: quote(process.execPath) + ' ' + quote(HOOK), timeout: WEEK };
  return {
    env: { TICKET_RELAY_HOOK: 'http://127.0.0.1:' + port + '/', TICKET_RELAY_HOOK_TOKEN: token },
    settings: JSON.stringify({ hooks: Object.fromEntries(events.map((event) => [event, [{ matcher: '', hooks: [hook] }]])) }),
    close() { server.closeAllConnections(); server.close(); },
  };
}
