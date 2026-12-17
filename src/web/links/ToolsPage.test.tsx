import { screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { describe, expect, it } from 'vitest';
import { AppRoutes } from '../app/App.js';
import { alice, json, mockApi, renderWithProviders, site } from '../test/render.js';
import { bookmarkletCode } from './bookmarklet.js';

const base = { 'GET /me': json(200, alice), 'GET /site': json(200, site) };

describe('the Tools page', () => {
  it('sets the bookmarklet href from code, with the origin from the site', async () => {
    mockApi(base);
    renderWithProviders(<AppRoutes />, '/tools');
    const button = await screen.findByRole('link', { name: 'Shorten with Shortforge' });
    expect(button.getAttribute('href')).toBe(bookmarkletCode('http://localhost:3000'));
    expect(button.getAttribute('href')).toMatch(/^javascript:/);
    expect(button.getAttribute('href')).not.toMatch(/cookie|token|password/i);
  });

  it('shows the code to copy, the example and a try-it link to a pre-filled form', async () => {
    mockApi(base);
    renderWithProviders(<AppRoutes />, '/tools');
    expect(await screen.findByText(bookmarkletCode('http://localhost:3000'))).toBeTruthy();
    expect(screen.getByRole('button', { name: 'Copy code' })).toBeTruthy();
    expect(screen.getByText('http://localhost:3000/https://example.com/page')).toBeTruthy();
    expect(screen.getByRole('link', { name: /Try it/ }).getAttribute('href')).toBe(
      '/new?url=https%3A%2F%2Fexample.com%2F&title=Example%20Domain',
    );
  });

  it('cancels a click inside the app and shows the hint', async () => {
    mockApi(base);
    const user = userEvent.setup();
    renderWithProviders(<AppRoutes />, '/tools');
    const button = await screen.findByRole('link', { name: 'Shorten with Shortforge' });
    expect(screen.queryByText('Drag this button to your bookmarks bar')).toBeNull();
    await user.click(button);
    expect(await screen.findByText('Drag this button to your bookmarks bar')).toBeTruthy();
    expect(screen.getByTestId('location').textContent).toBe('/tools');
  });

  it('has one h1 and two sections', async () => {
    mockApi(base);
    renderWithProviders(<AppRoutes />, '/tools');
    await screen.findByRole('link', { name: 'Shorten with Shortforge' });
    expect(screen.getAllByRole('heading', { level: 1 })).toHaveLength(1);
    expect(screen.getAllByRole('heading', { level: 2 }).map((h) => h.textContent)).toEqual([
      'Shorten bookmarklet',
      'Shorten by typing',
    ]);
  });
});
