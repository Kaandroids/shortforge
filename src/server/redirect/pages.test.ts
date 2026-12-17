import { describe, expect, it } from 'vitest';
import { t } from '../../shared/strings.js';
import { notFound, pages, renderUnavailablePage } from './pages.js';

describe('the 404 page', () => {
  it('shows the designed texts and a link to the root', () => {
    const html = notFound();
    expect(html).toContain('<!doctype html>');
    expect(html).toContain('lang="en"');
    expect(html).toContain(`<title>${t('page.linkNotFound.title')}</title>`);
    expect(html).toContain(`<h1>${t('page.linkNotFound.title')}</h1>`);
    expect(html).toContain(t('page.linkNotFound.text'));
    expect(html).toContain(`<a href="/">${t('page.linkNotFound.home')}</a>`);
    expect(html).toContain('<p class="code" aria-hidden="true">404</p>');
  });

  it('is built once, holds no request id and no placeholder, and is the one the module exports', () => {
    expect(notFound()).toBe(notFound());
    expect(pages.notFound()).toBe(notFound());
    expect(notFound()).not.toContain('<code>');
    expect(notFound()).not.toMatch(/\{[a-zA-Z]*\}/);
  });

  it('holds no script, image or external resource and follows the colour scheme', () => {
    for (const html of [notFound(), renderUnavailablePage('id-1')]) {
      expect(html).not.toMatch(/<script/i);
      expect(html).not.toMatch(/<img|<link|<iframe|url\(/i);
      expect(html).not.toMatch(/https?:\/\//);
      expect(html).not.toMatch(/\son[a-z]+=/i);
      expect(html).toContain('prefers-color-scheme: dark');
    }
  });
});

describe('the 503 page', () => {
  it('shows the designed texts and the request id', () => {
    const html = renderUnavailablePage('3a9e4c71-2b6d-4f08-8e15-d0c2a7b94f63');
    expect(html).toContain(`<title>${t('page.unavailable.title')}</title>`);
    expect(html).toContain(`<h1>${t('page.unavailable.title')}</h1>`);
    expect(html).toContain(t('page.unavailable.text'));
    expect(html).toContain(
      `${t('page.error.requestId')} <code>3a9e4c71-2b6d-4f08-8e15-d0c2a7b94f63</code>`,
    );
    expect(pages.unavailable('x')).toBe(renderUnavailablePage('x'));
  });

  it('escapes the request id', () => {
    const html = renderUnavailablePage('<script>alert(1)</script>"&\'');
    expect(html).toContain('&lt;script&gt;alert(1)&lt;/script&gt;&quot;&amp;&#39;');
    expect(html).not.toMatch(/<script/i);
  });
});
