import { act, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { renderWithProviders } from '../test/render.js';
import { notifyError, notifySuccess } from './notify.js';

afterEach(() => {
  vi.useRealTimers();
});

describe('notifySuccess', () => {
  it('is announced as a status and closes by itself after 5 seconds', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    renderWithProviders(<div />);
    act(() => {
      notifySuccess('Link docs deleted.');
    });
    const notice = await screen.findByText('Link docs deleted.');
    expect(notice.closest('[role="status"]')).not.toBeNull();

    await act(async () => {
      await vi.advanceTimersByTimeAsync(4_900);
    });
    expect(screen.queryByText('Link docs deleted.')).not.toBeNull();
    await act(async () => {
      await vi.advanceTimersByTimeAsync(1_000);
    });
    expect(screen.queryByText('Link docs deleted.')).toBeNull();
  });
});

describe('notifyError', () => {
  it('is announced as an alert and stays until it is closed', async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    renderWithProviders(<div />);
    act(() => {
      notifyError('Not found', 'This link does not exist.');
    });
    const alert = await screen.findByRole('alert');
    expect(alert.textContent).toContain('Not found');
    expect(alert.textContent).toContain('This link does not exist.');

    await act(async () => {
      await vi.advanceTimersByTimeAsync(60_000);
    });
    expect(screen.queryByText('This link does not exist.')).not.toBeNull();

    const user = userEvent.setup({ advanceTimers: (ms) => vi.advanceTimersByTime(ms) });
    await user.click(screen.getByRole('button', { name: 'Close' }));
    await act(async () => {
      await vi.advanceTimersByTimeAsync(500);
    });
    expect(screen.queryByText('This link does not exist.')).toBeNull();
  });
});
