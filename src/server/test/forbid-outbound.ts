// Preloaded (`node --import`) into the start-and-stop child process: every outbound HTTP call is
// written to stderr as `OUTBOUND <kind>`, so that a test can show the startup makes none. The
// database connection is a plain socket and is not affected.
import http from 'node:http';
import https from 'node:https';

function report(kind: string): void {
  process.stderr.write(`OUTBOUND ${kind}\n`);
}

const realFetch = globalThis.fetch;
globalThis.fetch = (...args: Parameters<typeof fetch>) => {
  report('fetch');
  return realFetch(...args);
};
function wrap(name: string, module: typeof http | typeof https): void {
  const request = module.request.bind(module) as (...args: unknown[]) => unknown;
  module.request = ((...args: unknown[]) => {
    report(`${name}.request`);
    return request(...args);
  }) as typeof module.request;
}
wrap('http', http);
wrap('https', https);
