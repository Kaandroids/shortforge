import { describe, expect, it } from 'vitest';
import { t } from '../../../shared/strings.js';
import { renderErrorPage } from './error-page.js';

describe('renderErrorPage', () => {
  it.each([
    [400, 'page.error.400.title', 'page.error.400.text'],
    [404, 'page.notFound.title', 'page.notFound.text'],
    [500, 'page.error.500.title', 'page.error.500.text'],
    [503, 'page.error.503.title', 'page.error.503.text'],
    [418, 'page.error.400.title', 'page.error.400.text'],
    [502, 'page.error.500.title', 'page.error.500.text'],
  ] as const)('uses the catalogue texts for status %i', (status, title, text) => {
    const html = renderErrorPage(status, 'id-1');
    expect(html).toContain(`<title>${t(title)}</title>`);
    expect(html).toContain(`<h1>${t(title)}</h1>`);
    expect(html).toContain(`<p>${t(text)}</p>`);
    expect(html).toContain('<code>id-1</code>');
  });

  it('escapes the request id and holds no script or external resource', () => {
    const html = renderErrorPage(500, '<script>alert(1)</script>"&');
    expect(html).toContain('&lt;script&gt;alert(1)&lt;/script&gt;&quot;&amp;');
    expect(html).not.toMatch(/<script/i);
    expect(html).not.toMatch(/https?:\/\//);
    expect(html).toContain('lang="en"');
  });
});
