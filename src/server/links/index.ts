// Public exports of the links module. Other modules import only this file.
export { appFiles, isShellPath, registerAdminStatic, shellFallback } from './admin-static.js';
export type { AppFiles } from './admin-static.js';
export { shortUrlFor } from './body.js';
export type {
  CreateLinkContext,
  CreateLinkInput,
  CreateLinkResult,
  TitleFetcher,
} from './create.js';
export type { EditContext, LinkPatch } from './edit.js';
export { resolvePrefixShorten } from './prefix.js';
export { LINK_CREATE_LIMIT } from './limits.js';
export { getLinkTotals, getLinksWithSameUrl, parseListQuery } from './list.js';
export type { LinkList, ListQuery } from './list.js';
export { createLinks, type Links, type LinksDeps } from './feature.js';
export {
  findByKeyword,
  findByUrl,
  getLinkById,
  incrementClickCount,
  isKeywordAvailable,
} from './lookups.js';
export type { LinkRecord } from './record.js';
export { LinkRefusal, type RefusalCode } from './rules.js';
