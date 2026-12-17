import { MantineProvider } from '@mantine/core';
import { render, screen } from '@testing-library/react';
import { describe, expect, it } from 'vitest';
import { theme } from '../theme.js';
import PublicStatsRoot, { keywordOfPath } from './PublicStatsRoot.js';

describe('keywordOfPath', () => {
  it.each([
    ['/abc+', 'abc'],
    ['/abc+/', 'abc'],
    ['/Abc%2B', 'Abc'],
    ['/a_b-1%2b/', 'a_b-1'],
  ])('reads %s as %s', (path, keyword) => {
    expect(keywordOfPath(path)).toBe(keyword);
  });

  it.each(['/abc', '/+', '/abc+all', '/abc/def+', '/', `/${'a'.repeat(101)}+`])(
    'reads %s as no keyword',
    (path) => {
      expect(keywordOfPath(path)).toBeUndefined();
    },
  );
});

describe('PublicStatsRoot', () => {
  it('shows the heading of the public statistics page without a session or a request', () => {
    window.history.pushState({}, '', '/abc+');
    render(
      <MantineProvider theme={theme} env="test">
        <PublicStatsRoot />
      </MantineProvider>,
    );
    expect(screen.getByRole('heading', { level: 1 }).textContent).toBe('Public statistics page');
    expect(screen.getByText('abc')).toBeDefined();
    expect(document.title).toBe('Public statistics page');
  });
});
