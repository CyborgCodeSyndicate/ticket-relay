// @ts-check
/** Where this process runs: how long it may live, and how it starts the next one. */

import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { request } from './http.mjs';

/**
 * Seconds. `dead`: a session silent for this long has crashed.
 * @typedef {{beat: number, dead: number, settle: number, grace: number, closing: number}} Timing
 */
const TIMING = { beat: 60, dead: 300, settle: 5, grace: 1800, closing: 600 };

/** @param {NodeJS.ProcessEnv} env @param {ReturnType<typeof import('./config.mjs').loadConfig>} config */
export function detectHost(env, config) {
  const actions = env.GITHUB_ACTIONS === 'true';
  const hosted = actions && env.RUNNER_ENVIRONMENT !== 'self-hosted';
  const home = env.TICKET_RELAY_HOME ?? path.join(os.homedir(), '.ticket-relay');
  const api = env.GITHUB_API_URL ?? 'https://api.github.com';
  // owner/repo/.github/workflows/ticket-relay.yml@refs/heads/main
  const [, workflow, ref] = /\/\.github\/workflows\/([^@]+)@refs\/(?:heads|tags)\/(.+)$/.exec(env.GITHUB_WORKFLOW_REF ?? '') ?? [];
  const actionsApi = (method, route, body) =>
    request(api + '/repos/' + env.GITHUB_REPOSITORY + '/actions/workflows/' + (env.TICKET_RELAY_WORKFLOW || workflow) + route, {
      method,
      headers: { authorization: 'Bearer ' + env.GITHUB_TOKEN, accept: 'application/vnd.github+json', 'content-type': 'application/json' },
      body: body && JSON.stringify(body),
    });

  return {
    name: hosted ? 'GitHub-hosted runner' : actions ? 'self-hosted runner' : 'plain machine',
    actions,
    /** The disk is thrown away afterwards. */
    ephemeral: hosted,
    home,
    /** @type {Timing} */
    timing: { ...TIMING, ...JSON.parse(env.TICKET_RELAY_TIMING ?? '{}') },
    // A job's GITHUB_TOKEN ends after 24 hours, and a GitHub-hosted job after 6.
    maxHours: config.session.maxHours ?? (hosted ? 5 : actions ? 20 : Infinity),
    idleMinutes: config.session.idleMinutes ?? (hosted ? 30 : 480),
    repository: env.GITHUB_REPOSITORY ?? '',
    server: env.GITHUB_SERVER_URL ?? 'https://github.com',
    runUrl: env.GITHUB_RUN_ID ? env.GITHUB_SERVER_URL + '/' + env.GITHUB_REPOSITORY + '/actions/runs/' + env.GITHUB_RUN_ID : null,

    /** Anybody can read this repository, its logs and its branches. */
    isPublic() {
      if (!env.GITHUB_EVENT_PATH || !fs.existsSync(env.GITHUB_EVENT_PATH)) return false;
      const { repository } = JSON.parse(fs.readFileSync(env.GITHUB_EVENT_PATH, 'utf8'));
      return repository?.private === false && repository?.visibility !== 'internal';
    },

    /** A name for this disk: an agent session can only be resumed where it was saved. */
    machine() {
      const file = path.join(home, 'machine-id');
      if (!fs.existsSync(file)) {
        fs.mkdirSync(home, { recursive: true, mode: 0o700 });
        try { fs.writeFileSync(file, randomUUID(), { flag: 'wx' }); } catch { /* another session was first */ }
      }
      return fs.readFileSync(file, 'utf8');
    },

    /** Run the workflow for a ticket. GitHub lets a job's own token do this for workflow_dispatch. */
    async dispatch(key) {
      const response = await actionsApi('POST', '/dispatches', { ref: env.TICKET_RELAY_REF || ref || env.GITHUB_REF_NAME, inputs: { ticket: key } });
      if (!response.ok) throw new Error('GitHub did not start the workflow (HTTP ' + response.status + '). The job needs "permissions: actions: write".');
    },

    /** Titles of the workflow's runs that wait or run; the template puts the ticket in the title. */
    async activeRuns() {
      const titles = [];
      for (const status of ['queued', 'in_progress', 'waiting', 'pending', 'requested']) {
        const response = await actionsApi('GET', '/runs?per_page=100&status=' + status);
        if (!response.ok) throw new Error('GitHub did not list the runs (HTTP ' + response.status + ').');
        titles.push(...(await response.json()).workflow_runs.map((run) => run.display_title ?? ''));
      }
      return titles;
    },

    output(name, value) {
      if (env.GITHUB_OUTPUT) fs.appendFileSync(env.GITHUB_OUTPUT, name + '=' + value + '\n');
      else console.log(name + '=' + value);
    },
  };
}

/** Keep a value out of the Actions log. */
export function mask(value) {
  if (process.env.GITHUB_ACTIONS === 'true' && value) for (const line of String(value).split('\n')) if (line.trim()) console.log('::add-mask::' + line.trim());
}

const annotate = (level) => (text) => console.log((process.env.GITHUB_ACTIONS === 'true' ? '::' + level + '::' : level + ': ') + String(text).replace(/\n/g, process.env.GITHUB_ACTIONS === 'true' ? '%0A' : '\n'));
export const log = { info: (text) => console.log(new Date().toISOString().slice(11, 19) + ' ' + text), notice: annotate('notice'), warn: annotate('warning'), error: annotate('error') };
