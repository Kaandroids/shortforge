const MINUTE_MS = 60_000;

export interface WindowedCount {
  /** Counts one event; the first of a window arms the timer that reports the window. */
  add(): void;
  /** Reports the count now, if any, and ends the window. */
  flush(): void;
}

/**
 * Counts events and reports their number once per window, so that a burst gives one log line
 * instead of one line per event. The timer is `unref`'d: it never keeps the process alive.
 */
export function createWindowedCount(
  report: (count: number) => void,
  windowMs = MINUTE_MS,
): WindowedCount {
  let count = 0;
  let timer: NodeJS.Timeout | undefined;
  const flush = (): void => {
    if (timer !== undefined) clearTimeout(timer);
    timer = undefined;
    const reported = count;
    count = 0;
    if (reported > 0) report(reported);
  };
  return {
    add() {
      count += 1;
      if (timer === undefined) {
        timer = setTimeout(flush, windowMs);
        timer.unref();
      }
    },
    flush,
  };
}
