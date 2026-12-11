import { and, desc, eq, isNull, or, lt } from 'drizzle-orm';
import { problem } from '../../shared/problem.js';
import { t } from '../../shared/strings.js';
import { audit, type AuditContext, type Db } from '../operations/index.js';
import { apiKeys, users } from './schema.js';
import { apiKeyPrefix, randomApiKey, sha256Hex } from './tokens.js';

/** `last_used_at` is written at most once in this time. */
export const LAST_USED_INTERVAL_MS = 60_000;

/** Runs first inside the transaction of an action; throws to refuse it. */
export type Guard = (tx: Pick<Db, 'select'>) => Promise<void>;

/** A key as the list shows it. Dates are ISO 8601 UTC strings; a missing time is null. */
export interface ApiKeyInfo {
  id: string;
  name: string;
  prefix: string;
  createdAt: string;
  lastUsedAt: string | null;
  revokedAt: string | null;
}

interface Row {
  id: string;
  name: string;
  keyPrefix: string;
  createdAt: Date;
  lastUsedAt: Date | null;
  revokedAt: Date | null;
}

function toInfo(row: Row): ApiKeyInfo {
  return {
    id: row.id,
    name: row.name,
    prefix: row.keyPrefix,
    createdAt: row.createdAt.toISOString(),
    lastUsedAt: row.lastUsedAt?.toISOString() ?? null,
    revokedAt: row.revokedAt?.toISOString() ?? null,
  };
}

/**
 * Creates a key for the user. The answer holds the full key: it is shown once, and only its
 * SHA-256 and its first 8 characters are stored. The caller has checked the name.
 */
export async function createApiKey(
  db: Db,
  input: { userId: string; name: string },
  ctx: AuditContext,
  guard?: Guard,
): Promise<ApiKeyInfo & { key: string }> {
  const key = randomApiKey();
  const values = {
    userId: input.userId,
    name: input.name,
    keyHash: sha256Hex(key),
    keyPrefix: apiKeyPrefix(key),
    createdAt: new Date(),
  };
  // With a guard the insert runs in a transaction that starts with it.
  const [row] =
    guard === undefined
      ? await db.insert(apiKeys).values(values).returning()
      : await db.transaction(async (tx) => {
          await guard(tx);
          return tx.insert(apiKeys).values(values).returning();
        });
  if (row === undefined) throw new Error('api key insert returned no row');
  audit('apikey.created', ctx.actor, {
    requestId: ctx.requestId,
    keyId: row.id,
    keyName: row.name,
  });
  return { ...toInfo(row), key };
}

/** The user's keys, newest first, revoked ones included. */
export async function listApiKeys(db: Db, userId: string): Promise<ApiKeyInfo[]> {
  const rows = await db
    .select()
    .from(apiKeys)
    .where(eq(apiKeys.userId, userId))
    .orderBy(desc(apiKeys.createdAt), desc(apiKeys.id));
  return rows.map(toInfo);
}

/**
 * Revokes one of the user's keys. Another user's key and an unknown id are the same 404.
 * Revoking a revoked key succeeds and keeps the first time.
 */
export async function revokeApiKey(
  db: Db,
  userId: string,
  id: string,
  ctx: AuditContext,
): Promise<void> {
  const [revoked] = await db
    .update(apiKeys)
    .set({ revokedAt: new Date() })
    .where(and(eq(apiKeys.id, id), eq(apiKeys.userId, userId), isNull(apiKeys.revokedAt)))
    .returning({ id: apiKeys.id, name: apiKeys.name });
  if (revoked !== undefined) {
    audit('apikey.revoked', ctx.actor, {
      requestId: ctx.requestId,
      keyId: revoked.id,
      keyName: revoked.name,
    });
    return;
  }
  const [owned] = await db
    .select({ id: apiKeys.id })
    .from(apiKeys)
    .where(and(eq(apiKeys.id, id), eq(apiKeys.userId, userId)));
  if (owned === undefined) throw problem.notFound(t('accounts.keyNotFound'));
}

/**
 * Revokes every active key of the user, inside the caller's transaction, and returns how many it
 * revoked. Keys that were revoked before keep their first time.
 */
export async function revokeAllApiKeys(tx: Pick<Db, 'update'>, userId: string): Promise<number> {
  const revoked = await tx
    .update(apiKeys)
    .set({ revokedAt: new Date() })
    .where(and(eq(apiKeys.userId, userId), isNull(apiKeys.revokedAt)))
    .returning({ id: apiKeys.id });
  return revoked.length;
}

/** The active key with this value and its user, or undefined for an unknown or revoked key. */
export async function findApiKey(
  db: Db,
  key: string,
): Promise<{ id: string; user: { id: string; username: string } } | undefined> {
  const [row] = await db
    .select({ id: apiKeys.id, userId: users.id, username: users.username })
    .from(apiKeys)
    .innerJoin(users, eq(users.id, apiKeys.userId))
    .where(and(eq(apiKeys.keyHash, sha256Hex(key)), isNull(apiKeys.revokedAt)));
  return row === undefined
    ? undefined
    : { id: row.id, user: { id: row.userId, username: row.username } };
}

/** Sets `last_used_at` when it is empty or older than a minute; otherwise writes nothing. */
export async function touchApiKey(db: Db, id: string, now: number): Promise<void> {
  await db
    .update(apiKeys)
    .set({ lastUsedAt: new Date(now) })
    .where(
      and(
        eq(apiKeys.id, id),
        or(
          isNull(apiKeys.lastUsedAt),
          lt(apiKeys.lastUsedAt, new Date(now - LAST_USED_INTERVAL_MS)),
        ),
      ),
    );
}
