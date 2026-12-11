import { t } from '../../../shared/strings.js';

function escapeHtml(text: string): string {
  return text
    .replaceAll('&', '&amp;')
    .replaceAll('<', '&lt;')
    .replaceAll('>', '&gt;')
    .replaceAll('"', '&quot;')
    .replaceAll("'", '&#39;');
}

function texts(status: number): { title: string; text: string } {
  if (status === 404) return { title: t('page.notFound.title'), text: t('page.notFound.text') };
  if (status === 503) return { title: t('page.error.503.title'), text: t('page.error.503.text') };
  if (status >= 500) return { title: t('page.error.500.title'), text: t('page.error.500.text') };
  return { title: t('page.error.400.title'), text: t('page.error.400.text') };
}

/** The generic error page: a title, one sentence and the request id; no script, no resources. */
export function renderErrorPage(status: number, requestId: string): string {
  const { title, text } = texts(status);
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>${escapeHtml(title)}</title>
<style>
body { font-family: system-ui, sans-serif; margin: 4rem auto; max-width: 32rem; padding: 0 1rem; color: #1a1a1a; }
code { background: #eee; padding: 0.1rem 0.3rem; border-radius: 3px; }
@media (prefers-color-scheme: dark) { body { background: #111; color: #eee; } code { background: #333; } }
</style>
</head>
<body>
<h1>${escapeHtml(title)}</h1>
<p>${escapeHtml(text)}</p>
<p>${escapeHtml(t('page.error.requestId'))} <code>${escapeHtml(requestId)}</code></p>
</body>
</html>
`;
}
