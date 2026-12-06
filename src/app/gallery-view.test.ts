import { describe, expect, it } from 'vite-plus/test';
import { formatCatalogDate } from './gallery-view.ts';

describe('formatCatalogDate', () => {
  it('formats an epoch millisecond as an ISO-like date', () => {
    // 2026-12-06T15:04:05Z
    expect(formatCatalogDate(1_796_569_445_000, 0)).toBe('2026-12-06');
  });

  it('applies a positive timezone offset', () => {
    expect(formatCatalogDate(1_796_569_445_000, 120)).toBe('2026-12-06');
    // 2026-12-06T23:30Z is already the next day at +02:00.
    expect(formatCatalogDate(1_796_599_800_000, 120)).toBe('2026-12-07');
  });

  it('applies a negative timezone offset', () => {
    // 2026-12-06T01:00Z is still the previous day at -05:00.
    expect(formatCatalogDate(1_796_532_000_000, -300)).toBe('2026-12-05');
  });

  it('pads month and day to two digits', () => {
    expect(formatCatalogDate(Date.UTC(2026, 0, 5), 0)).toBe('2026-01-05');
  });
});
