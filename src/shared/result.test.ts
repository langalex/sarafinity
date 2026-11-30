import { describe, expect, it } from 'vite-plus/test';
import { err, isErr, isOk, mapResult, ok, unwrapOr } from './result.ts';

describe('Result', () => {
  it('carries a success value', () => {
    const result = ok(7);
    expect(isOk(result)).toBe(true);
    expect(result.ok).toBe(true);
    // The discriminated union narrows without a cast: an assignment to the wrong
    // branch is a compile error, which is the point of the type.
    const value: number = result.ok ? result.value : 0;
    expect(value).toBe(7);
  });

  it('carries a failure value', () => {
    const result = err('bad');
    expect(isErr(result)).toBe(true);
    expect(result.ok).toBe(false);
    const message: string = result.ok ? '' : result.error;
    expect(message).toBe('bad');
  });

  it('maps a success and leaves a failure untouched', () => {
    expect(mapResult(ok(2), (value) => value * 3)).toEqual({ ok: true, value: 6 });
    expect(mapResult(err('nope'), (value: number) => value * 3)).toEqual({
      ok: false,
      error: 'nope',
    });
  });

  it('returns the fallback only for a failure', () => {
    expect(unwrapOr(ok(1), 9)).toBe(1);
    expect(unwrapOr(err('x'), 9)).toBe(9);
  });
});
