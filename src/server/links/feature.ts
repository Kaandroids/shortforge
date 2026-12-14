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
import { createOwnAddresses } from './own-host.js';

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
  /** The guarded fetcher built here (or the injected one), for the title preview of a later milestone. */
  fetchTitle: TitleFetcher;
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
  return {
    feature: {
      name: 'links',
      // The endpoints arrive with their own files.
      routes: () => Promise.resolve(),
    },
    createLink: (input, context) => createLink(bound, input, context),
    fetchTitle,
  };
}
