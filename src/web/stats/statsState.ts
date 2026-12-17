import type { Granularity } from '../../shared/stats.js';
import { isGranularity, isPreset, type Preset } from './ranges.js';

/** The part of the page state that lives in the query string. */
export interface StatsParams {
  /** `undefined`: the address names no range, so the page chooses one. */
  range: Preset | undefined;
  /** `undefined`: the preset's own granularity. */
  granularity: Granularity | undefined;
}

/** Reads `?range=…&granularity=…`; a value that is not known counts as absent. */
export function parseStatsSearch(search: string): StatsParams {
  const params = new URLSearchParams(search);
  const range = params.get('range');
  const granularity = params.get('granularity');
  return {
    range: isPreset(range) ? range : undefined,
    granularity: isGranularity(granularity) ? granularity : undefined,
  };
}

/** The canonical query string of a state (with the `?`, or empty): the reverse of the parse. */
export function formatStatsSearch(state: StatsParams): string {
  const params = new URLSearchParams();
  if (state.range !== undefined) {
    params.set('range', state.range);
    if (state.granularity !== undefined) params.set('granularity', state.granularity);
  }
  const text = params.toString();
  return text === '' ? '' : `?${text}`;
}

const FRAGMENT_PREFIX = '#stat_tab_';

/** The fragment of a tab, such as `#stat_tab_locations`. */
export function fragmentOfTab(tab: string): string {
  return `${FRAGMENT_PREFIX}${tab}`;
}

/** The id of a tab's panel: the fragment without its `#`. */
export function panelIdOfTab(tab: string): string {
  return `stat_tab_${tab}`;
}

/**
 * The tab a fragment names among `tabs` (the first of them is the default). `known` is false for
 * an empty or foreign fragment, which the page rewrites to the first tab.
 */
export function tabOfFragment<T extends string>(
  hash: string,
  tabs: readonly T[],
): { tab: T; known: boolean } {
  const first = tabs[0];
  if (first === undefined) throw new RangeError('a page has at least one tab');
  if (hash.startsWith(FRAGMENT_PREFIX)) {
    const name = hash.slice(FRAGMENT_PREFIX.length);
    const found = tabs.find((tab) => tab === name);
    if (found !== undefined) return { tab: found, known: true };
  }
  return { tab: first, known: false };
}
