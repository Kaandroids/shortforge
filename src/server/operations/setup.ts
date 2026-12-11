import { createHash, randomBytes, timingSafeEqual } from 'node:crypto';
import { t } from '../../shared/strings.js';
import type { Db } from './database.js';
import type { Logger } from './logger.js';
import { deleteSetting, setSetting } from './settings.js';

function sha256(value: string): Buffer {
  return createHash('sha256').update(value, 'utf8').digest();
}

/**
 * True when the SHA-256 of `token` equals the stored hash (64 hex characters). The comparison is
 * constant time on the two 32-byte digests; a missing token or hash never matches.
 */
export function tokenMatches(token: string | undefined, storedHash: string | undefined): boolean {
  const presented = sha256(token ?? '');
  const decoded = Buffer.from(storedHash ?? '', 'hex');
  // A missing or malformed hash is compared against zeros, so the comparison always runs.
  const stored = decoded.length === presented.length ? decoded : Buffer.alloc(presented.length);
  const equal = timingSafeEqual(presented, stored) && decoded.length === presented.length;
  return equal && token !== undefined && token !== '' && storedHash !== undefined;
}

export interface SetupTokenDeps {
  db: Db;
  hasUsers: (db: Db) => Promise<boolean>;
  logger: Logger;
}

/**
 * Startup step 4. With no user, makes a new one-time token, stores only its hash and writes the
 * token to the log at `info`, whatever `LOG_LEVEL` says. With a user, removes a stale hash.
 * This is the one line that holds a secret on purpose; it is not an audit event.
 */
export async function prepareSetupToken({ db, hasUsers, logger }: SetupTokenDeps): Promise<void> {
  if (await hasUsers(db)) {
    await deleteSetting(db, 'setup_token_hash');
    return;
  }
  const token = randomBytes(24).toString('base64url');
  await setSetting(db, 'setup_token_hash', sha256(token).toString('hex'));
  logger.child({}, { level: 'info' }).info({ event: 'setup.token', token }, t('setup.tokenLog'));
}

export interface SetupGate {
  /** True while no user exists. Once false, it stays false for the life of the process. */
  required: () => Promise<boolean>;
  /** Runs `work` alone: one setup at a time in this process. */
  exclusive: <T>(work: () => Promise<T>) => Promise<T>;
  markDone: () => void;
}

export function createSetupGate(deps: { db: Db; hasUsers(db: Db): Promise<boolean> }): SetupGate {
  let done = false;
  let tail: Promise<unknown> = Promise.resolve();
  return {
    async required() {
      if (done) return false;
      if (await deps.hasUsers(deps.db)) {
        done = true;
        return false;
      }
      return true;
    },
    exclusive<T>(work: () => Promise<T>): Promise<T> {
      const result = tail.then(work);
      tail = result.catch(() => undefined);
      return result;
    },
    markDone() {
      done = true;
    },
  };
}
