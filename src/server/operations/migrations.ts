import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import type pg from 'pg';
import { t } from '../../shared/strings.js';
import { StartupAborted, StartupError } from './errors.js';
import { getLogger, type Logger } from './logger.js';

// Applies drizzle-kit's migration files (ADR 0025): one transaction under an advisory lock,
// recorded in drizzle's own history table, so drizzle-kit tooling keeps working.

export interface MigrationOptions {
  /** The folder with `meta/_journal.json` and the SQL files. Default: the repository's `drizzle/`. */
  folder?: string;
  log?: Logger;
  signal?: AbortSignal;
}

interface Entry {
  tag: string;
  when: number;
  hash: string;
  statements: string[];
}

const defaultFolder = new URL('../../../drizzle/', import.meta.url);
const lockTimeout = '5min';

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}

async function readEntries(folder: string): Promise<Entry[]> {
  let journal: unknown;
  try {
    journal = JSON.parse(await readFile(`${folder}/meta/_journal.json`, 'utf8'));
  } catch {
    throw new StartupError(t('migrations.missingFiles'));
  }
  const raw = isRecord(journal) && Array.isArray(journal['entries']) ? journal['entries'] : [];
  const entries: Entry[] = [];
  for (const item of raw as unknown[]) {
    if (!isRecord(item) || typeof item['tag'] !== 'string' || !Number.isSafeInteger(item['when'])) {
      throw new StartupError(t('migrations.missingFiles'));
    }
    const tag = item['tag'];
    let sql: string;
    try {
      sql = await readFile(`${folder}/${tag}.sql`, 'utf8');
    } catch {
      throw new StartupError(t('migrations.missingFiles'));
    }
    entries.push({
      tag,
      when: item['when'] as number,
      hash: createHash('sha256').update(sql).digest('hex'),
      statements: sql.split('--> statement-breakpoint'),
    });
  }
  return entries;
}

function sqlState(err: unknown): string | undefined {
  return isRecord(err) && typeof err['code'] === 'string' ? err['code'] : undefined;
}

/** Applies the migrations that the database lacks; returns the tags applied, in order. */
export async function runMigrations(
  pool: pg.Pool,
  options: MigrationOptions = {},
): Promise<{ applied: string[] }> {
  const folder = (options.folder ?? fileURLToPath(defaultFolder)).replace(/\/$/, '');
  const log = options.log ?? getLogger();
  const signal = options.signal;
  const entries = await readEntries(folder);
  const checkSignal = (): void => {
    if (signal?.aborted) throw new StartupAborted();
  };

  const client = await pool.connect();
  let broken = false;
  let running: Entry | undefined;
  try {
    await client.query('BEGIN');
    try {
      await client.query(`SET LOCAL lock_timeout = '${lockTimeout}'`);
      await client.query('SELECT pg_advisory_xact_lock(1, 1)');
      await client.query('CREATE SCHEMA IF NOT EXISTS drizzle');
      await client.query(
        'CREATE TABLE IF NOT EXISTS drizzle.__drizzle_migrations (id serial PRIMARY KEY, hash text NOT NULL, created_at bigint)',
      );

      const rows = (
        await client.query<{ hash: string; created_at: string | null }>(
          'SELECT hash, created_at FROM drizzle.__drizzle_migrations ORDER BY id',
        )
      ).rows;
      const known = new Map(entries.map((entry) => [entry.when, entry]));
      const done = new Set<number>();
      for (const row of rows) {
        const createdAt = Number(row.created_at);
        const entry = Number.isSafeInteger(createdAt) ? known.get(createdAt) : undefined;
        if (entry === undefined) {
          throw new StartupError(
            t('migrations.unknownApplied', { createdAt: String(row.created_at) }),
          );
        }
        if (entry.hash !== row.hash) {
          throw new StartupError(t('migrations.changed', { tag: entry.tag }));
        }
        done.add(entry.when);
      }

      const applied: string[] = [];
      for (const entry of entries) {
        if (done.has(entry.when)) continue;
        const started = performance.now();
        running = entry;
        for (const statement of entry.statements) {
          checkSignal();
          await client.query(statement);
        }
        running = undefined;
        await client.query(
          'INSERT INTO drizzle.__drizzle_migrations (hash, created_at) VALUES ($1, $2)',
          [entry.hash, entry.when],
        );
        applied.push(entry.tag);
        log.info(
          { migration: entry.tag, durationMs: Math.round(performance.now() - started) },
          t('migrations.applied'),
        );
      }
      checkSignal();
      await client.query('COMMIT');
      return { applied };
    } catch (err) {
      await client.query('ROLLBACK').catch(() => {
        broken = true;
      });
      if (sqlState(err) === '55P03') throw new StartupError(t('migrations.lockTimeout'));
      if (running !== undefined && !(err instanceof StartupAborted)) {
        log.error(
          {
            migration: running.tag,
            errorClass: err instanceof Error ? err.name : 'unknown',
            code: sqlState(err),
            constraint:
              isRecord(err) && typeof err['constraint'] === 'string'
                ? err['constraint']
                : undefined,
          },
          t('migrations.failedLog'),
        );
        throw new StartupError(t('migrations.failed', { tag: running.tag }), { cause: err });
      }
      throw err;
    }
  } finally {
    client.release(broken ? true : undefined);
  }
}
