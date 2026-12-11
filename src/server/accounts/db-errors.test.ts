import { describe, expect, it } from 'vitest';
import { isUniqueViolation } from './db-errors.js';

const violation = (constraint: string): Error =>
  Object.assign(new Error('duplicate key'), { code: '23505', constraint });

describe('isUniqueViolation', () => {
  it('finds the violation on the error itself', () => {
    expect(isUniqueViolation(violation('users_username_unique'), 'users_username_unique')).toBe(
      true,
    );
  });

  it('finds it one and two levels down the cause chain', () => {
    const one = new Error('query failed', { cause: violation('c') });
    const two = new Error('transaction failed', { cause: one });
    expect(isUniqueViolation(one, 'c')).toBe(true);
    expect(isUniqueViolation(two, 'c')).toBe(true);
  });

  it('refuses another constraint, another code and other values', () => {
    expect(isUniqueViolation(violation('other'), 'c')).toBe(false);
    expect(
      isUniqueViolation(Object.assign(new Error('x'), { code: '23503', constraint: 'c' }), 'c'),
    ).toBe(false);
    expect(isUniqueViolation(undefined, 'c')).toBe(false);
    expect(isUniqueViolation('23505', 'c')).toBe(false);
    expect(isUniqueViolation(new Error('plain'), 'c')).toBe(false);
  });

  it('stops on a cycle', () => {
    const a = new Error('a');
    const b = new Error('b', { cause: a });
    (a as { cause?: unknown }).cause = b;
    expect(isUniqueViolation(a, 'c')).toBe(false);
  });

  it('gives up beyond ten levels', () => {
    let error: Error = violation('c');
    for (let i = 0; i < 10; i++) error = new Error('wrap', { cause: error });
    expect(isUniqueViolation(error, 'c')).toBe(false);
  });
});
