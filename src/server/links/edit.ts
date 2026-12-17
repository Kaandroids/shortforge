import { and, eq, ne, sql } from 'drizzle-orm';
import { checkKeyword, checkTitle, checkUrl, type Refusal } from '../../shared/links.js';
import { problem } from '../../shared/problem.js';
import { t } from '../../shared/strings.js';
import {
  audit,
  isUniqueViolation,
  type AuditActor,
  type Config,
  type Db,
} from '../operations/index.js';
import { refuseOwnAddress } from './create.js';
import { LINKS_LOCK_NAMESPACE, urlLockKey } from './lock.js';
import { toRecord, type LinkRecord } from './record.js';
import { LinkRefusal } from './rules.js';
import { links } from './schema.js';

export interface LinkPatch {
  url?: string;
  keyword?: string;
  /** Null and the empty string both clear the title. */
  title?: string | null;
}

export interface EditContext {
  actor: AuditActor;
  requestId?: string;
}

export interface EditDeps {
  db: Db;
  config: Config;
  ownAddresses: () => Promise<readonly string[]>;
}

function refuse(refusal: Refusal): never {
  throw new LinkRefusal(refusal.code, refusal.message);
}

interface Saved {
  link: LinkRecord;
  changed: boolean;
  previousKeyword: string;
  urlChanged: boolean;
  titleChanged: boolean;
}

/**
 * Changes the given fields of a link and answers it as saved. A field equal to the stored value
 * is no change; with no change nothing is written and no event is logged. The click count, the
 * creation date and the creator are never written, and the id stays, so click history follows a
 * rename. Any signed-in user or key may edit any link.
 */
export async function updateLink(
  deps: EditDeps,
  id: number,
  patch: LinkPatch,
  context: EditContext,
): Promise<LinkRecord> {
  const { db, config } = deps;

  // 1. Rules, for each given field.
  let url: { url: string; normalized: string } | undefined;
  if (patch.url !== undefined) {
    const checked = checkUrl(patch.url, config.publicUrl);
    if (!checked.ok) return refuse(checked);
    await refuseOwnAddress(checked.host, deps.ownAddresses);
    url = { url: checked.url, normalized: checked.normalized };
  }
  if (patch.keyword !== undefined) {
    const checked = checkKeyword(patch.keyword);
    if (!checked.ok) return refuse(checked);
  }
  let title: string | null | undefined;
  if (patch.title !== undefined) {
    if (patch.title === null) title = null;
    else {
      const checked = checkTitle(patch.title);
      if (!checked.ok) return refuse(checked);
      title = checked.title === '' ? null : checked.title;
    }
  }

  let saved: Saved;
  try {
    saved = await db.transaction(async (tx): Promise<Saved> => {
      // 2. The row lock comes before the advisory lock; creation takes only the advisory lock.
      const [row] = await tx.select().from(links).where(eq(links.id, id)).for('update');
      if (row === undefined) throw problem.notFound(t('links.notFound'));

      // 3. What changes.
      const changes: Partial<typeof links.$inferInsert> = {};
      if (url !== undefined && url.url !== row.url) {
        changes.url = url.url;
        changes.urlNormalized = url.normalized;
      }
      if (patch.keyword !== undefined && patch.keyword !== row.keyword) {
        changes.keyword = patch.keyword;
      }
      if (title !== undefined && title !== row.title) changes.title = title;
      const urlChanged = changes.url !== undefined;
      const titleChanged = title !== undefined && title !== row.title;

      // 4. A changed URL must not belong to another link when duplicates are off.
      if (urlChanged && url !== undefined && !config.allowDuplicateUrls) {
        await tx.execute(
          sql`SELECT pg_advisory_xact_lock(${LINKS_LOCK_NAMESPACE}, ${urlLockKey(url.normalized)})`,
        );
        const [other] = await tx
          .select({ id: links.id })
          .from(links)
          .where(and(eq(links.urlNormalized, url.normalized), ne(links.id, id)))
          .limit(1);
        if (other !== undefined) throw new LinkRefusal('url_taken', 'links.urlTaken');
      }

      // 5. Nothing changed: the stored link, no write.
      if (Object.keys(changes).length === 0) {
        return {
          link: toRecord(row),
          changed: false,
          previousKeyword: row.keyword,
          urlChanged,
          titleChanged,
        };
      }

      // 6. The write. `updated_at` never falls before `created_at` (an imported link may lie ahead).
      const now = new Date().toISOString();
      const [updated] = await tx
        .update(links)
        .set({ ...changes, updatedAt: sql`greatest(${now}::timestamptz, ${links.createdAt})` })
        .where(eq(links.id, id))
        .returning();
      if (updated === undefined) throw problem.notFound(t('links.notFound'));
      return {
        link: toRecord(updated),
        changed: true,
        previousKeyword: row.keyword,
        urlChanged,
        titleChanged,
      };
    });
  } catch (error) {
    if (isUniqueViolation(error, 'links_keyword_unique')) {
      throw new LinkRefusal('keyword_taken', 'links.keywordTaken');
    }
    throw error;
  }

  // 7. After the commit; the event names the link, never its URL or title.
  if (saved.changed) {
    const renamed = saved.previousKeyword !== saved.link.keyword;
    audit('link.updated', context.actor, {
      requestId: context.requestId,
      linkId: saved.link.id,
      keyword: saved.link.keyword,
      ...(renamed ? { previousKeyword: saved.previousKeyword } : {}),
      urlChanged: saved.urlChanged,
      titleChanged: saved.titleChanged,
    });
  }
  return saved.link;
}

/**
 * Deletes a link in one transaction; the foreign keys of the statistics tables remove their rows
 * in the same statement. Any signed-in user or key may delete any link.
 */
export async function deleteLink(db: Db, id: number, context: EditContext): Promise<void> {
  const [removed] = await db.transaction((tx) =>
    tx.delete(links).where(eq(links.id, id)).returning({ id: links.id, keyword: links.keyword }),
  );
  if (removed === undefined) throw problem.notFound(t('links.notFound'));
  audit('link.deleted', context.actor, {
    requestId: context.requestId,
    linkId: removed.id,
    keyword: removed.keyword,
  });
}
