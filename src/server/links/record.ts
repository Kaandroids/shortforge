import type { links } from './schema.js';

/** A stored link as the module's functions answer it. */
export interface LinkRecord {
  id: number;
  keyword: string;
  url: string;
  title: string | null;
  clickCount: number;
  createdAt: Date;
  updatedAt: Date;
  /** A user id; null for the operator and once the user is deleted. */
  createdBy: string | null;
}

export function toRecord(row: typeof links.$inferSelect): LinkRecord {
  return {
    id: row.id,
    keyword: row.keyword,
    url: row.url,
    title: row.title,
    clickCount: row.clickCount,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
    createdBy: row.createdBy,
  };
}
