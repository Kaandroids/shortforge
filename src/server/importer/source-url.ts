import { isAbsolute } from 'node:path';
import { isIP } from 'node:net';
import { t } from '../../shared/strings.js';
import { printable } from './mapping.js';

export type SslMode = 'required' | 'verify';

/** Where and how to reach the YOURLS database. It never holds the password. */
export interface SourceTarget {
  user: string;
  host: string;
  port: number;
  database: string;
  ssl?: { mode: SslMode; ca?: string };
}

export type SourceUrlResult =
  { ok: true; target: SourceTarget; warnings: string[] } | { ok: false; message: string };

const invalid = (rule: string): SourceUrlResult => ({
  ok: false,
  message: t('importer.urlInvalid', { rule }),
});

function decode(text: string): string | undefined {
  try {
    return decodeURIComponent(text);
  } catch {
    return undefined;
  }
}

/** Whether a password is written in the user information of the URL, even an empty one. */
export function urlHasPassword(raw: string): boolean {
  // The URL parser ignores tabs, line breaks and surrounding control characters: so does this.
  // eslint-disable-next-line no-control-regex
  const cleaned = raw.replace(/[\s\u0000-\u001f\u007f]/g, '');
  const authority = /^[A-Za-z][A-Za-z0-9+.-]*:\/\/([^/?#]*)/.exec(cleaned)?.[1];
  if (authority === undefined) return false;
  const at = authority.lastIndexOf('@');
  return at >= 0 && authority.slice(0, at).includes(':');
}

function isPrivateV4(host: string): boolean {
  const [a = 0, b = 0] = host.split('.').map(Number);
  return (
    a === 10 ||
    a === 127 ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 168) ||
    (a === 169 && b === 254)
  );
}

function isPrivateV6(host: string): boolean {
  // The URL parser writes every form of an address in one way: lower case, `::` compressed and a
  // mapped IPv4 address in hex (`::ffff:10.0.0.5` and `::ffff:a00:5` both become the latter).
  let canonical: string;
  try {
    canonical = new URL(`http://[${host.split('%')[0] ?? ''}]/`).hostname.slice(1, -1);
  } catch {
    return false;
  }
  if (canonical === '::1') return true;
  const mapped = /^::ffff:([0-9a-f]{1,4}):([0-9a-f]{1,4})$/.exec(canonical);
  if (mapped !== null) {
    const high = parseInt(mapped[1] ?? '0', 16);
    const low = parseInt(mapped[2] ?? '0', 16);
    return isPrivateV4(`${high >> 8}.${high & 255}.${low >> 8}.${low & 255}`);
  }
  return /^f[cd][0-9a-f]{2}:/.test(canonical) || /^fe[89ab][0-9a-f]:/.test(canonical);
}

/**
 * Whether an IP address is on this machine or a private network: IPv4 loopback, the private
 * ranges and link-local; IPv6 loopback, unique local (`fc00::/7`), link-local and mapped IPv4 of
 * those. Anything that is not an IP address answers false.
 */
export function isLocalAddress(address: string): boolean {
  const family = isIP(address);
  if (family === 4) return isPrivateV4(address);
  if (family === 6) return isPrivateV6(address);
  return false;
}

/**
 * Whether the host, as written, may be a local one: a loopback or private address, a name without
 * a dot (a Docker service), `localhost` or `host.docker.internal`. A name is only a candidate:
 * the source resolves it before connecting and treats it as local only when every address it
 * resolves to is local (`isLocalAddress`), because a name without a dot can also reach a remote
 * machine through the resolver's search domains.
 */
export function mayBeLocalHost(host: string): boolean {
  if (isIP(host) !== 0) return isLocalAddress(host);
  return host === 'localhost' || host === 'host.docker.internal' || !host.includes('.');
}

/**
 * Checks `mysql://USER@HOST[:PORT]/DATABASE[?ssl=required|verify[&ssl-ca=PATH]]`. Nothing of the
 * input appears in a message: the rules are fixed texts.
 */
export function parseSourceUrl(raw: string): SourceUrlResult {
  if (urlHasPassword(raw)) return { ok: false, message: t('importer.urlPassword') };
  let url: URL;
  try {
    url = new URL(raw);
  } catch {
    return invalid(t('importer.rule.shape'));
  }
  if (
    (url.protocol !== 'mysql:' && url.protocol !== 'mariadb:') ||
    url.username === '' ||
    url.hostname === '' ||
    url.hash !== '' ||
    url.port === '0'
  ) {
    return invalid(t('importer.rule.shape'));
  }
  if (url.password !== '') return { ok: false, message: t('importer.urlPassword') };
  const segments = url.pathname.split('/');
  if (segments.length > 2) return invalid(t('importer.rule.shape'));
  if (segments[1] === undefined || segments[1] === '') {
    return invalid(t('importer.rule.noDatabase'));
  }
  const user = decode(url.username);
  const database = decode(segments[1] ?? '');
  if (user === undefined || user === '' || database === undefined || database === '') {
    return invalid(t('importer.rule.shape'));
  }
  const port = url.port === '' ? 3306 : Number(url.port);

  const params = new Map<string, string[]>();
  for (const [name, value] of url.searchParams)
    params.set(name, [...(params.get(name) ?? []), value]);
  for (const name of params.keys()) {
    if (name !== 'ssl' && name !== 'ssl-ca') {
      return invalid(t('importer.rule.unknownParameter', { name: printable(name, 40) }));
    }
  }
  const sslValues = params.get('ssl');
  const caValues = params.get('ssl-ca');
  let mode: SslMode | undefined;
  if (sslValues !== undefined) {
    const [value] = sslValues;
    if (sslValues.length !== 1 || (value !== 'required' && value !== 'verify')) {
      return invalid(t('importer.rule.ssl'));
    }
    mode = value;
  }
  let ca: string | undefined;
  if (caValues !== undefined) {
    const [value] = caValues;
    if (mode !== 'verify' || caValues.length !== 1 || value === undefined || !isAbsolute(value)) {
      return invalid(t('importer.rule.sslCa'));
    }
    ca = value;
  }

  const host = url.hostname.replace(/^\[(.*)\]$/, '$1');
  const warnings: string[] = [];
  if (mode === 'required') {
    if (!mayBeLocalHost(host)) {
      const kind = isIP(host) === 0 ? t('importer.hostKind.name') : t('importer.hostKind.address');
      return { ok: false, message: t('importer.sslRequiredRemote', { kind }) };
    }
    warnings.push(t('importer.sslRequiredWarning'));
  }
  const target: SourceTarget = {
    user,
    host,
    port,
    database,
    ...(mode === undefined ? {} : { ssl: { mode, ...(ca === undefined ? {} : { ca }) } }),
  };
  return { ok: true, target, warnings };
}
