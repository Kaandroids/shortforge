import { existsSync, readFileSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

const root = fileURLToPath(new URL('../../', import.meta.url));
const read = (file: string) => readFileSync(resolve(root, file), 'utf8');

/** The rows of the first table of a Markdown file: the first column, the second and the third. */
function rowsOf(markdown: string): { call: string; replacement: string; differences: string }[] {
  const rows: { call: string; replacement: string; differences: string }[] = [];
  for (const line of markdown.split('\n')) {
    if (!line.startsWith('|') || /^\|[-| ]+\|$/.test(line)) continue;
    const cells = line
      .slice(1, -1)
      .split(/(?<!\\)\|/)
      .map((cell) => cell.trim());
    if (cells.length === 3) {
      rows.push({ call: cells[0] ?? '', replacement: cells[1] ?? '', differences: cells[2] ?? '' });
    }
  }
  return rows.slice(1);
}

describe('the YOURLS mapping document', () => {
  const mapping = read('docs/yourls-api-mapping.md');
  const rows = rowsOf(mapping);

  it.each([
    ['shorturl', 'POST /api/v1/links'],
    ['expand', 'GET /api/v1/links/expand'],
    ['url-stats', 'GET /api/v1/links/{id}/stats'],
    ['stats', 'GET /api/v1/links?'],
    ['db-stats', 'GET /api/v1/stats'],
    ['version', 'GET /healthz'],
    ['signature', 'Authorization: Bearer'],
    ['format', 'none'],
    ['Plugin actions', 'none'],
  ])('has a row for %s that names its replacement', (call, replacement) => {
    const found = rows.filter((row) => row.call.includes(call));
    expect(found.length, call).toBeGreaterThan(0);
    expect(
      found.some((row) => row.replacement.includes(replacement)),
      `${call} -> ${replacement}`,
    ).toBe(true);
    for (const row of found) expect(row.differences.length).toBeGreaterThan(0);
  });

  it('has exactly the nine rows of the mapping and no empty cell', () => {
    expect(rows).toHaveLength(9);
    for (const row of rows) {
      expect(row.call).not.toBe('');
      expect(row.replacement).not.toBe('');
    }
  });

  it('opens with the introduction, then the table, then the link to the OpenAPI document', () => {
    expect(mapping.indexOf('Authorization: Bearer sf_...')).toBeLessThan(
      mapping.indexOf('| YOURLS call |'),
    );
    expect(mapping.indexOf('| YOURLS call |')).toBeLessThan(
      mapping.indexOf('/api/v1/openapi.json'),
    );
    expect(mapping).toContain('Account screen');
  });

  it('links only to files that exist', () => {
    const links = [...mapping.matchAll(/\]\(([^)#]+)(#[^)]*)?\)/g)].map((match) => match[1] ?? '');
    for (const link of links.filter((target) => !/^[a-z]+:/.test(target))) {
      expect(existsSync(resolve(root, dirname('docs/yourls-api-mapping.md'), link)), link).toBe(
        true,
      );
    }
  });

  it('is linked from the README, from the API section and from the documentation list', () => {
    const readme = read('README.md');
    const links = readme.split('docs/yourls-api-mapping.md').length - 1;
    expect(links).toBeGreaterThanOrEqual(2);
    const api = readme.slice(readme.indexOf('### API'), readme.indexOf('### Short links'));
    expect(api).toContain('(docs/yourls-api-mapping.md)');
  });
});
