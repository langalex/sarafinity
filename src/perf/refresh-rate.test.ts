import { describe, expect, it } from 'vite-plus/test';
import { detectRefreshRate, frameBudgetMs } from './refresh-rate.ts';

describe('detectRefreshRate', () => {
  it('returns undefined when given no timestamps', () => {
    expect(detectRefreshRate([])).toBeUndefined();
  });

  it('returns undefined when given a single timestamp', () => {
    expect(detectRefreshRate([0])).toBeUndefined();
  });

  it('detects 60 Hz from evenly spaced 16.6 ms frames', () => {
    const timestamps = [0, 16.6, 33.2, 49.8, 66.4, 83];
    expect(detectRefreshRate(timestamps)).toBe(60);
  });

  it('detects 120 Hz from evenly spaced 8.3 ms frames', () => {
    const timestamps = [0, 8.3, 16.6, 24.9, 33.2, 41.5];
    expect(detectRefreshRate(timestamps)).toBe(120);
  });

  it('ignores a single dropped frame when estimating the rate', () => {
    // 60 Hz cadence with one 33.2 ms gap where a frame was dropped.
    const timestamps = [0, 16.6, 33.2, 66.4, 83, 99.6, 116.2];
    expect(detectRefreshRate(timestamps)).toBe(60);
  });

  it('returns undefined when every delta is a stall beyond the plausible band', () => {
    // 500 ms between frames is 2 Hz: not a refresh rate, a frozen tab.
    expect(detectRefreshRate([0, 500, 1000])).toBeUndefined();
  });

  it('returns undefined when timestamps never advance', () => {
    expect(detectRefreshRate([100, 100, 100])).toBeUndefined();
  });

  it('reports an unsnappable rate as measured', () => {
    // 75 Hz is a real panel rate but not canonical; 10% tolerance must not
    // round it to 60 or 90.
    const timestamps = [0, 13.33, 26.66, 39.99, 53.32];
    expect(detectRefreshRate(timestamps)).toBeCloseTo(75, 1);
  });
});

describe('frameBudgetMs', () => {
  it('returns 8.3 ms for a 120 Hz display', () => {
    expect(frameBudgetMs(120)).toBeCloseTo(8.333, 2);
  });

  it('returns 16.6 ms for a 60 Hz display', () => {
    expect(frameBudgetMs(60)).toBeCloseTo(16.667, 2);
  });

  it('returns undefined for an implausibly low rate', () => {
    expect(frameBudgetMs(1)).toBeUndefined();
  });

  it('returns undefined for a non-finite rate', () => {
    expect(frameBudgetMs(Number.NaN)).toBeUndefined();
  });
});
