import pino from 'pino';
import type { LogLevel } from './config.js';

export type Logger = pino.Logger;

/** A JSON logger on standard output at `level`. */
export function createLogger(level: LogLevel): Logger {
  return pino({ level });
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
