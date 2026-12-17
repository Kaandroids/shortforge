/**
 * The state of the link list, kept in the address: one string per parameter of `GET /links`, under
 * the API's own names. A value the server will refuse stays as typed, so that the server's field
 * error can be shown beside its field.
 */
export const LIST_KEYS = [
  'q',
  'field',
  'clicksOp',
  'clicks',
  'dateOp',
  'dateFrom',
  'dateTo',
  'sort',
  'order',
  'page',
  'pageSize',
] as const;

export type ListKey = (typeof LIST_KEYS)[number];
export type ListState = Record<ListKey, string>;

export const PAGE_SIZES = [10, 25, 50, 100] as const;
export const DEFAULT_PAGE_SIZE = 25;

export const EMPTY_STATE: ListState = {
  q: '',
  field: '',
  clicksOp: '',
  clicks: '',
  dateOp: '',
  dateFrom: '',
  dateTo: '',
  sort: '',
  order: '',
  page: '',
  pageSize: '',
};

/** The list state of an address. Unknown parameters are dropped; the first of a repeat counts. */
export function parseListState(params: URLSearchParams): ListState {
  const state = { ...EMPTY_STATE };
  for (const key of LIST_KEYS) state[key] = params.get(key) ?? '';
  return state;
}

/** Descending for the newest and the most clicked, ascending for the text columns. */
export function defaultOrder(sort: string): 'asc' | 'desc' {
  return sort === 'createdAt' || sort === 'clicks' ? 'desc' : 'asc';
}

/** The sort column and order that apply, with the defaults filled in. */
export function effectiveSort(state: ListState): { sort: string; order: string } {
  const sort = state.sort === '' ? 'createdAt' : state.sort;
  return { sort, order: state.order === '' ? defaultOrder(sort) : state.order };
}

function isDefault(key: ListKey, value: string, state: ListState): boolean {
  switch (key) {
    case 'field':
      return value === 'all';
    case 'sort':
      return value === 'createdAt';
    case 'order':
      return value === defaultOrder(state.sort === '' ? 'createdAt' : state.sort);
    case 'page':
      return value === '1';
    case 'pageSize':
      return value === String(DEFAULT_PAGE_SIZE);
    default:
      return false;
  }
}

/**
 * The canonical query string of a state: the API's parameter names in a fixed order, without the
 * empty values and the defaults. The address, the query key and the request all use it.
 */
export function toSearch(state: ListState): string {
  const params = new URLSearchParams();
  for (const key of LIST_KEYS) {
    const value = state[key];
    if (value !== '' && !isDefault(key, value, state)) params.set(key, value);
  }
  return params.toString();
}

/** The state after a change. Anything but a change of page also goes back to the first page. */
export function withChange(state: ListState, changes: Partial<ListState>): ListState {
  const next = { ...state, ...changes };
  if (changes.page === undefined) next.page = '';
  return next;
}

/** Whether a search or a filter narrows the list, so that the matching clicks are worth showing. */
export function isFiltered(state: ListState): boolean {
  return (
    state.q !== '' ||
    state.clicksOp !== '' ||
    state.clicks !== '' ||
    state.dateOp !== '' ||
    state.dateFrom !== '' ||
    state.dateTo !== ''
  );
}
