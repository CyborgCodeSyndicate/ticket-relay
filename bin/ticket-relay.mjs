#!/usr/bin/env node
// @ts-check
import fs from 'node:fs';
import { loadConfig } from '../src/config.mjs';
import { doctor } from '../src/doctor.mjs';
import { detectHost, log, mask } from '../src/host.mjs';
import { jiraClient } from '../src/jira.mjs';
import { plan } from '../src/plan.mjs';
import { runSession } from '../src/session.mjs';
import { slackClient } from '../src/slack.mjs';
import { tend } from '../src/tend.mjs';

const USAGE = `Usage: ticket-relay <command>

  run <KEY> [--restart]    look at a ticket and run its session here, until it ends
  plan <KEY> [--restart]   say which sessions must start (used by the workflow)
  session <JSON>           run one session that "plan" named (used by the workflow)
  tend                     wake paused sessions somebody wrote to, restart crashed ones
  doctor [KEY]             check the setup

Settings: ${'.github/ticket-relay.json'} (or TICKET_RELAY_CONFIG).
Environment: JIRA_URL JIRA_EMAIL JIRA_API_TOKEN SLACK_BOT_TOKEN GITHUB_TOKEN AGENT_CREDENTIAL`;

const env = process.env;

async function main() {
  const [command, subject = '', ...rest] = process.argv.slice(2);
  const restart = rest.includes('--restart') || env.RESTART === 'true';
  if (command === '--version') return console.log(JSON.parse(fs.readFileSync(new URL('../package.json', import.meta.url), 'utf8')).version);
  if (command === 'doctor') return void (process.exitCode = (await doctor(env, { key: subject || undefined })) ? 0 : 1);
  // "doctor" instead of a ticket checks a setup where it really runs: first here, then on the session's machine.
  if (command === 'plan' && subject === 'doctor') {
    const good = await doctor(env, { agent: false });
    if (good) detectHost(env, loadConfig(env.TICKET_RELAY_CONFIG)).output('sessions', JSON.stringify([{ key: 'doctor' }]));
    return void (process.exitCode = good ? 0 : 1);
  }
  if (!['run', 'plan', 'session', 'tend'].includes(command)) { console.log(USAGE); return void (process.exitCode = command && command !== 'help' && command !== '--help' ? 2 : 0); }

  const missing = ['JIRA_URL', 'JIRA_EMAIL', 'JIRA_API_TOKEN', 'SLACK_BOT_TOKEN'].filter((name) => !env[name]);
  if (missing.length > 0) throw new Error('Not set: ' + missing.join(', ') + '. See the README, "Setup".');
  for (const name of ['JIRA_API_TOKEN', 'SLACK_BOT_TOKEN', 'GITHUB_TOKEN', 'GIT_TOKEN', 'AGENT_CREDENTIAL']) mask(env[name]);

  const config = loadConfig(env.TICKET_RELAY_CONFIG);
  const context = {
    config, env, log,
    host: detectHost(env, config),
    jira: jiraClient({ url: env.JIRA_URL, email: env.JIRA_EMAIL, token: env.JIRA_API_TOKEN }),
    slack: slackClient(env.SLACK_BOT_TOKEN ?? ''),
  };

  if (command === 'tend') return void (await tend(context));
  if (command === 'session') {
    const request = JSON.parse(subject || env.SESSION || '{}');
    if (request.key === 'doctor') return void (process.exitCode = (await doctor(env)) ? 0 : 1);
    return void (await runSession(context, request));
  }
  const requests = await plan(context, { key: subject || env.TICKET || '', restart });
  if (command === 'plan') return context.host.output('sessions', JSON.stringify(requests));
  for (const request of requests) await runSession(context, request);
}

try {
  await main();
} catch (error) {
  log.error(/** @type {Error} */ (error).message);
  process.exitCode = 1;
}
// Whatever is still waiting for Slack or a timer must not keep the job alive.
setTimeout(() => process.exit(), 500).unref();
