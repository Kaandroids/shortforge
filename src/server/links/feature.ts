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
import { randomKeyword } from './keywords.js';
import { listLinks, type LinkList, type ListQuery } from './list.js';
import { createOwnAddresses } from './own-host.js';
import { listRoutes } from './routes/list.js';

export interface LinksDeps {
  db: Db;
  /** Uses publicUrl, allowDuplicateUrls and keywordLength. */
  config: Config;
  /** Default: no title (the guarded fetch takes its place with the title-fetch step). */
  fetchTitle?: TitleFetcher;
  /** Test seam: default `randomKeyword` of keywords.ts. */
  randomKeyword?: (length: number) => string;
  /** Test seam: default the resolved addresses of the host of PUBLIC_URL (own-host.ts). */
  ownAddresses?: () => Promise<readonly string[]>;
}

export interface Links {
  feature: ApiFeature;
  createLink(input: CreateLinkInput, context: CreateLinkContext): Promise<CreateLinkResult>;
  /** One page of links; `query` is checked with `parseListQuery`. */
  listLinks(query: ListQuery, context?: { requestId?: string }): Promise<LinkList>;
}

/** Builds the links part of the application: the bound functions and the feature with its routes. */
export function createLinks(deps: LinksDeps): Links {
  const bound: CreateDeps = {
    db: deps.db,
    config: deps.config,
    fetchTitle: deps.fetchTitle ?? (() => Promise.resolve(null)),
    randomKeyword: deps.randomKeyword ?? randomKeyword,
    ownAddresses: deps.ownAddresses ?? createOwnAddresses(deps.config.publicUrl),
  };
  return {
    feature: {
      name: 'links',
      routes: async (scope) => {
        await scope.register(listRoutes({ db: deps.db, config: deps.config }));
      },
    },
    createLink: (input, context) => createLink(bound, input, context),
    listLinks: (query, context) =>
      listLinks({ db: deps.db, siteTimezone: deps.config.siteTimezone }, query, context),
  };
}
