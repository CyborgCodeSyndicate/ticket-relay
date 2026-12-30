// @ts-check
/**
 * The session's clones: on the work branch, and pushed after every turn.
 *
 * The agent can change everything in its clone, git's settings included. So
 * whatever needs the GitHub token happens in a second, bare repository that is
 * not the agent's: GitHub ⇄ mirror (with the token) ⇄ clone (without).
 */

import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';

const PASSED = ['PATH', 'Path', 'HOME', 'USERPROFILE', 'SYSTEMROOT', 'SystemRoot', 'TEMP', 'TMP', 'TMPDIR', 'LANG',
  'HTTPS_PROXY', 'HTTP_PROXY', 'NO_PROXY', 'https_proxy', 'http_proxy', 'no_proxy', 'SSL_CERT_FILE'];

/** Git with an argument list, never a shell; the token travels in the environment, never in a file or a URL. */
export function gitRunner({ server, token, env = process.env }) {
  const base = Object.fromEntries(PASSED.filter((name) => env[name] !== undefined).map((name) => [name, env[name]]));
  const secret = !token ? {} : {
    GIT_CONFIG_COUNT: '1',
    GIT_CONFIG_KEY_0: 'http.' + server + '/.extraheader',
    GIT_CONFIG_VALUE_0: 'AUTHORIZATION: basic ' + Buffer.from('x-access-token:' + token).toString('base64'),
  };
  /** @param {string[]} args @param {string} cwd @param {{online?: boolean}} [options] @returns {Promise<string>} */
  const git = (args, cwd, { online = false } = {}) => new Promise((resolve, reject) => {
    const safe = ['-c', 'core.hooksPath=/dev/null', '-c', 'core.fsmonitor=false', '-c', 'credential.helper=', '-c', 'commit.gpgSign=false'];
    execFile('git', [...safe, ...args], {
      cwd, env: { ...base, GIT_TERMINAL_PROMPT: '0', GIT_EDITOR: 'true', ...(online ? secret : {}) },
      maxBuffer: 64 * 1024 * 1024, timeout: 900_000, windowsHide: true,
    }, (error, stdout, stderr) => {
      if (error) reject(new Error('git ' + args[0] + (error.killed ? ' took too long.' : ' failed: ' + (stderr.trim().split('\n').slice(-3).join(' ') || error.message))));
      else resolve(stdout.trim());
    });
  });
  return git;
}

/** @typedef {{name: string, dir: string, mirror: string, url: string}} Clone */

const has = (git, ref, dir) => git(['rev-parse', '--verify', '--quiet', ref], dir).then(() => true, () => false);

/** GitHub → mirror → clone. */
async function fetchAll(git, { dir, mirror, url }) {
  await git(['fetch', '--quiet', '--prune', '--no-tags', url, '+refs/heads/*:refs/heads/*'], mirror, { online: true });
  if (fs.existsSync(path.join(dir, '.git'))) await git(['fetch', '--quiet', '--prune', '--no-tags', mirror, '+refs/heads/*:refs/remotes/origin/*'], dir);
}

const rebasing = (dir) => ['rebase-merge', 'rebase-apply'].some((name) => fs.existsSync(path.join(dir, '.git', name)));

/**
 * Clone what is missing and get onto the branch, without losing anything local.
 * @returns {Promise<{cwd: string, clones: Clone[]}>}
 */
export async function prepare({ git, server, dir, repositories, branch, base, person }) {
  const work = path.join(dir, 'work');
  fs.mkdirSync(work, { recursive: true, mode: 0o700 });
  const clones = repositories.map((name) => {
    const folder = name.split('/')[1];
    return { name, dir: path.join(work, folder), mirror: path.join(dir, 'mirrors', folder + '.git'), url: server + '/' + name + '.git' };
  });
  await Promise.all(clones.map(async (clone) => {
    const { name, dir: own, mirror, url } = clone;
    if (!fs.existsSync(path.join(mirror, 'HEAD'))) {
      fs.mkdirSync(mirror, { recursive: true });
      await git(['init', '--quiet', '--bare'], mirror);
    }
    const [, main] = /^ref: refs\/heads\/(\S+)\s+HEAD$/m.exec(await git(['ls-remote', '--symref', url, 'HEAD'], mirror, { online: true })) ?? [];
    if (main) await git(['symbolic-ref', 'HEAD', 'refs/heads/' + main], mirror);
    await fetchAll(git, clone);
    if (!fs.existsSync(path.join(own, '.git'))) {
      await git(['clone', '--quiet', mirror, own], work);
      await git(['remote', 'set-url', 'origin', url], own);
    }
    // In the middle of a rebase the agent goes on where it was.
    const current = await git(['symbolic-ref', '--quiet', '--short', 'HEAD'], own).catch(() => '');
    if (current !== branch && !rebasing(own)) {
      if (await has(git, 'refs/heads/' + branch, own)) await git(['checkout', '--quiet', branch, '--'], own);
      else if (await has(git, 'refs/remotes/origin/' + branch, own)) await git(['checkout', '--quiet', '-b', branch, '--track', 'origin/' + branch], own);
      else {
        const from = base || main;
        if (!from || !(await has(git, 'refs/remotes/origin/' + from, own))) throw new Error(name + ' has no branch ' + (from || 'to start from') + '.');
        await git(['checkout', '--quiet', '--no-track', '-b', branch, 'refs/remotes/origin/' + from], own);
      }
    }
    if (!(await git(['config', 'user.email'], own).catch(() => ''))) {
      await git(['config', 'user.name', person.name || 'Ticket Relay'], own);
      await git(['config', 'user.email', person.email || 'ticket-relay@localhost'], own);
    }
  }));
  return { cwd: clones.length === 1 ? clones[0].dir : work, clones };
}

