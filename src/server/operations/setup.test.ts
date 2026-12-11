import { createHash } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import { createSetupGate, tokenMatches } from './setup.js';
import type { Db } from './database.js';

const sha256Hex = (value: string): string => createHash('sha256').update(value).digest('hex');
const db = {} as Db;

describe('tokenMatches', () => {
  const token = 'example-token-0123456789-abcdefg';
  const hash = sha256Hex(token);

  it('accepts the token whose SHA-256 is the stored hash', () => {
    expect(tokenMatches(token, hash)).toBe(true);
  });

  it('refuses a different token', () => {
    expect(tokenMatches(`${token}x`, hash)).toBe(false);
    expect(tokenMatches('', hash)).toBe(false);
  });

  it('refuses a missing token or a missing hash', () => {
    expect(tokenMatches(undefined, hash)).toBe(false);
    expect(tokenMatches(token, undefined)).toBe(false);
    expect(tokenMatches(undefined, undefined)).toBe(false);
    expect(tokenMatches('', sha256Hex(''))).toBe(false);
  });

  it('refuses a stored hash of the wrong length without throwing', () => {
    expect(tokenMatches(token, hash.slice(0, 40))).toBe(false);
    expect(tokenMatches(token, 'not hex at all')).toBe(false);
  });

  it('refuses the hash itself as a token', () => {
    expect(tokenMatches(hash, hash)).toBe(false);
  });
});

describe('createSetupGate', () => {
  it('is required while no user exists and asks every time', async () => {
    const hasUsers = vi.fn(() => Promise.resolve(false));
    const gate = createSetupGate({ db, hasUsers });
    expect(await gate.required()).toBe(true);
    expect(await gate.required()).toBe(true);
    expect(hasUsers).toHaveBeenCalledTimes(2);
  });

  it('stays closed without another query once a user exists', async () => {
    const hasUsers = vi.fn(() => Promise.resolve(true));
    const gate = createSetupGate({ db, hasUsers });
    expect(await gate.required()).toBe(false);
    expect(await gate.required()).toBe(false);
    expect(hasUsers).toHaveBeenCalledTimes(1);
  });

  it('stays closed after markDone, whatever the database says', async () => {
    const hasUsers = vi.fn(() => Promise.resolve(false));
    const gate = createSetupGate({ db, hasUsers });
    gate.markDone();
    expect(await gate.required()).toBe(false);
    expect(hasUsers).not.toHaveBeenCalled();
  });

  it('runs one piece of work at a time, in order, and survives a failure', async () => {
    const gate = createSetupGate({ db, hasUsers: () => Promise.resolve(false) });
    const events: string[] = [];
    const first = gate.exclusive(async () => {
      events.push('first:start');
      await new Promise((resolve) => setTimeout(resolve, 20));
      events.push('first:end');
      throw new Error('boom');
    });
    const second = gate.exclusive(() => {
      events.push('second');
      return Promise.resolve('ok');
    });
    await expect(first).rejects.toThrow('boom');
    expect(await second).toBe('ok');
    expect(events).toEqual(['first:start', 'first:end', 'second']);
  });
});
