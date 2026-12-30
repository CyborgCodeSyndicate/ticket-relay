// @ts-check
/**
 * What an agent must offer. To add one: a file like claude.mjs, a line in
 * `providers`, and its name in the configuration's choices (config.mjs).
 *
 * @typedef {Object} Credential
 * @property {'subscription'|'apiKey'|'accessToken'|'machine'} kind
 * @property {Record<string, string>} env   variables for the agent's process
 * @property {string} [apiKey]              a key the provider hands over in its own way
 *
 * @typedef {Object} OpenOptions
 * @property {string} cwd
 * @property {string[]} dirs                 the repositories below cwd, when there are several
 * @property {string|null} sessionId        null starts a new session
 * @property {string} title
 * @property {string} rules                 added to the agent's own instructions
 * @property {'ask'|'never'} approvals
 * @property {string[]} args                extra arguments from the configuration
 * @property {NodeJS.ProcessEnv} env        the agent's whole environment
 * @property {Credential} credential
 * @property {string} privateDir            a folder for this session's own provider files
 * @property {(request: {tool: string, detail: string}) => Promise<{allow: boolean, reason: string}>} onApproval
 * @property {(text: string) => Promise<string>} onQuestion
 * @property {string} [task]                 what starts a session on the vendor's machines
 * @property {{plugin: boolean, title: string, key: string, branch: string, base: string, repositories: string[], home: string, silence: number}} place
 * @property {(url: string) => void} [onLink]    people can open the session here
 * @property {(text: string) => void} [onHeard]  somebody wrote to the agent, not through the bridge
 * @property {(text: string) => void} [onSaid]   the agent's answer to that
 * @property {(reference: string, message: string) => Promise<void>} news   leaves a message for an agent that runs elsewhere
 *
 * @typedef {{status: 'completed'|'failed'|'interrupted', text: string}} TurnResult
 *
 * @typedef {Object} AgentSession
 * @property {string} id                                   known before the first turn
 * @property {string} [url]                                it runs elsewhere, and people can open it here; its answers come later, not as the turn's result
 * @property {string} [answers]                            the branches it answers on start with this
 * @property {(message: string) => {last: boolean, text: string}|null} [read]  what such an answer says; null when it is not from this session
 * @property {(text: string) => Promise<TurnResult>} turn  throws SessionLost when the session no longer exists
 * @property {() => void} interrupt
 * @property {() => Promise<void>} close
 *
 * @typedef {Object} Provider
 * @property {string} id
 * @property {boolean} [elsewhere]          its sessions run on the vendor's machines, not beside the bridge
 * @property {boolean} [app]                it runs beside the bridge, and people can write to it in the vendor's app too
 * @property {boolean} [login]              it always uses the login of the machine's user, who is one person
 * @property {string} [argsOf]              takes the extra arguments of this agent
 * @property {(env: NodeJS.ProcessEnv, person: {name: string, id: string}, home: string) => string|null} [checkLogin]  throws, or gives a warning
 * @property {string} skillPrefix           "/deploy" or "$deploy"
 * @property {(secret: string) => Credential} credential   throws with a message for people
 * @property {(env: NodeJS.ProcessEnv) => string} version  throws when the CLI is missing
 * @property {(options: OpenOptions) => Promise<AgentSession>} open
 */

import { claude } from './claude.mjs';
import { claudeApp } from './claude-app.mjs';
import { claudeCloud } from './claude-cloud.mjs';
import { codex } from './codex.mjs';

/** @type {Record<string, Provider>} */
export const providers = { claude, codex, 'claude-cloud': claudeCloud, 'claude-app': claudeApp };

const PASSED = new Set([
  'PATH', 'HOME', 'USER', 'LOGNAME', 'SHELL', 'LANG', 'LANGUAGE', 'TZ', 'TERM', 'TMPDIR', 'TEMP', 'TMP',
  'HTTP_PROXY', 'HTTPS_PROXY', 'NO_PROXY', 'SSL_CERT_FILE', 'SSL_CERT_DIR', 'NODE_EXTRA_CA_CERTS',
  'SYSTEMROOT', 'SYSTEMDRIVE', 'WINDIR', 'COMSPEC', 'PATHEXT', 'USERPROFILE', 'USERNAME', 'APPDATA', 'LOCALAPPDATA',
  'PROGRAMFILES', 'PROGRAMFILES(X86)', 'PROGRAMDATA', 'JAVA_HOME', 'DOTNET_ROOT', 'GOPATH', 'DOCKER_HOST',
  'CLAUDE_CONFIG_DIR', 'CODEX_HOME',
  // Lets the runner clean up an agent whose bridge was killed.
  'RUNNER_TRACKING_ID',
]);

/** The agent's environment: known harmless names, the configured ones, its credential. Never Slack, Jira or GitHub tokens. */
export function agentEnv(base, credential, allowed = []) {
  const env = {};
  for (const [name, value] of Object.entries(base)) {
    const upper = name.toUpperCase();
    if (PASSED.has(upper) || upper.startsWith('LC_') || allowed.includes(name)) env[name] = value;
  }
  return { ...env, ...credential.env };
}

/** @returns {Credential} */
export function resolveCredential(provider, mode, secret, secretName) {
  if (mode === 'machine' || provider.login) return { kind: 'machine', env: {} };
  const value = (secret ?? '').trim();
  if (!value) throw new Error('There is no GitHub secret `' + secretName + '`. Add it, or change who runs this ticket.');
  if (value.startsWith('{')) {
    throw new Error('`' + secretName + '` holds a login file. Such a file changes when it is refreshed, so it cannot live in a secret. Use a token or an API key, or `"accounts": { "mode": "machine" }`.');
  }
  return provider.credential(value);
}

/** A sentence to show at every start, or null. */
export const accountWarning = (mode, credential) =>
  mode === 'shared' && credential.kind === 'subscription'
    ? 'This session uses one person\'s subscription login for everybody, which the vendor\'s terms do not allow. Put an API key in the shared secret instead.'
    : null;
