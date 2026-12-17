import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it, vi } from 'vitest';
import { countryDbComponent, readThirdParty, toThirdParty } from './third-party.js';

// The shape of `pnpm licenses list --prod --json`: packages grouped by licence.
const pnpmOutput = {
  MIT: [
    {
      name: 'zod',
      versions: ['4.6.7'],
      paths: ['/x/zod'],
      license: 'MIT',
      author: 'a',
      homepage: 'https://zod.dev',
      description: 'd',
    },
    {
      name: '@fastify/cookie',
      versions: ['11.1.5'],
      paths: ['/x/cookie'],
      license: 'MIT',
      homepage: 'https://github.com/fastify/fastify-cookie#readme',
    },
    { name: 'no-home', versions: ['1.0.0'], license: 'MIT' },
    { name: 'bad-home', versions: ['1.0.0'], license: 'MIT', homepage: 'javascript:alert(1)' },
  ],
  'Apache-2.0': [
    {
      name: 'drizzle-orm',
      versions: ['0.45.4'],
      license: 'Apache-2.0',
      homepage: 'https://orm.drizzle.team',
    },
  ],
  '(MIT OR CC0-1.0)': [
    {
      name: 'fast-uri',
      versions: ['4.2.4', '3.1.9'],
      license: '(MIT OR CC0-1.0)',
      homepage: 'https://github.com/fastify/fast-uri',
    },
  ],
};

describe('toThirdParty', () => {
  const result = toThirdParty(pnpmOutput);

  it('makes one entry per package and version, sorted by name and then version', () => {
    expect(result.map((entry) => `${entry.name}@${entry.version}`)).toEqual([
      '@fastify/cookie@11.1.5',
      'bad-home@1.0.0',
      'drizzle-orm@0.45.4',
      'fast-uri@3.1.9',
      'fast-uri@4.2.4',
      'no-home@1.0.0',
      'zod@4.6.7',
    ]);
  });

  it('keeps the licence and the homepage', () => {
    expect(result.find((entry) => entry.name === 'drizzle-orm')).toEqual({
      name: 'drizzle-orm',
      version: '0.45.4',
      licence: 'Apache-2.0',
      url: 'https://orm.drizzle.team',
    });
  });

  it('falls back to the npm page for a missing or non-http homepage', () => {
    for (const name of ['no-home', 'bad-home']) {
      expect(result.find((entry) => entry.name === name)?.url).toBe(
        `https://www.npmjs.com/package/${name}`,
      );
    }
  });

  it('refuses another shape', () => {
    expect(() => toThirdParty([])).toThrow();
    expect(() => toThirdParty({ MIT: 'x' })).toThrow();
  });

  it('gives nothing for no packages', () => {
    expect(toThirdParty({})).toEqual([]);
  });

  it('puts the DB-IP entry, with its release month as date, among the sorted packages', () => {
    const list = toThirdParty(pnpmOutput, [countryDbComponent('2026-12')]);
    expect(list.map((entry) => entry.name)).toContain('DB-IP IP to Country Lite');
    expect(list.find((entry) => entry.date !== undefined)).toEqual({
      name: 'DB-IP IP to Country Lite',
      version: '2026-12',
      licence: 'CC BY 4.0',
      url: 'https://db-ip.com',
      date: '2026-12',
    });
    expect(list.filter((entry) => entry.date !== undefined)).toHaveLength(1);
    expect(list.map((entry) => entry.name)).toEqual(
      [...list.map((entry) => entry.name)].sort((a, b) => a.localeCompare(b, 'en')),
    );
  });
});

describe('readThirdParty', () => {
  const dir = mkdtempSync(join(tmpdir(), 'sf-tp-'));
  afterAll(() => {
    rmSync(dir, { recursive: true, force: true });
  });
  const file = (name: string, content: string): URL => {
    const path = join(dir, name);
    writeFileSync(path, content);
    return new URL(`file://${path}`);
  };

  it('reads a valid file', () => {
    const entries = toThirdParty(pnpmOutput);
    expect(readThirdParty(file('ok.json', JSON.stringify(entries)))).toEqual(entries);
  });

  it('gives [] for a missing file without reporting it', () => {
    const onInvalid = vi.fn();
    expect(readThirdParty(new URL('file:///no/such/file.json'), onInvalid)).toEqual([]);
    expect(onInvalid).not.toHaveBeenCalled();
  });

  it('gives [] and reports a file that is not JSON or has the wrong shape', () => {
    const onInvalid = vi.fn();
    expect(readThirdParty(file('bad.json', '{'), onInvalid)).toEqual([]);
    expect(readThirdParty(file('shape.json', '[{"name":"x"}]'), onInvalid)).toEqual([]);
    expect(
      readThirdParty(
        file(
          'url.json',
          '[{"name":"x","version":"1","licence":"MIT","url":"javascript:alert(1)"}]',
        ),
        onInvalid,
      ),
    ).toEqual([]);
    expect(onInvalid).toHaveBeenCalledTimes(3);
  });
});
