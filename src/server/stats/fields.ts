import { isIP } from 'node:net';
import Bowser from 'bowser';
import { isbot } from 'isbot';
import {
  BROWSERS,
  MAX_REFERRER_HOST_LENGTH,
  OPERATING_SYSTEMS,
  type ClickFields,
} from '../../shared/stats.js';
import { normaliseAddress } from '../operations/index.js';
import type { CountryLookup } from './country-db.js';

/** The part of a Referer header that is read; a longer one is cut. */
const MAX_REFERRER_LENGTH = 2048;
/** The part of a User-Agent header that Bowser and isbot see; a longer one is cut. */
const MAX_USER_AGENT_LENGTH = 512;

const none: ClickFields = {
  country: null,
  referrerHost: null,
  browser: null,
  os: null,
  device: null,
};

export type Header = string | readonly string[] | undefined;

export interface FieldDeriverDeps {
  countries: CountryLookup;
  /** `config.publicUrl`: a referrer on its host counts as direct. */
  publicUrl: string;
}

/** A host written in one form: lower case, brackets of an IPv6 literal kept, no trailing dot. */
function cleanHost(hostname: string): string {
  return hostname.toLowerCase().replace(/\.+$/, '');
}

function firstValue(header: Header): string | undefined {
  const value = typeof header === 'string' ? header : header?.[0];
  return value === undefined || value === '' ? undefined : value;
}

function countryOf(countries: CountryLookup, ip: string | undefined): string | null {
  const address = normaliseAddress(ip);
  if (address === 'unknown') return null;
  try {
    const code = countries.country(address);
    return code !== null && /^[A-Z]{2}$/.test(code) ? code : null;
  } catch {
    return null;
  }
}

/** Names of a private network: a single label, or a suffix that only a local network resolves. */
const PRIVATE_SUFFIXES = ['.local', '.internal', '.lan', '.home.arpa'];
function isPrivateName(host: string): boolean {
  return !host.includes('.') || PRIVATE_SUFFIXES.some((suffix) => host.endsWith(suffix));
}

function referrerHostOf(referrer: Header, ownHost: string): string | null {
  const value = firstValue(referrer);
  if (value === undefined) return null;
  let url: URL;
  try {
    url = new URL(value.slice(0, MAX_REFERRER_LENGTH));
  } catch {
    return null;
  }
  if (url.protocol !== 'http:' && url.protocol !== 'https:') return null;
  const host = cleanHost(url.hostname);
  if (host === '' || host.length > MAX_REFERRER_HOST_LENGTH) return null;
  // An address as a referrer may be a visitor's own machine: it counts as direct, never stored.
  if (isIP(host.replace(/^\[|\]$/g, '')) !== 0) return null;
  if (isPrivateName(host)) return null;
  return host === ownHost ? null : host;
}

function pick<T extends string>(list: readonly T[], name: string | undefined): T {
  return list.find((entry) => entry === name) ?? ('Other' as T);
}

function agentFields(userAgent: Header): Pick<ClickFields, 'browser' | 'os' | 'device'> {
  const value = firstValue(userAgent);
  if (value === undefined) return { browser: null, os: null, device: null };
  // One cut string is what both libraries see.
  const cut = value.slice(0, MAX_USER_AGENT_LENGTH);
  const parsed = Bowser.parse(cut);
  const type = parsed.platform.type;
  const device = isbot(cut)
    ? 'bot'
    : type === 'desktop' || type === 'mobile' || type === 'tablet'
      ? type
      : 'other';
  return {
    browser: pick(BROWSERS, parsed.browser.name),
    os: pick(OPERATING_SYSTEMS, parsed.os.name),
    device,
  };
}

/**
 * Builds `deriveClickFields`: the five coarse fields of a click. It never throws, and nothing it
 * receives is stored, logged or kept after it returns. Only the families of the fixed lists reach
 * the result, so no free text of a user agent does.
 */
export function createFieldDeriver(deps: FieldDeriverDeps) {
  const ownHost = cleanHost(new URL(deps.publicUrl).hostname);
  return function deriveClickFields(
    ip: string | undefined,
    userAgent: Header,
    referrer: Header,
  ): ClickFields {
    try {
      return {
        country: countryOf(deps.countries, ip),
        referrerHost: referrerHostOf(referrer, ownHost),
        ...agentFields(userAgent),
      };
    } catch {
      return { ...none };
    }
  };
}
