import { screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { renderWithProviders } from '../test/render.js';
import { OutboundLink } from './OutboundLink.js';

describe('OutboundLink', () => {
  it.each(['http://example.test/a', 'https://example.test/a?b=1', 'HTTPS://EXAMPLE.TEST/'])(
    'makes an anchor of %s that opens a new tab without opener or referrer',
    (url) => {
      renderWithProviders(<OutboundLink url={url} />);
      const anchor = screen.getByRole('link', { name: url });
      expect(anchor.getAttribute('href')).toBe(url);
      expect(anchor.getAttribute('target')).toBe('_blank');
      expect(anchor.getAttribute('rel')).toBe('noopener noreferrer');
    },
  );

  it.each([
    'javascript:alert(1)',
    'data:text/html,<script>alert(1)</script>',
    'ftp://example.test/a',
    '//example.test/a',
    ' https://example.test/a',
    'example.test/a',
  ])('shows %s as text, never as an anchor', (url) => {
    const { container } = renderWithProviders(<OutboundLink url={url} />);
    expect(screen.queryByRole('link')).toBeNull();
    expect(container.querySelector('a')).toBeNull();
    expect(container.querySelector('span')?.textContent).toBe(url);
  });
});
