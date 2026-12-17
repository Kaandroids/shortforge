import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createServer, type Server } from 'node:http';
import type { AddressInfo } from 'node:net';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { gzipSync } from 'node:zlib';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { FIXTURE_ADDRESSES, writeCountryFixture } from '../src/server/test/mmdb.js';
import { fetchCountryDb } from './fetch-country-db.js';

// A stub server on 127.0.0.1 serves the gzipped fixture; the test never reaches DB-IP.
// Only the test path allows the local http address; the command line never does.
const local = { allowLocalHttp: true };

describe('fetch-country-db', () => {
  const dir = mkdtempSync(join(tmpdir(), 'sf-fetch-'));
  const fixturePath = join(dir, 'fixture.mmdb');
  let server: Server;
  let base: string;
  let gz: Buffer;

  beforeAll(async () => {
    writeCountryFixture(fixturePath);
    gz = gzipSync(readFileSync(fixturePath));
    server = createServer((request, response) => {
      if (request.url === '/country.mmdb.gz') {
        response.writeHead(200).end(gz);
      } else {
        response.writeHead(404).end();
      }
    });
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve));
    base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  });
  afterAll(async () => {
    await new Promise((resolve) => server.close(resolve));
    rmSync(dir, { recursive: true, force: true });
  });

  function pin(name: string, overrides: Record<string, unknown> = {}): string {
    const path = join(dir, `${name}.json`);
    writeFileSync(
      path,
      JSON.stringify({
        month: '2026-12',
        url: `${base}/country.mmdb.gz`,
        sha256: createHash('sha256').update(gz).digest('hex'),
        probe: { address: FIXTURE_ADDRESSES.gb, country: 'GB' },
        ...overrides,
      }),
    );
    return path;
  }

  it('writes the unpacked file when the checksum and the probe are right', async () => {
    const out = join(dir, 'right.mmdb');
    await fetchCountryDb(pin('right'), out, local);
    expect(readFileSync(out).equals(readFileSync(fixturePath))).toBe(true);
  });

  it('fails on a wrong checksum and writes nothing', async () => {
    const out = join(dir, 'wrong.mmdb');
    await expect(
      fetchCountryDb(pin('wrong', { sha256: 'b'.repeat(64) }), out, local),
    ).rejects.toThrow(/checksum mismatch/);
    expect(existsSync(out)).toBe(false);
    expect(existsSync(`${out}.part`)).toBe(false);
  });

  it('fails on a probe answering another country and writes nothing', async () => {
    const out = join(dir, 'probe.mmdb');
    await expect(
      fetchCountryDb(
        pin('probe', { probe: { address: FIXTURE_ADDRESSES.gb, country: 'FR' } }),
        out,
        local,
      ),
    ).rejects.toThrow(/probe mismatch/);
    expect(existsSync(out)).toBe(false);
  });

  it('refuses a local http address without the test option', async () => {
    await expect(fetchCountryDb(pin('plain'), join(dir, 'plain.mmdb'))).rejects.toThrow(/url/);
  });

  it('removes the partial file when the write fails', async () => {
    // The output is a directory, so the rename fails after the partial file was written.
    const out = join(dir, 'a-directory');
    mkdirSync(out);
    await expect(fetchCountryDb(pin('rename'), out, local)).rejects.toThrow();
    expect(existsSync(`${out}.part`)).toBe(false);
  });

  it('fails when the server answers an error', async () => {
    const out = join(dir, 'missing.mmdb');
    await expect(
      fetchCountryDb(pin('missing', { url: `${base}/gone.gz` }), out, local),
    ).rejects.toThrow(/HTTP 404/);
    expect(existsSync(out)).toBe(false);
  });
});
