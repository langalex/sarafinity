/**
 * Session object ids (plan §6.1; M2-4).
 *
 * The plan calls for `ULID/UUID; stable, sortable`, and two properties of this
 * app decide which one:
 *
 * - **Paint order ties on the id.** The tile draw plan sorts by layer, then `z`,
 *   then id compared by code unit (`render/tile-draw-plan.ts`), so an id that
 *   sorts by creation time makes the paint order of two strokes at the same `z`
 *   the order the user drew them — on every device, after every reload.
 * - **Two writers must not collide.** Multi-tab locking (M4-11) is not
 *   implemented, so two tabs can mint into one document. A per-session counter
 *   restarts at zero and collides with what the document already holds; a
 *   counter shared through storage would be another lock to get right.
 *
 * A **ULID** answers both: 48 bits of millisecond timestamp, 80 bits of
 * randomness, encoded in 26 Crockford base32 characters with fixed-width text,
 * so lexicographic order is time order. The random tail is what replaces the
 * store probe the counter needed: re-issuing a loaded id is not merely unlikely
 * but eliminated in practice, and no session has to know what the document
 * contains before its first gesture.
 *
 * **Within one session the ids are strictly monotonic, not merely timestamped.**
 * The timestamp has millisecond resolution and the tail is random, so two
 * strokes committed in the same millisecond would tie on the prefix and sort
 * arbitrarily — and ties in the renderer are broken *by id*, so paint order
 * would stop matching drawing order for fast strokes. The factory therefore
 * keeps the last id it minted and, when the wall clock has not advanced, mints
 * `last + 1` in the same 26-character space. That keeps ULID syntax and the
 * external sort order intact while making a session's own history totally
 * ordered, which is the property the renderer needs.
 *
 * The id is deterministic only when both the clock and the random source are
 * injected, which is exactly what a test does; production uses the wall clock
 * and `Math.random` for the tail. This is the one place a clock is read for
 * *identity*, not for animation or layout (AGENTS.md §6 forbids `Date.now()` in
 * render/logic paths); the value is captured once per commit and never read again.
 */

import { objectId, type ObjectId } from '../scene/index.ts';

/** Largest value the 48-bit timestamp field holds, in milliseconds. */
const MAX_TIMESTAMP_MS = 2 ** 48 - 1;

/** Crockford base32, the ULID alphabet. No I, L, O, or U. */
const ENCODING = '0123456789ABCDEFGHJKMNPQRSTVWXYZ';

/** What the factory reads from the world. */
export interface UlidFactoryOptions {
  /**
   * Millisecond clock. Must be integer-valued; a fractional value would be
   * truncated and silently break the sort order, so it is refused.
   */
  readonly clock: () => number;
  /**
   * A `[0, 1)` source, one draw per call, used for the 80 random bits.
   *
   * Defaults to `Math.random`. That is deliberate and narrow: an id is not
   * rendered and not part of a document that must be byte-identical across
   * devices — two devices minting different ids for different strokes is the
   * point. Injecting it makes the factory deterministic in a test.
   */
  readonly random?: () => number;
}

/** The object factory's options; kept as its own name for its public API. */
export type ObjectIdFactoryOptions = UlidFactoryOptions;

/**
 * Mints 26-character, time-sortable ULIDs as plain strings.
 *
 * Document ids and object ids share the encoding but not the type: a document id
 * names a file, an object id names a stroke. Keeping the string form here lets
 * both callers reuse the monotonic-within-a-millisecond guarantee without one
 * branding the other.
 *
 * @param options - The clock and, for a test, a random source.
 * @returns A function minting a fresh ULID string per call.
 * @throws RangeError when the clock returns a value outside the ULID timestamp
 *   range or a non-integer; that is a wiring bug, and a truncated timestamp
 *   would make the sort order wrong rather than loudly broken.
 */
export function createUlidFactory(options: UlidFactoryOptions): () => string {
  const { clock } = options;
  const random = options.random ?? ((): number => Math.random());
  /** The last id this factory minted, so a repeated millisecond still advances. */
  let lastMinted: string | undefined;

  return (): string => {
    const timeMs = clock();
    if (!Number.isInteger(timeMs) || timeMs < 0 || timeMs > MAX_TIMESTAMP_MS) {
      throw new RangeError(
        `object id: clock must return an integer millisecond in [0, 2^48), got ${String(timeMs)}`,
      );
    }
    const candidate = encodeTime(timeMs) + encodeRandom(random);
    // Same millisecond as the previous mint: step the whole id forward by one
    // so the session's history stays totally ordered. The step keeps the prefix
    // (timestamp) and the ULID shape; only the tail changes.
    const id =
      lastMinted !== undefined && candidate <= lastMinted ? increment(lastMinted) : candidate;
    lastMinted = id;
    return id;
  };
}

/**
 * Builds an id factory minting time-sortable ULIDs for scene objects.
 *
 * @param options - The clock and, for a test, a random source.
 * @returns A function minting a fresh {@link ObjectId} per call.
 * @throws RangeError when the clock returns a value outside the ULID timestamp
 *   range or a non-integer; that is a wiring bug, and a truncated timestamp
 *   would make the sort order wrong rather than loudly broken.
 */
export function createObjectIdFactory(options: ObjectIdFactoryOptions): () => ObjectId {
  const mint = createUlidFactory(options);
  return (): ObjectId => objectId(mint());
}

/**
 * Increments a 26-character base32 id by one.
 *
 * The alphabet is the ULID's, so the result is still a syntactically valid
 * ULID. Overflow past the top value cannot happen in practice (the timestamp
 * field alone is 48 bits), so it is left to the alphabet check: an id of all
 * `Z`s would be the only case, and it is unreachable from a real clock.
 */
function increment(id: string): string {
  const chars = id.split('');
  for (let index = chars.length - 1; index >= 0; index -= 1) {
    const digit = ENCODING.indexOf(chars[index] ?? '');
    if (digit < 0) {
      throw new Error(`object id: ${JSON.stringify(id)} is not base32`);
    }
    if (digit < ENCODING.length - 1) {
      chars[index] = ENCODING.charAt(digit + 1);
      return chars.join('');
    }
    chars[index] = ENCODING.charAt(0);
  }
  throw new RangeError('object id: id space exhausted');
}

/**
 * Encodes the 48-bit timestamp as 10 Crockford base32 characters.
 *
 * 10 characters hold 50 bits, more than the 48 the field uses, so the leading
 * character carries only the top two bits. That is what makes a ULID's text
 * prefix sort by time: fixed width, most-significant first.
 */
function encodeTime(timeMs: number): string {
  let remaining = timeMs;
  const chars: string[] = [];
  for (let index = 9; index >= 0; index -= 1) {
    chars[index] = ENCODING.charAt(remaining % 32);
    remaining = Math.floor(remaining / 32);
  }
  return chars.join('');
}

/**
 * Encodes 80 random bits as 16 Crockford base32 characters.
 *
 * The randomness is drawn in five-bit groups rather than read as bytes: an
 * integer draw per character keeps the factory pure and injectable, and five
 * bits is exactly one character, so no bit-position arithmetic is needed. The
 * tail never affects sort order, because the timestamp occupies the prefix and
 * is compared first.
 */
function encodeRandom(random: () => number): string {
  let chars = '';
  for (let index = 0; index < 16; index += 1) {
    const value = Math.floor(random() * 32);
    // Guard against a misbehaving source: `random()` is documented as [0, 1),
    // but a value of exactly 1 would index past the alphabet.
    chars += ENCODING.charAt(value >= 32 ? 31 : value);
  }
  return chars;
}
