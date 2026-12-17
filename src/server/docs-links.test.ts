import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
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

/** The documents whose links are checked: the top-level ones and docs/, docs/architecture/, docs/adr/. */
function documents(): string[] {
  const inFolder = (folder: string) =>
    readdirSync(resolve(root, folder))
      .filter((file) => file.endsWith('.md'))
      .map((file) => join(folder, file));
  return [
    'README.md',
    'CONTRIBUTING.md',
    'SECURITY.md',
    ...inFolder('docs'),
    ...inFolder('docs/architecture'),
    ...inFolder('docs/adr'),
  ];
}

/** Markdown without its fenced code blocks and inline code, where a link is only text. */
function prose(markdown: string): string {
  return markdown.replace(/^(```|~~~)[\s\S]*?^\1/gm, '').replace(/`[^`\n]*`/g, '');
}

/** GitHub's anchor of a heading: lower case, punctuation removed, spaces as hyphens. */
function slug(heading: string): string {
  return heading
    .replace(/`/g, '')
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
    .trim()
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s_-]/gu, '')
    .replace(/\s/g, '-');
}

/** The anchors of a Markdown file, with GitHub's -1, -2 suffixes for repeated headings. */
function anchorsOf(markdown: string): Set<string> {
  const anchors = new Set<string>();
  const seen = new Map<string, number>();
  const withoutCode = markdown.replace(/^(```|~~~)[\s\S]*?^\1/gm, '');
  for (const match of withoutCode.matchAll(/^#{1,6}\s+(.+?)\s*#*\s*$/gm)) {
    const base = slug(match[1] ?? '');
    const count = seen.get(base) ?? 0;
    seen.set(base, count + 1);
    anchors.add(count === 0 ? base : `${base}-${count}`);
  }
  return anchors;
}

/** The targets of the inline links and images of a file, without external ones. */
function relativeLinks(markdown: string): string[] {
  const targets = [
    ...prose(markdown).matchAll(/!?\[[^\]]*\]\(<?([^)\s>]+)>?(?:\s+"[^"]*")?\)/g),
  ].map((match) => match[1] ?? '');
  return targets.filter((target) => !/^[a-z][a-z0-9+.-]*:/i.test(target));
}

describe('the links of the documentation', () => {
  it.each(documents())('%s links only to files and anchors that exist', (file) => {
    const markdown = read(file);
    const broken: string[] = [];
    for (const target of relativeLinks(markdown)) {
      const [path = '', anchor] = target.split('#');
      const resolved = path === '' ? resolve(root, file) : resolve(root, dirname(file), path);
      if (!existsSync(resolved)) {
        broken.push(target);
        continue;
      }
      if (anchor === undefined || anchor === '') continue;
      if (!resolved.endsWith('.md') || statSync(resolved).isDirectory()) {
        broken.push(target);
        continue;
      }
      if (!anchorsOf(readFileSync(resolved, 'utf8')).has(decodeURIComponent(anchor))) {
        broken.push(target);
      }
    }
    expect(broken).toEqual([]);
  });

  it('finds the anchors GitHub makes', () => {
    expect([...anchorsOf('# A b\n## `x-y` and Z?\n## A b\n```\n# not a heading\n```\n')]).toEqual([
      'a-b',
      'x-y-and-z',
      'a-b-1',
    ]);
    expect(slug('Privacy and GDPR')).toBe('privacy-and-gdpr');
    expect(slug('Upgrade and rollback')).toBe('upgrade-and-rollback');
  });

  it('reports a link to a missing anchor', () => {
    expect(anchorsOf(read('README.md')).has('moving-from-yourls')).toBe(true);
    expect(anchorsOf(read('README.md')).has('moving-to-yourls')).toBe(false);
  });

  it('links the README to the mapping document and to the "Moving from YOURLS" section', () => {
    const links = relativeLinks(read('README.md'));
    expect(links).toContain('docs/yourls-api-mapping.md');
    expect(links).toContain('#moving-from-yourls');
    expect(anchorsOf(read('README.md'))).toContain('moving-from-yourls');
  });
});
