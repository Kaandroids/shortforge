import { checkUrl, checkUrlForm, type LinkBody } from '../../shared/links.js';
import { t } from '../../shared/strings.js';
import { ApiError } from '../api/client.js';

export type LinkField = 'url' | 'keyword' | 'title';
export type LinkFieldErrors = Partial<Record<LinkField, string>>;

/** Adds `https://` to a URL typed without a scheme; anything that starts with a scheme is kept. A host with a port is not a scheme. */
export function withScheme(raw: string): string {
  const url = raw.trim();
  if (url === '') return url;
  // `scheme://` is a scheme. So is a word without a dot that is not followed by a digit
  // (`mailto:x`); `example.test:8080/x` and `localhost:3000` are a host and a port.
  return /^[a-z][a-z0-9+.-]*:\/\//i.test(url) || /^[a-z][a-z0-9+-]*:(?!\d)/i.test(url)
    ? url
    : `https://${url}`;
}

/**
 * Checks a URL typed into a form: the URL to send, or the message to show beside the field. The
 * check is the server's own (`checkUrl`), so the browser and the API agree.
 */
export function checkTypedUrl(
  raw: string,
  publicUrl: string | undefined,
): { ok: true; url: string } | { ok: false; message: string } {
  if (raw.trim() === '') return { ok: false, message: t('web.links.urlRequired') };
  const typed = withScheme(raw);
  const checked = publicUrl === undefined ? checkUrlForm(typed) : checkUrl(typed, publicUrl);
  if (!checked.ok) return { ok: false, message: t(checked.message) };
  return { ok: true, url: checked.url };
}

/** The body of `POST /links`: an empty keyword and an empty title are left out. */
export function createBody(input: { url: string; keyword: string; title: string }): {
  url: string;
  keyword?: string;
  title?: string;
} {
  const keyword = input.keyword.trim();
  const title = input.title.trim();
  return {
    url: input.url,
    ...(keyword === '' ? {} : { keyword }),
    ...(title === '' ? {} : { title }),
  };
}

/**
 * The body of `PATCH /links/{id}`: only the fields that differ from the stored link. An emptied
 * title is sent as `null`. Nothing changed gives `{}`.
 */
export function editBody(
  link: Pick<LinkBody, 'url' | 'keyword' | 'title'>,
  input: { url: string; keyword: string; title: string },
): { url?: string; keyword?: string; title?: string | null } {
  const body: { url?: string; keyword?: string; title?: string | null } = {};
  if (input.url !== link.url) body.url = input.url;
  if (input.keyword.trim() !== link.keyword) body.keyword = input.keyword.trim();
  const title = input.title.trim();
  if (title !== (link.title ?? '')) body.title = title === '' ? null : title;
  return body;
}

/** The field errors of a 400 or 409 answer, by form field; other fields are dropped. */
export function mapFieldErrors(error: ApiError): LinkFieldErrors {
  if (error.status !== 400 && error.status !== 409) return {};
  const byField = error.fieldErrors();
  const mapped: LinkFieldErrors = {};
  for (const field of ['url', 'keyword', 'title'] as const) {
    const message = byField[field];
    if (message !== undefined) mapped[field] = message;
  }
  return mapped;
}

/** The text of a 429 or any other failure that belongs to no field. */
export function retryText(seconds: number | undefined): string {
  const minutes = Math.max(1, Math.ceil((seconds ?? 60) / 60));
  return minutes === 1 ? t('web.links.retry1') : t('web.links.retry', { minutes });
}
