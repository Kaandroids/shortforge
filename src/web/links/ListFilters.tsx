import { Button, Group, Select, TextInput } from '@mantine/core';
import { useState, type FormEvent } from 'react';
import { t, type StringKey } from '../../shared/strings.js';
import { defaultOrder, type ListState } from './listState.js';

const FIELDS = ['all', 'keyword', 'url', 'title'] as const;
const CLICK_OPS = ['any', 'gt', 'lt'] as const;
const DATE_OPS = ['any', 'before', 'after', 'between'] as const;
const SORTS = ['createdAt', 'keyword', 'url', 'title', 'clicks'] as const;
const ORDERS = ['asc', 'desc'] as const;

function options(values: readonly string[], key: (value: string) => StringKey) {
  return values.map((value) => ({ value, label: t(key(value)) }));
}

const fieldOptions = options(FIELDS, (v) => `web.links.field.${v}` as StringKey);
const clicksOpOptions = options(CLICK_OPS, (v) => `web.links.clicksOp.${v}` as StringKey);
const dateOpOptions = options(DATE_OPS, (v) => `web.links.dateOp.${v}` as StringKey);
const sortOptions = options(SORTS, (v) => `web.links.sort.${v}` as StringKey);
const orderOptions = options(ORDERS, (v) => `web.links.order.${v}` as StringKey);

/**
 * The search and filter form. It keeps a draft of its own and writes the address on Search or
 * Enter, so a half-typed filter does not reload the list. The page gives it a new `key` whenever
 * the address changes, so the draft always starts from what the address says. `errors` holds the
 * server's message for each field it refused.
 */
export function ListFilters({
  state,
  errors,
  onApply,
  onClear,
}: {
  state: ListState;
  errors: Record<string, string>;
  onApply: (draft: ListState) => void;
  onClear: () => void;
}) {
  const [draft, setDraft] = useState(state);
  const set = (changes: Partial<ListState>) => {
    setDraft((current) => ({ ...current, ...changes }));
  };
  const sort = draft.sort === '' ? 'createdAt' : draft.sort;

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    onApply(draft);
  }

  return (
    <form aria-label={t('web.links.filters')} onSubmit={submit} noValidate>
      <Group gap="sm" align="flex-start">
        <TextInput
          label={t('web.links.search')}
          name="q"
          value={draft.q}
          onChange={(event) => {
            set({ q: event.currentTarget.value });
          }}
          error={errors['q']}
          w={200}
        />
        <Select
          label={t('web.links.searchIn')}
          data={fieldOptions}
          value={draft.field === '' ? 'all' : draft.field}
          onChange={(value) => {
            set({ field: value ?? '' });
          }}
          allowDeselect={false}
          error={errors['field']}
          w={150}
        />
        <Select
          label={t('web.links.clicks')}
          data={clicksOpOptions}
          value={draft.clicksOp === '' ? 'any' : draft.clicksOp}
          onChange={(value) => {
            set({ clicksOp: value === null || value === 'any' ? '' : value });
          }}
          allowDeselect={false}
          error={errors['clicksOp']}
          w={140}
        />
        <TextInput
          aria-label={t('web.links.clicksNumber')}
          mt={25}
          name="clicks"
          inputMode="numeric"
          value={draft.clicks}
          onChange={(event) => {
            set({ clicks: event.currentTarget.value });
          }}
          error={errors['clicks']}
          w={110}
        />
        <Select
          label={t('web.links.created')}
          data={dateOpOptions}
          value={draft.dateOp === '' ? 'any' : draft.dateOp}
          onChange={(value) => {
            set({ dateOp: value === null || value === 'any' ? '' : value });
          }}
          allowDeselect={false}
          error={errors['dateOp']}
          w={140}
        />
        <TextInput
          type="date"
          label={t('web.links.dateFrom')}
          name="dateFrom"
          value={draft.dateFrom}
          onChange={(event) => {
            set({ dateFrom: event.currentTarget.value });
          }}
          error={errors['dateFrom']}
          w={160}
        />
        <TextInput
          type="date"
          label={t('web.links.dateTo')}
          name="dateTo"
          value={draft.dateTo}
          onChange={(event) => {
            set({ dateTo: event.currentTarget.value });
          }}
          error={errors['dateTo']}
          w={160}
        />
        <Select
          label={t('web.links.sortBy')}
          data={sortOptions}
          value={sort}
          onChange={(value) => {
            set({ sort: value ?? '' });
          }}
          allowDeselect={false}
          error={errors['sort']}
          w={140}
        />
        <Select
          label={t('web.links.order')}
          data={orderOptions}
          value={draft.order === '' ? defaultOrder(sort) : draft.order}
          onChange={(value) => {
            set({ order: value ?? '' });
          }}
          allowDeselect={false}
          error={errors['order']}
          w={140}
        />
        <Group gap="xs" mt={25}>
          <Button type="submit">{t('web.links.searchButton')}</Button>
          <Button variant="default" onClick={onClear}>
            {t('web.links.clear')}
          </Button>
        </Group>
      </Group>
    </form>
  );
}
