import { randomBytes } from 'node:crypto';
import { hash as argonHash, verify as argonVerify, type Algorithm } from '@node-rs/argon2';
import { normalisePassword, PASSWORD_INPUT_LIMIT } from '../../shared/accounts.js';
import { ProblemError } from '../../shared/problem.js';
import { createHashingGate } from './hashing-gate.js';

export interface Passwords {
  hash(password: string): Promise<string>;
  verify(hash: string, password: string): Promise<boolean>;
  /** Verifies against a hash nobody knows the password of, so an unknown user costs the same. */
  verifyDummy(password: string): Promise<false>;
  needsRehash(hash: string): boolean;
}

/** @node-rs/argon2's Algorithm is a const enum, which isolatedModules cannot import: its value is named here. */
export const ARGON2ID = 2;
export const ARGON2 = {
  algorithm: ARGON2ID as Algorithm,
  memoryCost: 19456,
  timeCost: 2,
  parallelism: 1,
} as const;

const PHC_PREFIX = '$argon2id$';
const PARAMETERS = `${PHC_PREFIX}v=19$m=${ARGON2.memoryCost},t=${ARGON2.timeCost},p=${ARGON2.parallelism}$`;

/** One process-wide gate: every hash and verification passes it. */
export const hashingGate = createHashingGate({ concurrency: 2, queue: 32 });

let dummyHash: Promise<string> | undefined;

/**
 * Starts computing the dummy hash (once per process) and returns it. Startup awaits it before
 * the server listens, so the first unknown-user sign-in costs the same as any other.
 */
export function prepareDummyHash(): Promise<string> {
  dummyHash ??= hashingGate.run(() => argonHash(randomBytes(32).toString('base64'), { ...ARGON2 }));
  // A failure must not stay cached, and must not be left unhandled when nobody awaits yet.
  dummyHash.catch(() => {
    dummyHash = undefined;
  });
  return dummyHash;
}

async function verify(hash: string, password: string): Promise<boolean> {
  // The input cap holds whatever the route did: no work for an oversized string.
  if (password.length > PASSWORD_INPUT_LIMIT) return false;
  if (!hash.startsWith(PHC_PREFIX)) return false;
  try {
    return await hashingGate.run(() => argonVerify(hash, normalisePassword(password)));
  } catch (err) {
    // A full queue is an answer of its own; a malformed hash is only "no".
    if (err instanceof ProblemError) throw err;
    return false;
  }
}

export const argon2Passwords: Passwords = {
  hash: (password) => hashingGate.run(() => argonHash(normalisePassword(password), { ...ARGON2 })),
  verify,
  async verifyDummy(password) {
    await verify(await prepareDummyHash(), password);
    return false;
  },
  needsRehash: (hash) => !hash.startsWith(PARAMETERS),
};
