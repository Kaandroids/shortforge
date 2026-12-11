import pino from 'pino';
import type { LogLevel } from './config.js';

export type Logger = pino.Logger;

/** A JSON logger at `level`, on standard output unless a `stream` is given (tests). */
export function createLogger(level: LogLevel, stream?: pino.DestinationStream): Logger {
  return pino({ level }, stream);
}

let current: Logger | undefined;

export function setLogger(logger: Logger): void {
  current = logger;
}

/** The logger set by the first startup step. Throws when called before `setLogger`. */
export function getLogger(): Logger {
  if (current === undefined) throw new Error('getLogger was called before setLogger');
  return current;
}
