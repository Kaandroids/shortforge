import type { ApiFeature } from '../api/index.js';
import type { Config, Db } from '../operations/index.js';
import {
  createLink,
  type CreateDeps,
  type CreateLinkContext,
  type CreateLinkInput,
  type CreateLinkResult,
  type TitleFetcher,
} from './create.js';
import { createTitleFetcher } from './fetch-title/fetch.js';
import { randomKeyword } from './keywords.js';
import { deleteLink, updateLink, type LinkPatch, type EditContext } from './edit.js';
import { listLinks, type LinkList, type ListQuery } from './list.js';
import { createOwnAddresses } from './own-host.js';
import type { LinkRecord } from './record.js';
import { linkRoutes } from './routes/links.js';
import { listRoutes } from './routes/list.js';

export interface LinksDeps {
  db: Db;
  /** Uses publicUrl, allowDuplicateUrls and keywordLength. */
  config: Config;
  /** Default: the guarded title fetch of fetch-title/. Tests pass a stub. */
  fetchTitle?: TitleFetcher;
  /** Test seam: default `randomKeyword` of keywords.ts. */
  randomKeyword?: (length: number) => string;
  /** Test seam: default the resolved addresses of the host of PUBLIC_URL (own-host.ts). */
  ownAddresses?: () => Promise<readonly string[]>;
}

export interface Links {
  feature: ApiFeature;
  createLink(input: CreateLinkInput, context: CreateLinkContext): Promise<CreateLinkResult>;
  /** Changes the given fields of a link; see `updateLink` of edit.ts. */
  updateLink(id: number, patch: LinkPatch, context: EditContext): Promise<LinkRecord>;
  /** Deletes a link and, by cascade, its statistics. */
  deleteLink(id: number, context: EditContext): Promise<void>;
  /** The guarded fetcher built here (or the injected one), for the title preview of a later milestone. */
  fetchTitle: TitleFetcher;
  /** One page of links; `query` is checked with `parseListQuery`. */
  listLinks(query: ListQuery, context?: { requestId?: string }): Promise<LinkList>;
}

/** Builds the links part of the application: the bound functions and the feature with its routes. */
export function createLinks(deps: LinksDeps): Links {
  const ownAddresses = deps.ownAddresses ?? createOwnAddresses(deps.config.publicUrl);
  const fetchTitle = deps.fetchTitle ?? createTitleFetcher({ ownAddresses });
  const bound: CreateDeps = {
    db: deps.db,
    config: deps.config,
    fetchTitle,
    randomKeyword: deps.randomKeyword ?? randomKeyword,
    ownAddresses,
  };
  const edit = { db: deps.db, config: deps.config, ownAddresses };
  const api = {
    createLink: (input: CreateLinkInput, context: CreateLinkContext) =>
      createLink(bound, input, context),
    updateLink: (id: number, patch: LinkPatch, context: EditContext) =>
      updateLink(edit, id, patch, context),
    deleteLink: (id: number, context: EditContext) => deleteLink(deps.db, id, context),
  };
  return {
    feature: {
      name: 'links',
      routes: async (scope) => {
        await scope.register(linkRoutes({ db: deps.db, config: deps.config, ...api }));
        await scope.register(listRoutes({ db: deps.db, config: deps.config }));
      },
    },
    ...api,
    fetchTitle,
    listLinks: (query, context) =>
      listLinks({ db: deps.db, siteTimezone: deps.config.siteTimezone }, query, context),
  };
}
