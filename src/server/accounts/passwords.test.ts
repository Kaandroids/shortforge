import { describe, expect, it } from 'vitest';
import { argon2Passwords, ARGON2, ARGON2ID, hashingGate } from './passwords.js';

// These tests run the real Argon2id implementation.
describe('argon2Passwords', () => {
  const password = 'correct horse battery';

  it('names the Argon2id algorithm by its value', () => {
    expect(ARGON2).toMatchObject({ algorithm: ARGON2ID, memoryCost: 19456, timeCost: 2 });
    expect(ARGON2.parallelism).toBe(1);
  });

  it('hashes to Argon2id with 19 MiB, 2 iterations and parallelism 1', async () => {
    const hash = await argon2Passwords.hash(password);
    expect(hash.startsWith('$argon2id$v=19$m=19456,t=2,p=1$')).toBe(true);
    expect(argon2Passwords.needsRehash(hash)).toBe(false);
  });

  it('verifies the right password and refuses a wrong one', async () => {
    const hash = await argon2Passwords.hash(password);
    expect(await argon2Passwords.verify(hash, password)).toBe(true);
    expect(await argon2Passwords.verify(hash, `${password}!`)).toBe(false);
  });

  it('treats a composed and a decomposed password as the same', async () => {
    const hash = await argon2Passwords.hash('café café café');
    expect(await argon2Passwords.verify(hash, 'café café café')).toBe(true);
  });

  it('refuses a password beyond the input limit without verifying it', async () => {
    const hash = await argon2Passwords.hash('a'.repeat(512));
    expect(await argon2Passwords.verify(hash, 'a'.repeat(512))).toBe(true);
    expect(await argon2Passwords.verify(hash, 'a'.repeat(513))).toBe(false);
    expect(await argon2Passwords.verifyDummy('a'.repeat(100_000))).toBe(false);
  });

  it('refuses every hash that is not Argon2id', async () => {
    expect(
      await argon2Passwords.verify(
        '$2b$10$abcdefghijklmnopqrstuuABCDEFGHIJKLMNOPQRSTUVWXYZ0123',
        password,
      ),
    ).toBe(false);
    expect(await argon2Passwords.verify('$argon2i$v=19$m=19456,t=2,p=1$YWJj$YWJj', password)).toBe(
      false,
    );
    expect(await argon2Passwords.verify('plain text', password)).toBe(false);
    expect(await argon2Passwords.verify('', password)).toBe(false);
    expect(await argon2Passwords.verify('$argon2id$garbage', password)).toBe(false);
  });

  it('asks for a rehash when the parameters differ or the format is not Argon2id', () => {
    expect(argon2Passwords.needsRehash('$argon2id$v=19$m=65536,t=3,p=4$YWJj$YWJj')).toBe(true);
    expect(argon2Passwords.needsRehash('$argon2id$v=19$m=19456,t=2,p=2$YWJj$YWJj')).toBe(true);
    expect(argon2Passwords.needsRehash('$argon2id$v=16$m=19456,t=2,p=1$YWJj$YWJj')).toBe(true);
    expect(argon2Passwords.needsRehash('$argon2i$v=19$m=19456,t=2,p=1$YWJj$YWJj')).toBe(true);
    expect(argon2Passwords.needsRehash('$argon2id$v=19$m=19456,t=2,p=1$YWJj$YWJj')).toBe(false);
  });

  it('verifies the dummy hash as false, whatever the password', async () => {
    expect(await argon2Passwords.verifyDummy(password)).toBe(false);
    expect(await argon2Passwords.verifyDummy('')).toBe(false);
  });

  it('never runs more than two operations at once, with 6 concurrent hashes', async () => {
    await Promise.all(Array.from({ length: 6 }, () => argon2Passwords.hash(password)));
    expect(hashingGate.stats().peak).toBeLessThanOrEqual(2);
    expect(hashingGate.stats().peak).toBeGreaterThanOrEqual(1);
  });
});
