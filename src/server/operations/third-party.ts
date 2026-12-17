import { readFileSync } from 'node:fs';
import { z } from 'zod';
import { componentSchema, type Component } from '../../shared/site.js';

/** The list `GET /about` serves, written at image build to `dist/third-party.json`. */
export const thirdPartySchema = z.array(componentSchema);

/** The file next to `dist/server` in the image. Development and tests have no such file. */
export const thirdPartyFile = new URL('../../third-party.json', import.meta.url);

/**
 * Reads and validates the list. A missing file gives `[]`; an invalid one gives `[]` and calls
 * `onInvalid` once, so the caller can log it.
 */
export function readThirdParty(
  file: URL = thirdPartyFile,
  onInvalid: (reason: string) => void = () => undefined,
): Component[] {
  let text: string;
  try {
    text = readFileSync(file, 'utf8');
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === 'ENOENT') return [];
    onInvalid('unreadable');
    return [];
  }
  let json: unknown;
  try {
    json = JSON.parse(text);
  } catch {
    onInvalid('not JSON');
    return [];
  }
  const parsed = thirdPartySchema.safeParse(json);
  if (!parsed.success) {
    onInvalid('wrong shape');
    return [];
  }
  return parsed.data;
}

const packageSchema = z.object({
  name: z.string(),
  versions: z.array(z.string()),
  license: z.string().optional(),
  homepage: z.string().optional(),
});

const licencesSchema = z.record(z.string(), z.array(packageSchema));

/** The package page, for a package that gives no usable homepage. */
function npmPage(name: string): string {
  return `https://www.npmjs.com/package/${name}`;
}

function homepageOf(homepage: string | undefined, name: string): string {
  const parsed = z.url({ protocol: /^https?$/ }).safeParse(homepage);
  return parsed.success ? parsed.data : npmPage(name);
}

/** The DB-IP country database as a list entry; `date` marks it for the About screen. */
export function countryDbComponent(month: string): Component {
  return {
    name: 'DB-IP IP to Country Lite',
    version: month,
    licence: 'CC BY 4.0',
    url: 'https://db-ip.com',
    date: month,
  };
}

/**
 * Turns the output of `pnpm licenses list --prod --json` (packages grouped by licence) into one
 * entry per package and version, sorted by name and then version, with the `extra` entries (the
 * geolocation database) among them. Throws for any other shape.
 */
export function toThirdParty(licencesJson: unknown, extra: readonly Component[] = []): Component[] {
  const groups = licencesSchema.parse(licencesJson);
  const entries: Component[] = [...extra];
  for (const [group, packages] of Object.entries(groups)) {
    for (const pkg of packages) {
      for (const version of pkg.versions) {
        entries.push({
          name: pkg.name,
          version,
          licence: pkg.license ?? group,
          url: homepageOf(pkg.homepage, pkg.name),
        });
      }
    }
  }
  return entries.sort(
    (a, b) =>
      a.name.localeCompare(b.name, 'en') ||
      a.version.localeCompare(b.version, 'en', { numeric: true }),
  );
}
