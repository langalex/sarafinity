/**
 * The deduplicated style table (plan §6.1, §7.6; M2-3).
 *
 * A style is `(color, opacity, width, blend)` and is **deduplicated by value**
 * (plan §7.6 "Data model and rendering"). Picking from the palette therefore
 * reuses an existing row most of the time, which is what keeps the style table
 * tiny and the per-object style reference a small integer.
 *
 * Two rules hold this together:
 *
 * - **Color is stored as resolved sRGB hex, never as a palette index.** A palette
 *   change must not alter existing artwork (plan §7.6), so the object's style
 *   records the value the user saw, not a pointer to the swatch they picked.
 * - **The hex is validated at intern time.** The PDF export path parses these
 *   values, so an invalid one fails here — where the caller can be fixed — rather
 *   than at print time in front of a user.
 */

import { isPenPresetId, type PenPresetId } from './presets.ts';
import type { StyleId } from './types.ts';

/** Blend modes the tile rasterizer supports. A closed set, not the DOM's string. */
export type BlendMode = 'source-over' | 'multiply';

/**
 * The properties that identify a style (plan §6.1, §7.6; preset added by M2-10).
 *
 * Plan §7.6 defines the dedupe key as `(color, opacity, width, blend)`. M2-3's
 * task line lists a pen preset as part of the style spec, and M2-10 adds it here:
 * the preset is part of the key because two strokes at the same colour and width
 * but different presets must **not** share an opacity row — a marker's 0.4 and a
 * pencil's 0.55 are properties of the preset, not free-floating numbers, and
 * deduping across presets would let a settings change relabel one as the other.
 */
export interface StyleSpec {
  /** Resolved sRGB color, `#rrggbb`. Lowercase and uppercase are distinct. */
  readonly colorHex: string;
  /** `[0, 1]`; this is the tool's opacity, never a per-swatch value. */
  readonly opacity: number;
  /** Stroke width in world units; always positive. */
  readonly widthWorld: number;
  readonly blend: BlendMode;
  /** The pen preset that produced this style (plan §7.1, M2-10). */
  readonly preset: PenPresetId;
}

/** The id of the first style a fresh table hands out. */
export const DEFAULT_STYLE_ID: StyleId = 1;

const HEX_PATTERN = /^#[0-9a-fA-F]{6}$/;

/**
 * Validates a style, throwing rather than interning something unusable.
 *
 * @param spec - The candidate style.
 * @throws RangeError when a field is out of its domain.
 */
function assertValidSpec(spec: StyleSpec): void {
  if (!HEX_PATTERN.test(spec.colorHex)) {
    throw new RangeError(`style: colorHex must be #rrggbb, got ${spec.colorHex}`);
  }
  if (!Number.isFinite(spec.opacity) || spec.opacity < 0 || spec.opacity > 1) {
    throw new RangeError(`style: opacity must be in [0, 1], got ${String(spec.opacity)}`);
  }
  if (!Number.isFinite(spec.widthWorld) || spec.widthWorld <= 0) {
    throw new RangeError(`style: widthWorld must be positive, got ${String(spec.widthWorld)}`);
  }
  // The preset arrives from a loaded document as well as from the settings UI,
  // so it is boundary data: an unknown name must be refused here, where the
  // caller can be fixed, rather than reaching `penPreset` at raster time.
  if (!isPenPresetId(spec.preset)) {
    throw new RangeError(`style: unknown pen preset ${String(spec.preset)}`);
  }
}

/**
 * Builds the dedupe key for a style.
 *
 * A single string key rather than nested maps: the table is interned per edited
 * stroke, and one `Map` lookup with a precomputed key is the cheapest correct
 * thing. The separator is a character no field can contain — the hex field is
 * pattern-checked and the rest are numbers — so two different styles cannot
 * collide into one key.
 *
 * @param spec - The style to key.
 * @returns A string that is equal only for equal styles.
 */
function styleKey(spec: StyleSpec): string {
  return `${spec.colorHex}|${String(spec.opacity)}|${String(spec.widthWorld)}|${spec.blend}|${spec.preset}`;
}

