import { describe, expect, it } from 'vitest';
import {
  formatStatsSearch,
  fragmentOfTab,
  panelIdOfTab,
  parseStatsSearch,
  tabOfFragment,
} from './statsState.js';

describe('statsState', () => {
  it('reads and writes the range and the granularity', () => {
    expect(parseStatsSearch('?range=7d&granularity=week')).toEqual({
      range: '7d',
      granularity: 'week',
    });
    expect(formatStatsSearch({ range: '7d', granularity: 'week' })).toBe(
      '?range=7d&granularity=week',
    );
    expect(formatStatsSearch({ range: '12m', granularity: undefined })).toBe('?range=12m');
  });

  it('round-trips every preset and granularity', () => {
    for (const range of ['24h', '7d', '30d', '12m', 'all'] as const) {
      for (const granularity of [undefined, 'day', 'week', 'month'] as const) {
        const state = { range, granularity };
        expect(parseStatsSearch(formatStatsSearch(state))).toEqual(state);
      }
    }
    expect(formatStatsSearch({ range: undefined, granularity: undefined })).toBe('');
  });

  it('treats unknown values as absent and does not carry a granularity without a range', () => {
    expect(parseStatsSearch('?range=custom&granularity=hour&from=2020-01-01')).toEqual({
      range: undefined,
      granularity: undefined,
    });
    expect(formatStatsSearch({ range: undefined, granularity: 'week' })).toBe('');
  });

  it('names the tab by its fragment and the panel by its id', () => {
    const tabs = ['traffic', 'locations', 'share'] as const;
    expect(fragmentOfTab('locations')).toBe('#stat_tab_locations');
    expect(panelIdOfTab('share')).toBe('stat_tab_share');
    expect(tabOfFragment('#stat_tab_locations', tabs)).toEqual({ tab: 'locations', known: true });
    expect(tabOfFragment('#stat_tab_traffic', tabs)).toEqual({ tab: 'traffic', known: true });
  });

  it('opens the first tab for an empty or unknown fragment and marks it unknown', () => {
    const tabs = ['traffic', 'locations', 'share'] as const;
    for (const hash of ['', '#', '#nope', '#stat_tab_', '#stat_tab_sources', '#stats', '#share']) {
      expect(tabOfFragment(hash, tabs), hash).toEqual({ tab: 'traffic', known: false });
    }
  });
});
