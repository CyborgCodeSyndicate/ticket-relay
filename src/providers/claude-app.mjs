// @ts-check
/**
 * Claude Code on your own machine, as a session that people can open in the Claude app (Remote Control).
 *
 * Remote Control needs the interactive program, so it runs in a terminal of its own, in tmux, for the whole
 * session. The bridge types into it, and Claude Code's hooks say what happens there. The app shows the session
 * under the name it is started with.
 *
 * It uses the login of the machine's user: Remote Control takes neither a token nor an API key. So each person has
 * a user of their own on the machine, and the file `person` in Ticket Relay's folder there says whose it is.
 */

import { spawnSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { sleep } from '../http.mjs';
import { ALLOWED, claude } from './claude.mjs';
import { hookServer } from './hooks.mjs';
import { program, SessionLost, version } from './process.mjs';

const EVENTS = ['SessionStart', 'UserPromptSubmit', 'Stop', 'StopFailure', 'Interrupt', 'PermissionRequest'];
const DAY = 86_400_000;
/** Milliseconds: for the program to start, for a message to be taken, for an interruption, between two looks. */
const WAIT = { start: 60_000, taken: 20_000, stopped: 10_000, look: 1000, ...JSON.parse(process.env.TICKET_RELAY_APP_WAIT ?? '{}') };
const APP = '\n- People can open this session in the Claude app and write to you there too. Such messages have no <slack-message>\n  around them, and count as well.';

/** Texts are compared without spaces and without what the terminal puts around a pasted text. */
const bare = (text) => text.replace(/<\/?pasted_content[^>]*>/g, '').replace(/\s+/g, '');
/** Nothing in a message may press a key. */
const typed = (text) => text.replace(/\r\n?/g, '\n').replace(/[\x00-\x08\x0b-\x1f\x7f\x80-\x9f]/g, '');

/** @type {import('./index.mjs').Provider} */
export const claudeApp = {
  id: 'claude-app',
  argsOf: 'claude',
  login: true,
  app: true,
  skillPrefix: '/',
  credential: claude.credential,

  version(env) {
    if (spawnSync('tmux', ['-V'], { env }).status !== 0) throw new Error('`tmux` is not installed on this machine. Sessions in the Claude app need it, on Linux or macOS.');
    return version('claude', env);
  },

  /** Is this the machine login of this person, and how long does it last? Gives a warning, or null. */
  checkLogin(env, person, home) {
    const user = '`' + os.userInfo().username + '` on ' + os.hostname();
    const file = path.join(home, 'person');
    const owner = fs.existsSync(file) ? fs.readFileSync(file, 'utf8').trim() : '';
    if (owner !== person.id) throw new Error('The user ' + user + ' is ' + (owner ? 'set up for ' + owner : 'not set up') + ', and this ticket needs ' + person.id + '. See docs/OWN-MACHINE.md.');
    const { file: claudeFile, first } = program('claude');
    const found = spawnSync(claudeFile, [...first, 'auth', 'status'], { env, encoding: 'utf8', timeout: 20_000 });
    let state = /** @type {any} */ ({});
    try { state = JSON.parse(found.stdout); } catch { /* says nothing: not signed in */ }
    const ends = state.loginExpiresAt ? new Date(state.loginExpiresAt).getTime() : NaN;
    const again = person.name + ' must sign in as the user ' + user + ' and run `claude auth login`.';
    if (!state.loggedIn || ends < Date.now()) throw new Error('Claude is not signed in on this machine. ' + again);
    if (state.authMethod !== 'claude.ai') throw new Error('Claude is signed in on this machine in a way that the Claude app does not take (' + state.authMethod + '). ' + again);
    const days = Math.floor((ends - Date.now()) / DAY);
    return days < 5 ? 'The Claude login on this machine ends ' + (days < 1 ? 'within a day' : 'in ' + days + (days === 1 ? ' day' : ' days')) + '. Before that, ' + again : null;
  },

  async open(options) {
    const { env, privateDir } = options;
    // One terminal for each session; a bridge that died may have left the last one open.
    const socket = 'ticket-relay-' + createHash('sha256').update(privateDir).digest('hex').slice(0, 12);
    const settings = path.join(privateDir, 'tmux.conf');
    fs.mkdirSync(privateDir, { recursive: true, mode: 0o700 });
    fs.writeFileSync(settings, 'set -g remain-on-exit on\nset -g status off\nset -g default-terminal screen-256color\n');
    const tmux = (args, more = {}) => spawnSync('tmux', ['-L', socket, ...args], { env: { TERM: 'xterm-256color', ...env }, encoding: 'utf8', timeout: 10_000, ...more });
    const ask = async (what) => { asking++; try { return await options.onApproval(what); } finally { asking--; } };
    const hooks = await hookServer(EVENTS, ask, (event, link) => { if (!closed) happened(event, link); });

    let closed = false;
    let alive = false;
    let resume = options.sessionId !== null;
    let link = null;
    let asking = 0;      // open permission requests
    let working = false; // on a message that somebody wrote in the app
    /** What the bridge typed and waits for. @type {null|{text: string, typed: boolean, taken: boolean, stopping: boolean, resolve: (result: any) => void}} */
    let mine = null;
    let started = () => {};

    const settle = (status, text = '') => { const done = mine; mine = null; done?.resolve({ status, text }); };
    const screen = () => (tmux(['capture-pane', '-p', '-t', 'claude']).stdout ?? '').replace(/\n\s*\n+/g, '\n').trim().slice(-1200);
    const dead = () => { const look = tmux(['list-panes', '-t', 'claude', '-F', '#{pane_dead}']); return look.status !== 0 || look.stdout.trim() === '1'; };
    const press = (key) => tmux(['send-keys', '-t', 'claude', key]);

    function happened(event, address) {
      if (address && address !== link && /^session_\w+$/.test(address)) options.onLink?.('https://claude.ai/code/' + (link = address));
      const said = event.last_assistant_message ?? '';
      if (['Stop', 'StopFailure', 'Interrupt'].includes(event.hook_event_name)) working = false;
      switch (event.hook_event_name) {
        case 'SessionStart':
          session.id = event.session_id ?? session.id;
          return started();
        case 'UserPromptSubmit': {
          const prompt = event.prompt ?? '';
          if (mine && !mine.taken && bare(prompt) === bare(mine.text)) mine.taken = true;
          else { working = true; options.onHeard?.(prompt); }
          return;
        }
        // The end of a turn that somebody started in the app is not the answer to a message that still waits.
        case 'Stop': return mine?.taken ? settle('completed', said) : options.onSaid?.(said);
        case 'StopFailure': return mine?.taken ? settle('failed', said || event.error) : options.onSaid?.('⚠️ ' + (said || event.error));
        case 'Interrupt': if (mine?.taken) settle('interrupted');
      }
    }

    async function begin() {
      tmux(['kill-server']);
      const { file, first } = program('claude');
      const ready = new Promise((resolve) => { started = () => { alive = true; resolve(null); }; });
      const opened = tmux(['-f', settings, 'new-session', '-d', '-s', 'claude', '-x', '180', '-y', '50', '-c', options.cwd, '--', file, ...first,
        '--no-chrome', '--remote-control', options.title, '--name', options.title,
        '--permission-mode', options.approvals === 'never' ? 'bypassPermissions' : 'acceptEdits',
        '--settings', hooks.settings,
        '--append-system-prompt', options.rules.trimEnd() + APP,
        '--allowedTools', ALLOWED.join(','),
        '--disallowedTools', 'AskUserQuestion,EnterPlanMode',
        ...options.dirs.flatMap((dir) => ['--add-dir', dir]),
        resume ? '--resume' : '--session-id', session.id,
        ...options.args].map((arg) => arg.replace(/;$/, '\\;')), { env: { TERM: 'xterm-256color', ...env, ...hooks.env } });
      if (opened.status !== 0) throw new Error('tmux did not start: ' + (opened.stderr ?? '').trim());
      for (const until = Date.now() + WAIT.start; !alive; await Promise.race([ready, sleep(WAIT.look)])) {
        const gone = dead();
        if (!gone && Date.now() < until) continue;
        const shown = screen();
        if (gone && resume && /No conversation found/i.test(shown)) throw new SessionLost(session.id);
        throw new Error('Claude Code ' + (gone ? 'ended at once' : 'waits for something at its first screen') + '. Sign in to the machine as the user `' + os.userInfo().username + '`, run `claude` once in ' + options.cwd + ' and answer what it asks. It shows:\n```\n' + shown.replaceAll('```', "'''") + '\n```');
      }
      resume = true;
    }

    const session = {
      id: options.sessionId ?? randomUUID(),
      async turn(text) {
        if (!alive || dead()) { alive = working = false; await begin(); }
        const own = { text: typed(text), typed: false, taken: false, stopping: false, resolve: (/** @type {any} */ _) => {} };
        const result = new Promise((resolve) => { own.resolve = resolve; });
        mine = own;
        // A key pressed now could answer a question on the screen, so what goes on in the app ends first.
        while (mine === own && (working || asking > 0) && !dead()) await sleep(WAIT.look);
        if (mine !== own) return result;
        own.typed = true;
        // Pasted, not typed: a line end inside the text must not send it.
        const loaded = tmux(['load-buffer', '-b', 'message', '-'], { input: own.text });
        if (loaded.status !== 0 || tmux(['paste-buffer', '-d', '-p', '-r', '-b', 'message', '-t', 'claude']).status !== 0) { settle('failed', 'The message could not be handed to Claude Code.'); return result; }
        await sleep(300);
        press('Enter');
        watch(own).catch((error) => { if (mine === own) settle('failed', error.message); });
        return result;
      },
      interrupt() {
        // A second Escape would open the list of earlier messages.
        if (!mine || mine.stopping) return;
        const own = mine;
        own.stopping = true;
        if (!own.typed) return settle('interrupted');
        press('Escape');
        setTimeout(() => { if (mine === own) settle('interrupted'); }, WAIT.stopped).unref();
      },
      async close() {
        closed = true;
        settle('interrupted');
        // It says goodbye to the app itself when it is asked to leave.
        const [pid] = (tmux(['list-panes', '-t', 'claude', '-F', '#{pane_pid}']).stdout ?? '').trim().split('\n');
        if (alive && Number(pid) > 1 && !dead()) {
          try { process.kill(Number(pid), 'SIGTERM'); } catch { /* already gone */ }
          for (let i = 0; i < 25 && !dead(); i++) await sleep(200);
        }
        tmux(['kill-server']);
        hooks.close();
      },
    };

    /** While a message is under way: did Claude take it, and does it still run? */
    async function watch(own) {
      const since = Date.now();
      let pressed = false;
      while (mine === own) {
        await sleep(WAIT.look);
        if (mine !== own) return;
        if (dead()) { alive = false; return settle('failed', 'Claude Code ended. It showed:\n```\n' + screen().replaceAll('```', "'''") + '\n```'); }
        if (own.taken) continue;
        const waited = Date.now() - since;
        if (working || asking > 0) continue;
        if (!pressed && waited > WAIT.taken / 4) { pressed = true; press('Enter'); }
        if (waited > WAIT.taken) return settle('failed', 'Claude Code did not take the message. It shows:\n```\n' + screen().replaceAll('```', "'''") + '\n```');
      }
    }

    try { await begin(); } catch (error) { await session.close(); throw error; }
    return session;
  },
};
