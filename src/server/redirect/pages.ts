import { t } from '../../shared/strings.js';

function escapeHtml(text: string): string {
  return text
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

// The colours follow the mockup, except two greys that are darker than drawn there so that the
// text meets the contrast of WCAG AA: the large "404" (#6c757d, light; #a6a7ab, dark).
// One self-contained document: an inline style (the policy allows it), no script, no image and no
// external resource. Light and dark follow the visitor's colour scheme.
const style = `body { margin: 0; font-family: system-ui, sans-serif; background: #f8f9fa; color: #1c1f23; }
main { min-height: 100vh; box-sizing: border-box; display: grid; place-content: center; max-width: 28rem; margin: 0 auto; padding: 2rem; text-align: center; }
h1 { font-size: 1.5rem; margin: 0 0 0.5rem; }
p { color: #495057; line-height: 1.5; margin: 0 0 1rem; }
a { color: #1971c2; }
.code { font-size: 4rem; font-weight: 700; color: #6c757d; margin: 0; line-height: 1.1; }
code { background: #e9ecef; color: #1c1f23; padding: 0.1rem 0.3rem; border-radius: 3px; font-size: 0.85rem; }
@media (prefers-color-scheme: dark) {
body { background: #1a1b1e; color: #e9ecef; }
p { color: #c1c2c5; }
a { color: #74c0fc; }
.code { color: #a6a7ab; }
code { background: #2c2e33; color: #e9ecef; }
}`;

function document(title: string, body: string): string {
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHtml(title)}</title>
<style>
${style}
</style>
</head>
<body>
<main>
${body}
</main>
</body>
</html>
`;
}

/**
 * The 503 page: a title, one sentence and the request id, which an operator finds in the log.
 * The id is escaped; it is the only value of the request on any page.
 */
export function renderUnavailablePage(requestId: string): string {
  const title = t('page.unavailable.title');
  return document(
    title,
    `<h1>${escapeHtml(title)}</h1>
<p>${escapeHtml(t('page.unavailable.text'))}</p>
<p>${escapeHtml(t('page.error.requestId'))} <code>${escapeHtml(requestId)}</code></p>`,
  );
}

function buildNotFound(): string {
  const title = t('page.linkNotFound.title');
  return document(
    title,
    `<p class="code" aria-hidden="true">${escapeHtml(t('page.linkNotFound.code'))}</p>
<h1>${escapeHtml(title)}</h1>
<p>${escapeHtml(t('page.linkNotFound.text'))}</p>
<p><a href="/">${escapeHtml(t('page.linkNotFound.home'))}</a></p>`,
  );
}

let notFoundPage: string | undefined;

/**
 * The 404 page of every public miss. It holds nothing from the request, not even its id (that
 * stays in `X-Request-Id`), so the bytes are the same for an unknown keyword, a hidden statistics
 * page and a malformed path. Built once.
 */
export function notFound(): string {
  notFoundPage ??= buildNotFound();
  return notFoundPage;
}

/** The pages operations renders for every HTML 404 and 503. */
export const pages = { notFound, unavailable: renderUnavailablePage } as const;
