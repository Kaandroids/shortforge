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

/**
 * What the admin panel's address says about the range: a preset (the default is 30 days) or a
 * custom range with its own dates, which the server checks.
 */
export type AdminView =
  | { kind: 'preset'; preset: Preset; granularity: Granularity | undefined }
  | { kind: 'custom'; from: string; to: string; granularity: Granularity };

const MAX_DATE_TEXT = 32;

/** Reads `?range=…&granularity=…` or `?from=…&to=…&granularity=…`; a range without a name is 30 days. */
export function parseAdminSearch(search: string): AdminView {
  const params = new URLSearchParams(search);
  const range = params.get('range');
  const granularity = params.get('granularity');
  const wanted = isGranularity(granularity) ? granularity : undefined;
  if (isPreset(range)) return { kind: 'preset', preset: range, granularity: wanted };
  const from = (params.get('from') ?? '').slice(0, MAX_DATE_TEXT);
  const to = (params.get('to') ?? '').slice(0, MAX_DATE_TEXT);
  if (from !== '' || to !== '') {
    return { kind: 'custom', from, to, granularity: wanted ?? 'day' };
  }
  return { kind: 'preset', preset: '30d', granularity: wanted };
}

/** The query string of a view (with the `?`, or empty): the reverse of `parseAdminSearch`. */
export function formatAdminSearch(view: AdminView): string {
  const params = new URLSearchParams();
  if (view.kind === 'preset') {
    params.set('range', view.preset);
    if (view.granularity !== undefined) params.set('granularity', view.granularity);
  } else {
    if (view.from !== '') params.set('from', view.from);
    if (view.to !== '') params.set('to', view.to);
    params.set('granularity', view.granularity);
  }
  return `?${params.toString()}`;
}

/** The query string of the figures call of a custom range. */
export function customQuery(view: Extract<AdminView, { kind: 'custom' }>): string {
  const params = new URLSearchParams();
  if (view.from !== '') params.set('from', view.from);
  if (view.to !== '') params.set('to', view.to);
  params.set('granularity', view.granularity);
  return params.toString();
}

/** Whether a fragment is one of the tabs' own (`#stat_tab_…`), known or not. */
export function isTabFragment(hash: string): boolean {
  return hash.startsWith(FRAGMENT_PREFIX);
}
