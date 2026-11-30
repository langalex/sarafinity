/**
 * The recents row: the last few non-palette colours (plan §7.6, M2-12).
 *
 * Plan §7.6's progressive-disclosure step 3: "Recents row (max 5) appears
 * automatically after the user uses shades, holding the last non-palette colors.
 * Hidden until it has content."
 *
 * "Non-palette" is the whole point. The tray already shows every palette colour,
 * so a recent entry duplicating one would be a swatch that changes nothing — the
 * row exists to bring back the *mixes* a user made on the shade sheet. Filtering
 * here rather than in the component also means the rule is testable without a
 * DOM, and means a palette edit (adding a colour that was previously a recent)
 * automatically drops the now-redundant entry the next time it is recorded.
 *
 * Ordering is most-recent-first, and re-using an existing entry moves it to the
 * front rather than duplicating it: the row is a set with recency, not a log.
 */

import { PALETTE } from './palette.ts';

/** Maximum entries; plan §7.6 says "max 5". */
export const RECENTS_LIMIT = 5;

const HEX_PATTERN = /^#[0-9a-fA-F]{6}$/;

/**
 * Validates and normalises a colour to uppercase `#rrggbb`.
 *
 * Uppercase matches what the shade sheet produces and what the palette declares,
 * so a stored value and a live value compare equal without a second normalisation
 * step at every call site.
 *
 * @throws RangeError when the value is not a six-digit hex colour.
 */
function normalise(hex: string): string {
  if (!HEX_PATTERN.test(hex)) {
    throw new RangeError(`recents: colour must be #rrggbb, got ${hex}`);
  }
  return hex.toUpperCase();
}

/** The palette's colours as uppercase hex, for the "is this new?" test. */
const PALETTE_HEXES: ReadonlySet<string> = new Set(PALETTE.map((entry) => entry.hex.toUpperCase()));

/** A bounded, most-recent-first list of non-palette colours. */
export class RecentsList {
  /** Newest first. */
  private readonly values: string[];

  /**
   * @param initial - Stored colours, newest first; invalid values are dropped and
   *   the list is truncated to {@link RECENTS_LIMIT}.
   */
  constructor(initial: readonly string[] = []) {
    this.values = [];
    for (const hex of initial) {
      this.pushValid(hex);
    }
    this.values.length = Math.min(this.values.length, RECENTS_LIMIT);
  }

  /**
   * Seeds a list from stored settings, tolerating anything.
   *
   * Storage is a trust boundary (AGENTS.md §14): a value written by an older
   * build, or edited by hand, must not crash the tray on boot. This is the only
   * constructor that accepts unvalidated input.
   *
   * @param stored - Whatever was in settings.
   * @returns A usable list.
   */
  static from(stored: readonly string[]): RecentsList {
    return new RecentsList(stored);
  }

  /**
   * Records a colour the user just chose from the shade sheet.
   *
   * A palette colour is ignored: it is already visible in the tray. A colour
   * already in the row moves to the front.
   *
   * @param hex - The colour, `#rrggbb` in any case.
   * @throws RangeError when the colour is not a hex value.
   */
  record(hex: string): void {
    const normalised = normalise(hex);
    if (PALETTE_HEXES.has(normalised)) {
      return;
    }
    const existing = this.values.indexOf(normalised);
    if (existing >= 0) {
      this.values.splice(existing, 1);
    }
    this.values.unshift(normalised);
    this.values.length = Math.min(this.values.length, RECENTS_LIMIT);
  }

  /**
   * The row's contents, newest first.
   *
   * @returns A copy, so a caller cannot mutate the list's state by holding it.
   */
  entries(): readonly string[] {
    return [...this.values];
  }

  /** True when the row has nothing to show and must stay hidden. */
  isEmpty(): boolean {
    return this.values.length === 0;
  }

  /** Appends a stored value, skipping anything unusable or duplicated. */
  private pushValid(hex: string): void {
    if (!HEX_PATTERN.test(hex)) {
      return;
    }
    const normalised = hex.toUpperCase();
    if (PALETTE_HEXES.has(normalised) || this.values.includes(normalised)) {
      return;
    }
    this.values.push(normalised);
  }
}
