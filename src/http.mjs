// @ts-check
/** One `fetch` with a time limit and careful retries. */

export const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * Retries "too many requests" always, since nothing happened; server errors and
 * broken connections only when repeating the call is harmless (`safe`).
 * @param {string} url
 * @param {RequestInit} options
 * @param {{safe?: boolean, attempts?: number}} [retry]
 */
export async function request(url, options, { safe = true, attempts = 4 } = {}) {
  for (let attempt = 1; ; attempt++) {
    let response;
    try {
      response = await fetch(url, { ...options, signal: AbortSignal.timeout(30_000) });
    } catch (error) {
      if (!safe || attempt >= attempts) throw new Error('No answer from ' + new URL(url).host + ': ' + /** @type {Error} */ (error).message);
    }
    if (response) {
      const again = response.status === 429 || (safe && response.status >= 500);
      if (!again || attempt >= attempts) return response;
      await response.body?.cancel();
    }
    const asked = Number(response?.headers.get('retry-after'));
    await sleep(asked > 0 ? Math.min(asked, 60) * 1000 : 500 * 2 ** attempt);
  }
}
