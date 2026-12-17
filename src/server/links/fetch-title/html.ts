import { decodeHTML } from 'entities';
import { cleanTitle } from '../../../shared/links.js';

// Charset detection and title extraction. Nothing here runs a regular expression over the page:
// every search is an `indexOf` or a loop, so the time grows with the size of the input.

const SNIFF_BYTES = 1024;
const MAX_RAW_TITLE = 4096;
const MAX_TITLE_CODE_POINTS = 1000;

/** The `charset` parameter of a `Content-Type` value, or `undefined`. */
function headerCharset(contentType: string): string | undefined {
  const lower = contentType.toLowerCase();
  const at = lower.indexOf('charset');
  if (at < 0) return undefined;
  return charsetValue(contentType, at + 'charset'.length);
}

/** Reads `= value` from `at`: optional space, `=`, optional space, an optionally quoted token. */
function charsetValue(text: string, from: number): string | undefined {
  let i = from;
  while (text[i] === ' ' || text[i] === '\t') i++;
  if (text[i] !== '=') return undefined;
  i++;
  while (text[i] === ' ' || text[i] === '\t') i++;
  const quote = text[i] === '"' || text[i] === "'" ? text[i] : undefined;
  if (quote !== undefined) i++;
  let end = i;
  while (end < text.length) {
    const c = text[end] ?? '';
    if (quote !== undefined ? c === quote : /[\s;"'>/]/.test(c)) break;
    end++;
  }
  const value = text.slice(i, end).trim();
  return value === '' ? undefined : value;
}

/** The charset a `<meta>` element in the first bytes names, the bytes read as Latin-1. */
function metaCharset(bytes: Uint8Array): string | undefined {
  const head = new TextDecoder('latin1').decode(bytes.subarray(0, SNIFF_BYTES));
  const lower = head.toLowerCase();
  let from = 0;
  for (;;) {
    const open = lower.indexOf('<meta', from);
    if (open < 0) return undefined;
    const close = lower.indexOf('>', open);
    const tag = close < 0 ? head.slice(open) : head.slice(open, close);
    const lowerTag = tag.toLowerCase();
    let at = lowerTag.indexOf('charset');
    while (at >= 0) {
      const value = charsetValue(tag, at + 'charset'.length);
      if (value !== undefined) return value;
      at = lowerTag.indexOf('charset', at + 1);
    }
    if (close < 0) return undefined;
    from = close;
  }
}

function usable(label: string): string | undefined {
  try {
    return new TextDecoder(label).encoding;
  } catch {
    return undefined;
  }
}

/**
 * The encoding to decode a page with: the `Content-Type` charset, else a byte-order mark, else a
 * `<meta>` in the first 1,024 bytes (a UTF-16 label there means UTF-8, as the HTML standard says),
 * else UTF-8. An unknown label is skipped.
 */
export function detectCharset(bytes: Uint8Array, contentType: string): string {
  const fromHeader = headerCharset(contentType);
  const header = fromHeader === undefined ? undefined : usable(fromHeader);
  if (header !== undefined) return header;
  if (bytes[0] === 0xef && bytes[1] === 0xbb && bytes[2] === 0xbf) return 'utf-8';
  if (bytes[0] === 0xff && bytes[1] === 0xfe) return 'utf-16le';
  if (bytes[0] === 0xfe && bytes[1] === 0xff) return 'utf-16be';
  const fromMeta = metaCharset(bytes);
  const meta = fromMeta === undefined ? undefined : usable(fromMeta);
  if (meta === undefined) return 'utf-8';
  return meta.startsWith('utf-16') ? 'utf-8' : meta;
}

/** Where `word` (lower case, without the `<`) follows the next `<` at or after `from`, any case. */
function indexOfTag(text: string, word: string, from: number, slash: boolean): number {
  const lead = slash ? '</' : '<';
  const need = word.length;
  let at = text.indexOf('<', from);
  while (at >= 0) {
    const start = at + lead.length;
    const matches =
      (slash ? text[at + 1] === '/' : true) &&
      text.slice(start, start + need).toLowerCase() === word;
    if (matches) {
      const next = text[start + need];
      if (slash || next === undefined || next === '>' || next === '/' || /\s/.test(next)) return at;
    }
    at = text.indexOf('<', at + 1);
  }
  return -1;
}

function cutCodePoints(text: string, max: number): string {
  if (text.length <= max) return text;
  return Array.from(text).slice(0, max).join('');
}

/** The cleaned title of a page, or `null`: no `<title>`, no closing tag, or nothing left. */
export function extractTitle(bytes: Uint8Array, contentType: string): string | null {
  const text = new TextDecoder(detectCharset(bytes, contentType)).decode(bytes);
  const open = indexOfTag(text, 'title', 0, false);
  if (open < 0) return null;
  const end = text.indexOf('>', open);
  if (end < 0) return null;
  const close = indexOfTag(text, 'title', end + 1, true);
  if (close < 0) return null;
  let raw = text.slice(end + 1, Math.min(close, end + 1 + MAX_RAW_TITLE));
  const last = raw.charCodeAt(raw.length - 1);
  if (raw.length === MAX_RAW_TITLE && last >= 0xd800 && last <= 0xdbff) raw = raw.slice(0, -1);
  const title = cutCodePoints(cleanTitle(decodeHTML(raw)), MAX_TITLE_CODE_POINTS);
  return title === '' ? null : title;
}
