import { describe, expect, it } from 'vite-plus/test';
import { createCatalogDateFormatter } from './gallery-view.ts';

/** 2026-12-06T15:04:05Z, a fixed instant so the test never reads the clock. */
const DEC_6_2026 = Date.UTC(2026, 11, 6, 15, 4, 5);

describe('createCatalogDateFormatter', () => {
  it('formats a date in the requested locale', () => {
    const us = createCatalogDateFormatter({ locale: 'en-US', timeZone: 'UTC' });
    const de = createCatalogDateFormatter({ locale: 'de-DE', timeZone: 'UTC' });
    const usText = us(DEC_6_2026);
    const deText = de(DEC_6_2026);

    expect(usText).toBe('Dec 6, 2026');
    // Exact German wording varies with the ICU data version (browsers and Node
    // differ), so assert the locale took effect rather than pinning a string.
    expect(deText).not.toBe(usText);
    expect(deText).toContain('2026');
  });

  it('uses the requested time zone for the calendar day', () => {
    // 2026-12-06T23:30Z is already 2026-12-07 in Berlin.
    const lateUtc = Date.UTC(2026, 11, 6, 23, 30);
    const utc = createCatalogDateFormatter({ locale: 'en-US', timeZone: 'UTC' });
    const berlin = createCatalogDateFormatter({ locale: 'en-US', timeZone: 'Europe/Berlin' });

    expect(utc(lateUtc)).toBe('Dec 6, 2026');
    expect(berlin(lateUtc)).toBe('Dec 7, 2026');
  });

  it('formats every timestamp from one instance', () => {
    const format = createCatalogDateFormatter({ locale: 'en-US', timeZone: 'UTC' });

    expect(format(Date.UTC(2026, 0, 5))).toBe('Jan 5, 2026');
    expect(format(Date.UTC(2027, 6, 9))).toBe('Jul 9, 2027');
  });
});
