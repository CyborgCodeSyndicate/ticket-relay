// @ts-check
/**
 * The session's record on its ticket, and the lease that keeps one bridge per channel.
 *
 * Jira properties have no compare-and-swap. So a starter writes its own id, waits,
 * and reads back: of two starters the last writer stays and the other leaves.
 */

import { randomUUID } from 'node:crypto';
import { SESSION } from './jira.mjs';
import { sleep } from './http.mjs';

const OPEN = ['starting', 'running', 'parked', 'relaunching'];

/** Not finished: running somewhere, or waiting to go on. */
export const isOpen = (session) => OPEN.includes(session?.status);

/** A bridge is running it right now. */
export const isLive = (session, timing, now = Date.now()) =>
  ['starting', 'running'].includes(session?.status) && now - session.beat < timing.dead * 1000;

/** Each run of a ticket has a number, a session and a channel of its own. `run` was taken: it is the run on GitHub. */
export const roundOf = (state) => state?.round ?? 1;

export class LeaseLost extends Error {}

/**
 * @param {ReturnType<typeof import('./jira.mjs').jiraClient>} jira
 * @param {string} key
 * @param {{round?: number, timing: import('./host.mjs').Timing}} options  a later run takes the lease from an earlier one
 */
export async function acquire(jira, key, { round = 1, timing }) {
  const found = await jira.read(key, SESSION);
  const live = isLive(found, timing);
  if (roundOf(found) > round || (live && roundOf(found) === round)) return null;
  const before = roundOf(found) === round ? found : null;

  const holder = randomUUID();
  let state = { ...before, round, holder, beat: Date.now(), status: 'starting' };
  await jira.write(key, SESSION, state);
  // A live bridge notices at its next beat that it was replaced, and stops its agent.
  await sleep((live ? timing.beat * 1.5 : 0) * 1000 + timing.settle * 1000);
  if ((await jira.read(key, SESSION))?.holder !== holder) return null;

  let queue = Promise.resolve();
  let lost = false;
  return {
    before,
    get state() { return state; },
    /** Save changes; every save is also a sign of life. Throws LeaseLost when another bridge took over. */
    save(changes = {}) {
      // Kept even when Jira does not answer now: the next save carries it.
      state = { ...state, ...changes };
      const beat = changes.beat ?? Date.now();
      const saved = queue.then(async () => {
        if (lost || (await jira.read(key, SESSION))?.holder !== holder) {
          lost = true;
          throw new LeaseLost('Another process took over ' + key + '.');
        }
        await jira.write(key, SESSION, { ...state, beat });
      });
      queue = saved.catch(() => {});
      return saved;
    },
  };
}
