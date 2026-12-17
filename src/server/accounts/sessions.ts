import { and, eq, lte, ne, or, sql } from 'drizzle-orm';
import type { FastifyReply, FastifyRequest } from 'fastify';
import type { Config, Db } from '../operations/index.js';
import { sessions, users } from './schema.js';
import { isTokenShaped, randomToken, sha256Hex } from './tokens.js';

const DAY_MS = 86_400_000;
/** A session lasts 30 days from its last write. */
export const SESSION_TTL_MS = 30 * DAY_MS;
/** A session never lasts longer than this from its creation, whatever the activity. */
export const SESSION_MAX_AGE_MS = 90 * DAY_MS;
/** The expiry slides at most once in this time. */
export const SLIDE_AFTER_MS = 5 * 60_000;

/** The cookie name follows the scheme of `PUBLIC_URL`; no request header decides it. */
export function cookieName(config: Pick<Config, 'publicUrl'>): string {
  return config.publicUrl.startsWith('https:') ? '__Host-sf_session' : 'sf_session';
}

function cookieBase(config: Pick<Config, 'publicUrl'>) {
  return {
    path: '/',
    httpOnly: true,
    sameSite: 'lax',
    secure: config.publicUrl.startsWith('https:'),
  } as const;
}

/** Sends the session cookie; `Max-Age` is the time left until `expiresAt`. */
export function setSessionCookie(
  reply: FastifyReply,
  config: Pick<Config, 'publicUrl'>,
  token: string,
  expiresAt: Date,
  now: number,
): void {
  const maxAge = Math.max(0, Math.floor((expiresAt.getTime() - now) / 1000));
  void reply.setCookie(cookieName(config), token, { ...cookieBase(config), maxAge });
}

/** Clears the cookie with the same attributes and `Max-Age=0`. */
export function clearSessionCookie(reply: FastifyReply, config: Pick<Config, 'publicUrl'>): void {
  void reply.clearCookie(cookieName(config), cookieBase(config));
}

/** The token the request carries, or undefined when it has none of the right form. */
export function presentedToken(
  request: FastifyRequest,
  config: Pick<Config, 'publicUrl'>,
): string | undefined {
  const value: unknown = request.cookies[cookieName(config)];
  return typeof value === 'string' && isTokenShaped(value) ? value : undefined;
}

/** The expiry of a session that is used now: 30 days, never beyond 90 days after creation. */
export function slidExpiry(createdAt: Date, now: number): Date {
  return new Date(Math.min(now + SESSION_TTL_MS, createdAt.getTime() + SESSION_MAX_AGE_MS));
}

/** True when the session has run out, or is past its maximum age. */
export function isExpired(session: { createdAt: Date; expiresAt: Date }, now: number): boolean {
  return (
    session.expiresAt.getTime() <= now || session.createdAt.getTime() <= now - SESSION_MAX_AGE_MS
  );
}

/** True when `lastSeenAt` is old enough that a request writes the slide. */
export function slideDue(lastSeenAt: Date, now: number): boolean {
  return lastSeenAt.getTime() < now - SLIDE_AFTER_MS;
}

export interface FoundSession {
  id: string;
  createdAt: Date;
  lastSeenAt: Date;
  expiresAt: Date;
  user: { id: string; username: string };
}

/** Looks a session up by the hash of its token, joined with its user. */
export async function findSession(db: Db, token: string): Promise<FoundSession | undefined> {
  const [row] = await db
    .select({
      id: sessions.id,
      createdAt: sessions.createdAt,
      lastSeenAt: sessions.lastSeenAt,
      expiresAt: sessions.expiresAt,
      userId: users.id,
      username: users.username,
    })
    .from(sessions)
    .innerJoin(users, eq(users.id, sessions.userId))
    .where(eq(sessions.tokenHash, sha256Hex(token)));
  if (row === undefined) return undefined;
  return {
    id: row.id,
    createdAt: row.createdAt,
    lastSeenAt: row.lastSeenAt,
    expiresAt: row.expiresAt,
    user: { id: row.userId, username: row.username },
  };
}