/**
 * An append-only, value-deduplicated style table.
 *
 * Ids start at {@link DEFAULT_STYLE_ID} and are dense: `id - 1` indexes the
 * array. Density matters because a loaded document supplies a table whose ids
 * the file format already chose, so `define` takes the id rather than assigning
 * one, and a hole would make storage and memory disagree about what id 7 means.
 */
export class StyleTable {
  private readonly specs: StyleSpec[] = [];
  private readonly byKey = new Map<string, StyleId>();

  /**
   * Returns the id for a style, adding it if it is new.
   *
   * @param spec - The style to intern.
   * @returns Its stable id.
   * @throws RangeError when the style is invalid.
   */
  intern(spec: StyleSpec): StyleId {
    assertValidSpec(spec);
    const existing = this.byKey.get(styleKey(spec));
    if (existing !== undefined) {
      return existing;
    }
    const id = this.specs.length + 1;
    this.specs.push(spec);
    this.byKey.set(styleKey(spec), id);
    return id;
  }

  /**
   * Adds a style at an explicitly chosen id, for document load.
   *
   * @param id - The id the file format used; must be the next dense id.
   * @param spec - The style.
   * @throws RangeError when the id would leave a hole or the style is invalid.
   * @throws Error when the id is already defined.
   */
  define(id: StyleId, spec: StyleSpec): void {
    assertValidSpec(spec);
    if (id >= 1 && id <= this.specs.length) {
      throw new Error(`style: id ${String(id)} is already defined`);
    }
    if (id !== this.specs.length + 1) {
      throw new RangeError(
        `style: id ${String(id)} would leave a hole; expected ${String(this.specs.length + 1)}`,
      );
    }
    this.specs.push(spec);
    this.byKey.set(styleKey(spec), id);
  }

  /**
   * Replaces the table with a document's rows, in file order.
   *
   * A loaded document's row order **is** its style id space: the manifest stores
   * style row `i` as id `i`, and every stroke in the file — checkpointed or
   * journaled — names an id in that space. The live table therefore has to
   * become the document's table, not grow alongside it; interning the loaded
   * rows into a table that already holds boot-time rows would shift every id.
   *
   * The caller is responsible for objects already in the scene: their ids refer
   * to the table being replaced, so they must be re-expressed against the new
   * one (the app does this for strokes drawn during the async open).
   *
   * @param specs - The document's style rows, in file order.
   * @throws RangeError when a row is invalid; the table is then unchanged.
   */
  adopt(specs: readonly StyleSpec[]): void {
    // Validate the whole batch before mutating, so a bad row cannot leave the
    // table half-adopted and the scene referencing rows that do not exist.
    for (const spec of specs) {
      assertValidSpec(spec);
    }
    this.specs.length = 0;
    this.byKey.clear();
    for (const spec of specs) {
      const id = this.specs.length + 1;
      this.specs.push(spec);
      this.byKey.set(styleKey(spec), id);
    }
  }

  /**
   * The table's rows in id order, which is the order the manifest stores.
   *
   * @returns A snapshot of the rows; mutating it cannot change the table.
   */
  toSpecs(): readonly StyleSpec[] {
    return [...this.specs];
  }

  /**
   * Looks up a style by id.
   *
   * @param id - The style id.
   * @returns The style, or `undefined` when no such id was interned.
   */
  get(id: StyleId): StyleSpec | undefined {
    return this.specs[id - 1];
  }

  /** Number of distinct styles. */
  size(): number {
    return this.specs.length;
  }

  /**
   * The widest `widthWorld` in the table, or `0` when it is empty.
   *
   * The eraser's candidate query needs an upper bound on how far ink can extend
   * from a stroke's centreline (plan §7.3): the bbox pass must be a superset of
   * every stroke the exact distance test could accept, or the eraser misses
   * strokes intermittently. Pressure only narrows a stroke, so the table's
   * maximum base width is a sound bound.
   *
   * @returns The maximum width in world units, or `0` for an empty table.
   */
  maxWidthWorld(): number {
    let max = 0;
    for (const spec of this.specs) {
      if (spec.widthWorld > max) {
        max = spec.widthWorld;
      }
    }
    return max;
  }
}
