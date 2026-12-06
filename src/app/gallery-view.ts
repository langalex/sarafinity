/**
 * Presentation helpers for the gallery.
 *
 * Dates are formatted here rather than with `Intl` or `toLocaleDateString`.
 * Locale data differs between devices, and the gallery's own tests must not
 * depend on the machine's `TZ` or ICU build (AGENTS.md §6 determinism). The
 * caller supplies the local offset for the timestamp, so the displayed day is
 * the user's local day while the algorithm stays fixed.
 */

/**
 * Formats an epoch millisecond as `YYYY-MM-DD`.
 *
 * @param ms - Wall-clock milliseconds.
 * @param offsetMinutes - Minutes east of UTC for the user's timezone.
 * @returns A fixed-width date string.
 */
export function formatCatalogDate(ms: number, offsetMinutes: number): string {
  const shifted = new Date(ms + offsetMinutes * 60_000);
  const year = shifted.getUTCFullYear();
  const month = String(shifted.getUTCMonth() + 1).padStart(2, '0');
  const day = String(shifted.getUTCDate()).padStart(2, '0');
  return `${String(year).padStart(4, '0')}-${month}-${day}`;
}

/**
 * The local UTC offset to pass to {@link formatCatalogDate} for a timestamp.
 *
 * @param ms - Wall-clock milliseconds whose daylight-saving state decides the
 *   offset.
 * @returns Minutes east of UTC.
 */
export function localOffsetMinutes(ms: number): number {
  return -new Date(ms).getTimezoneOffset();
}
