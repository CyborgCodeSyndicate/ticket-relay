// @ts-check
/** What travels through a repository is sealed, because anybody may be able to read it. The same as `openssl enc -aes-256-cbc -pbkdf2 -a -A`. */

import { createCipheriv, createDecipheriv, pbkdf2Sync, randomBytes } from 'node:crypto';

const parts = (key, salt) => {
  const bytes = pbkdf2Sync(key, salt, 10_000, 48, 'sha256');
  return /** @type {const} */ (['aes-256-cbc', bytes.subarray(0, 32), bytes.subarray(32)]);
};

export function seal(key, text) {
  const salt = randomBytes(8);
  const cipher = createCipheriv(...parts(key, salt));
  return Buffer.concat([Buffer.from('Salted__'), salt, cipher.update(text, 'utf8'), cipher.final()]).toString('base64');
}

/** Null when it was not sealed with this key. */
export function unseal(key, sealed) {
  const bytes = Buffer.from(sealed, 'base64');
  try {
    const cipher = createDecipheriv(...parts(key, bytes.subarray(8, 16)));
    return Buffer.concat([cipher.update(bytes.subarray(16)), cipher.final()]).toString('utf8');
  } catch { return null; }
}
