import { readFileSync } from 'node:fs';

const packageJsonUrl = new URL('../../../package.json', import.meta.url);

/** The version from package.json (the same relative path from src/ and from dist/). */
export function readVersion(): string {
  const parsed: unknown = JSON.parse(readFileSync(packageJsonUrl, 'utf8'));
  if (
    typeof parsed === 'object' &&
    parsed !== null &&
    'version' in parsed &&
    typeof parsed.version === 'string'
  ) {
    return parsed.version;
  }
  throw new Error('package.json has no version');
}
