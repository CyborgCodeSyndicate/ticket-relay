// @ts-check
/** `doctor`: checks the setup and says how to fix what is wrong. Changes nothing. */

import { execFileSync } from 'node:child_process';
import { loadConfig } from './config.mjs';
import { detectHost } from './host.mjs';
import { isKey, jiraClient } from './jira.mjs';
import { agentEnv, providers } from './providers/index.mjs';
import { slackClient } from './slack.mjs';

const SCOPES = {
  always: ['chat:write', 'reactions:write', 'users:read', 'users:read.email'],
  private: ['groups:write', 'groups:read', 'groups:history'],
  public: ['channels:manage', 'channels:read', 'channels:history'],
};
/** The versions this release was tried with. */
export const TESTED = { claude: '2.1.355', codex: '0.163.0' };

/** @param {NodeJS.ProcessEnv} env @param {{key?: string, agent?: boolean}} [options] @returns {Promise<boolean>} */
export async function doctor(env, { key, agent = true } = {}) {
  let good = true;
  const say = (mark, text) => { if (mark === 'FAIL') good = false; console.log(mark.padEnd(5) + text); };
  /** @param {string} what @param {() => any} job */
  const check = async (what, job) => {
    try {
      const found = await job();
      if (found !== null) say('ok', what + (found ? ': ' + found : ''));
    } catch (error) { say('FAIL', what + ': ' + /** @type {Error} */ (error).message.replace(/\n/g, '\n     ')); }
  };
  const needs = (...names) => {
    const missing = names.filter((name) => !env[name]);
    if (missing.length > 0) throw new Error(missing.join(' and ') + ' not set.');
  };

  let config = /** @type {any} */ (null);
  await check('Configuration', () => { config = loadConfig(env.TICKET_RELAY_CONFIG); return ''; });
  config ??= loadConfig('');
  const host = detectHost(env, config);

  await check('Node', () => { if (Number(process.versions.node.split('.')[0]) < 22) throw new Error(process.version + '; version 22 or newer is needed.'); return process.version; });
  await check('git', () => execFileSync('git', ['--version'], { encoding: 'utf8' }).trim());

  await check('Jira', async () => {
    needs('JIRA_URL', 'JIRA_EMAIL', 'JIRA_API_TOKEN');
    const jira = jiraClient({ url: env.JIRA_URL, email: env.JIRA_EMAIL, token: env.JIRA_API_TOKEN });
    const me = await jira.myself();
    if (!(await jira.mayEdit(key))) throw new Error(me.displayName + ' may not edit issues, so nothing can be remembered on a ticket.');
    if (key) {
      if (!isKey(key)) throw new Error(key + ' is not a ticket key.');
      const issue = await jira.ticket(key);
      for (const name of [config.jira.accountField, ...config.jira.members, config.jira.repositoryField]) if (name && name.toLowerCase() !== 'watchers') issue.field(name);
      return me.displayName + '; ' + key + ' has every configured field';
    }
    return me.displayName + ' (name a ticket to check the configured fields too)';
  });

  await check('Slack', async () => {
    needs('SLACK_BOT_TOKEN');
    const me = await slackClient(env.SLACK_BOT_TOKEN ?? '').me();
    const has = (me.scopes ?? '').split(/,\s*/);
    const missing = [...SCOPES.always, ...(config.slack.private ? SCOPES.private : SCOPES.public)].filter((scope) => !has.includes(scope));
    if (me.scopes && missing.length > 0) throw new Error('the app lacks ' + missing.join(', ') + '. Add them and install the app again.');
    return me.user + ' in ' + me.team;
  });

  if (host.actions) {
    await check('GitHub', async () => {
      if (host.isPublic() && !config.allowPublicRepository) throw new Error('this repository is public. Use a private one, or set "allowPublicRepository": true.');
      return host.repository;
    });
  }

  if (agent) {
    await check('Machine', () => host.name + (host.ephemeral
      ? '. Sessions pause after ' + host.idleMinutes + ' idle minutes, and continue from a handover note'
      : '. Sessions keep their memory in ' + host.home));
    const { provider } = config.agent;
    const used = new Set([provider, ...Object.values(config.people).map((person) => person.provider).filter(Boolean)]);
    for (const name of used) {
      await check('Agent', () => {
        const found = providers[name].version(agentEnv(env, { kind: 'machine', env: {} }));
        const tested = TESTED[providers[name].argsOf ?? name];
        return name + ', ' + found + (!tested || found.includes(tested) ? '' : ' (tested with ' + tested + ')');
      });
    }
  }
  if (config.accounts.mode !== 'machine') say('note', 'Not checked: the secrets with the accounts. A missing one is named in the ticket\'s channel.');
  if (config.agent.approvals === 'never') say('warn', 'agent.approvals is "never": the agent may do anything on its machine without a question.');
  if (config.accounts.mode === 'shared') say('warn', 'accounts.mode is "shared": use an API key. The vendors do not allow one person\'s subscription for everybody.');
  if (config.accounts.mode === 'machine') say('warn', 'accounts.mode is "machine": every ticket uses the login on the runner. The vendors do not allow one person\'s subscription for everybody.');
  if (config.allowPublicRepository) say('warn', 'allowPublicRepository is on: anybody can read the logs and the branches.');
  return good;
}
