import { t } from '../../shared/strings.js';

function escapeHtml(text: string): string {
  return text
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

function build(): string {
  const title = escapeHtml(t('page.notFound.title'));
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${title}</title>
<style>
body { font-family: system-ui, sans-serif; margin: 4rem auto; max-width: 32rem; padding: 0 1rem; color: #1a1a1a; }
@media (prefers-color-scheme: dark) { body { background: #111; color: #eee; } }
</style>
</head>
<body>
<h1>${title}</h1>
<p>${escapeHtml(t('page.notFound.text'))}</p>
</body>
</html>
`;
}

let notFoundPage: string | undefined;

/**
 * The bare 404 page of a public path: the generic texts and nothing from the request, so the
 * bytes are the same for every miss. The designed page replaces it later.
 */
export function notFound(): string {
  notFoundPage ??= build();
  return notFoundPage;
}
