import { describe, expect, it } from 'vite-plus/test';
import { seededRandom } from './prng.ts';

describe('seededRandom', () => {
  it('produces the same sequence for the same seed', () => {
    const a = seededRandom(42);
    const b = seededRandom(42);
    const sequenceA = [a.next(), a.next(), a.next()];
    const sequenceB = [b.next(), b.next(), b.next()];
    expect(sequenceA).toEqual(sequenceB);
  });

  it('produces different sequences for different seeds', () => {
    const a = seededRandom(1);
    const b = seededRandom(2);
    expect(a.next()).not.toBe(b.next());
  });

  it('stays within [0, 1)', () => {
    const rng = seededRandom(7);
    for (let i = 0; i < 1000; i += 1) {
      const value = rng.next();
      expect(value).toBeGreaterThanOrEqual(0);
      expect(value).toBeLessThan(1);
    }
  });

  it('has a roughly uniform distribution', () => {
    const rng = seededRandom(1234);
    const buckets: number[] = Array.from({ length: 10 }, () => 0);
    const samples = 10_000;
    for (let i = 0; i < samples; i += 1) {
      const index = Math.min(9, Math.floor(rng.next() * 10));
      buckets[index] = (buckets[index] ?? 0) + 1;
    }
    for (const count of buckets) {
      // A uniform bucket holds 1000; allow generous slack for a fixed seed.
      expect(count).toBeGreaterThan(800);
      expect(count).toBeLessThan(1200);
    }
  });

  it('produces integers within range, inclusive of both ends', () => {
    const rng = seededRandom(9);
    const seen = new Set<number>();
    for (let i = 0; i < 500; i += 1) {
      const value = rng.int(1, 3);
      expect(Number.isInteger(value)).toBe(true);
      expect(value).toBeGreaterThanOrEqual(1);
      expect(value).toBeLessThanOrEqual(3);
      seen.add(value);
    }
    expect(seen).toEqual(new Set([1, 2, 3]));
  });

  it('produces floats within range', () => {
    const rng = seededRandom(11);
    for (let i = 0; i < 200; i += 1) {
      const value = rng.range(-5, 5);
      expect(value).toBeGreaterThanOrEqual(-5);
      expect(value).toBeLessThanOrEqual(5);
    }
  });

  it('advances the sequence on every call rather than repeating', () => {
    const rng = seededRandom(3);
    const values = new Set([rng.next(), rng.next(), rng.next(), rng.next()]);
    expect(values.size).toBe(4);
  });

  it('survives a seed of 0 without degenerating', () => {
    const rng = seededRandom(0);
    const values = new Set([rng.next(), rng.next(), rng.next()]);
    expect(values.size).toBe(3);
  });

  it('treats a fractional seed as distinct from its neighbours', () => {
    // Seeds are normalized to integers, so 1.5 and 1 must not share a stream.
    const a = seededRandom(1.5);
    const b = seededRandom(1);
    expect(a.next()).not.toBe(b.next());
  });

  it('is not Math.random: two instances never couple', () => {
    const a = seededRandom(5);
    const b = seededRandom(5);
    a.next();
    a.next();
    // b is untouched by a's draws.
    expect(b.next()).toBe(seededRandom(5).next());
  });
});
