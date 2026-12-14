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
import { createOwnAddresses } from './own-host.js';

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
      // The endpoints arrive with their own files.
      routes: () => Promise.resolve(),
    },
    createLink: (input, context) => createLink(bound, input, context),
  };
}
