/**
 * Locale-aware date labels for the gallery.
 *
 * Dates are UI metadata, not document rendering: a gallery date should read
 * naturally on the device, so formatting comes from the browser's `Intl` data
 * and defaults to its locale and time zone. The document's pixels stay
 * locale-independent (AGENTS.md §6 applies to the render path, not to chrome).
 *
 * The formatter is created once per gallery render rather than per date; an
 * `Intl.DateTimeFormat` instance caches its locale data internally and is
 * noticeably cheaper to reuse across every card.
 */

/** Options for the gallery's date labels. */
export interface CatalogDateFormatterOptions {
  /** BCP 47 locale(s); omitted means the browser's current locale. */
  readonly locale?: string | readonly string[];
  /** IANA time zone; omitted means the browser's current time zone. */
  readonly timeZone?: string;
}

/** Formats an epoch millisecond as a short, locale-aware date. */
export type CatalogDateFormatter = (ms: number) => string;

/**
 * Builds the formatter the gallery uses for "Created" and "Opened".
 *
 * @param options - Optional locale/time-zone overrides for tests.
 * @returns A function formatting an epoch millisecond as a date string.
 */
export function createCatalogDateFormatter(
  options: CatalogDateFormatterOptions = {},
): CatalogDateFormatter {
  const format = new Intl.DateTimeFormat(options.locale, {
    dateStyle: 'medium',
    ...(options.timeZone === undefined ? {} : { timeZone: options.timeZone }),
  });
  return (ms: number): string => format.format(ms);
}