/**
 * Moves a session's `last_seen_at` to now and its expiry forward. The write is conditional on
 * the old `last_seen_at`, so parallel requests slide it once.
 */
export async function slide(
  db: Db,
  session: FoundSession,
  now: number,
): Promise<{ expiresAt: Date } | undefined> {
  const expiresAt = slidExpiry(session.createdAt, now);
  const updated = await db
    .update(sessions)
    .set({ lastSeenAt: new Date(now), expiresAt })
    .where(and(eq(sessions.id, session.id), lte(sessions.lastSeenAt, session.lastSeenAt)))
    .returning({ id: sessions.id });
  return updated.length === 0 ? undefined : { expiresAt };
}

/** Inserts a session for a new token; returns the token and its expiry. */
export async function insertSession(
  tx: Pick<Db, 'insert'>,
  userId: string,
  now: number,
): Promise<{ token: string; expiresAt: Date }> {
  const token = randomToken();
  const expiresAt = new Date(now + SESSION_TTL_MS);
  await tx.insert(sessions).values({
    tokenHash: sha256Hex(token),
    userId,
    createdAt: new Date(now),
    lastSeenAt: new Date(now),
    expiresAt,
  });
  return { token, expiresAt };
}

/**
 * Gives a session a new token and slides its expiry; `created_at` stays, so the maximum age does
 * not move. The write holds only while the session still has the presented token, so a parallel
 * request that lost the race finds nothing and gets undefined.
 */
export async function rotateSession(
  tx: Pick<Db, 'select' | 'update'>,
  sessionId: string,
  presentedTokenHash: string,
  now: number,
): Promise<{ token: string; expiresAt: Date } | undefined> {
  const holds = and(eq(sessions.id, sessionId), eq(sessions.tokenHash, presentedTokenHash));
  const [current] = await tx
    .select({ createdAt: sessions.createdAt })
    .from(sessions)
    .where(holds)
    .for('update');
  if (current === undefined) return undefined;
  const token = randomToken();
  const expiresAt = slidExpiry(current.createdAt, now);
  await tx
    .update(sessions)
    .set({ tokenHash: sha256Hex(token), lastSeenAt: new Date(now), expiresAt })
    .where(holds);
  return { token, expiresAt };
}

/** Deletes every session of the user except one. */
export async function deleteOtherSessions(
  tx: Pick<Db, 'delete'>,
  userId: string,
  keepSessionId: string,
): Promise<void> {
  await tx.delete(sessions).where(and(eq(sessions.userId, userId), ne(sessions.id, keepSessionId)));
}

export async function deleteSessionById(db: Pick<Db, 'delete'>, id: string): Promise<void> {
  await db.delete(sessions).where(eq(sessions.id, id));
}

const PURGE_BATCH = 10_000;

/**
 * Deletes every expired session and every one past its maximum age, 10,000 at a time so that no
 * statement nears the statement timeout; returns how many.
 */
export async function purgeExpiredSessions(db: Db): Promise<number> {
  const now = new Date();
  const maxAgeCutoff = new Date(now.getTime() - SESSION_MAX_AGE_MS);
  let total = 0;
  for (;;) {
    const result = await db.execute(
      sql`DELETE FROM sessions WHERE id IN
            (SELECT id FROM sessions
             WHERE expires_at <= ${now.toISOString()}::timestamptz
                OR created_at <= ${maxAgeCutoff.toISOString()}::timestamptz
             LIMIT ${PURGE_BATCH})`,
    );
    const count = result.rowCount ?? 0;
    total += count;
    if (count < PURGE_BATCH) return total;
  }
}

/** The condition for a user's expired sessions, used by sign-in inside its transaction. */
export function expiredOf(userId: string, now: number) {
  return and(
    eq(sessions.userId, userId),
    or(
      lte(sessions.expiresAt, new Date(now)),
      lte(sessions.createdAt, new Date(now - SESSION_MAX_AGE_MS)),
    ),
  );
}