/** Clone → mirror → GitHub; never by force. */
async function push(git, { dir, mirror, url }, target) {
  await git(['fetch', '--quiet', '--no-tags', dir, '+HEAD:refs/relay/out'], mirror);
  await git(['push', '--quiet', url, 'refs/relay/out:refs/heads/' + target], mirror, { online: true });
}

/** Leave a message on a reference that is no branch, after the ones that are there. An agent on another machine reads it. */
export async function leave({ git }, /** @type {Clone} */ { mirror, url }, reference, message) {
  const [before] = (await git(['ls-remote', url, reference], mirror, { online: true })).split('\t');
  if (before) await git(['fetch', '--quiet', '--no-tags', url, reference], mirror, { online: true });
  const commit = await git(['-c', 'user.name=Ticket Relay', '-c', 'user.email=ticket-relay@localhost', 'commit-tree', 'HEAD^{tree}', ...(before ? ['-p', before] : []), '-m', message], mirror);
  await git(['push', '--quiet', url, commit + ':' + reference], mirror, { online: true });
}

/** The messages an agent on another machine left on branches named `<prefix>-<seconds>`, oldest first. */
export async function collect({ git }, /** @type {Clone} */ { mirror, url }, prefix) {
  const found = [];
  for (const line of (await git(['ls-remote', url, 'refs/heads/' + prefix + '-*'], mirror, { online: true })).split('\n').filter(Boolean)) {
    const [commit, name] = line.split('\t');
    const at = name.slice(('refs/heads/' + prefix + '-').length);
    if (!/^\d+$/.test(at)) continue;
    await git(['fetch', '--quiet', '--no-tags', url, name], mirror, { online: true });
    found.push({ name, at, message: await git(['log', '-1', '--format=%B', commit], mirror) });
  }
  return found.sort((a, b) => (a.at < b.at ? -1 : 1));
}

/** Take such a message away. */
export const discard = ({ git }, /** @type {Clone} */ { mirror, url }, name) => git(['push', '--quiet', url, ':' + name], mirror, { online: true });

/** A file as it is on the repository's default branch, or null. What the agent changed on its branch does not count. */
export const published = ({ git }, /** @type {Clone} */ { mirror }, file) => git(['show', 'HEAD:' + file], mirror).catch(() => null);

const unpushed = async (git, dir) => (await git(['rev-list', '--count', 'HEAD', '--not', '--remotes=origin'], dir)) !== '0';

/**
 * Bring in what others pushed, then push. Says what stands in the way.
 * @returns {Promise<'pushed'|'nothing'|'conflict'|'dirty'>}
 */
export async function sync({ git, branch }, /** @type {Clone} */ clone) {
  const { name, dir } = clone;
  if (rebasing(dir)) return 'conflict';
  if ((await git(['rev-parse', '--abbrev-ref', 'HEAD'], dir)) !== branch) throw new Error(name + ' is not on ' + branch + ' any more.');
  await fetchAll(git, clone);
  const remote = 'refs/remotes/origin/' + branch;
  if ((await has(git, remote, dir)) && (await git(['rev-list', '--count', 'HEAD..' + remote], dir)) !== '0') {
    if (await git(['status', '--porcelain', '--untracked-files=no'], dir)) return 'dirty';
    try {
      await git(['rebase', '--quiet', remote], dir);
    } catch {
      await git(['rebase', '--abort'], dir).catch(() => {});
      return 'conflict';
    }
  }
  if (!(await unpushed(git, dir))) return 'nothing';
  await push(git, clone, branch);
  await fetchAll(git, clone);
  return 'pushed';
}

/** Save what GitHub does not have, committed or not, on another branch. Gives its name, or null when nothing is missing. */
export async function rescue({ git }, /** @type {Clone} */ clone, target) {
  const { dir } = clone;
  if (await git(['status', '--porcelain'], dir)) {
    if (rebasing(dir)) await git(['rebase', '--quit'], dir).catch(() => {});
    await git(['add', '--all'], dir);
    await git(['commit', '--quiet', '--message', 'WIP, saved by Ticket Relay when its machine went away'], dir);
  }
  if (!(await unpushed(git, dir))) return null;
  await push(git, clone, target);
  return target;
}

/** Remove everything of the session when nothing in it would be lost. */
export async function remove({ git }, dir, /** @type {Clone[]} */ clones) {
  for (const clone of clones) {
    if (await git(['status', '--porcelain'], clone.dir)) return false;
    if ((await git(['rev-list', '--count', '--branches', '--not', '--remotes=origin'], clone.dir)) !== '0') return false;
    if (await git(['stash', 'list'], clone.dir)) return false;
  }
  fs.rmSync(dir, { recursive: true, force: true, maxRetries: 3 });
  return true;
}
