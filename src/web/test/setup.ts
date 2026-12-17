import { notifications } from '@mantine/notifications';
import { cleanup } from '@testing-library/react';
import { afterEach, vi } from 'vitest';

// Mantine reads the viewport and observes sizes, which jsdom does not provide.
let matches: (query: string) => boolean = () => false;

/** Decides which media queries match; the default is a wide screen in the light scheme. */
export function setMediaQueries(next: (query: string) => boolean): void {
  matches = next;
}
export const wideScreen = (query: string): boolean => query.includes('min-width');
setMediaQueries(wideScreen);

window.matchMedia = (query: string): MediaQueryList =>
  ({
    matches: matches(query),
    media: query,
    onchange: null,
    addEventListener: () => undefined,
    removeEventListener: () => undefined,
    addListener: () => undefined,
    removeListener: () => undefined,
    dispatchEvent: () => false,
  }) as MediaQueryList;

class ResizeObserverStub {
  observe(): void {}
  unobserve(): void {}
  disconnect(): void {}
}
window.ResizeObserver = ResizeObserverStub;
window.HTMLElement.prototype.scrollIntoView = () => undefined;

afterEach(() => {
  cleanup();
  notifications.clean();
  vi.unstubAllGlobals();
  setMediaQueries(wideScreen);
  document.title = '';
});
