/**
 * Pen presets: ink, pencil, marker (plan §7.1 "Variants (ship as presets)", M2-10).
 *
 * A preset is **appearance, not geometry**. All three draw the same centreline
 * with the same variable-width outline; they differ in how that outline is
 * *painted* (opacity, blend) and in how low the pressure taper is allowed to go.
 * That split is why presets live next to the style table rather than in the pen
 * pipeline: the geometry code needs one number from a preset
 * ({@link PenPreset.pressureFloor}) and nothing else.
 *
 * The three, from the plan:
 *
 * - **Ink** — "pressure→width, slight velocity thinning, hard edges." Fully
 *   opaque, `source-over`, a high pressure floor so a light touch still leaves a
 *   confident line. The default, and the one on first launch.
 * - **Pencil** — "pressure→width + opacity". Semantically lighter: a low floor so
 *   a feather touch draws a hairline, and reduced opacity so overlapping passes
 *   build up. (Plan §7.1 suggests grain via a noise stamp; M3's brush atlas is
 *   where a stamp path exists, so a per-point grain here would be a second,
 *   incompatible implementation. The opacity/pressure reading is the part that
 *   ships in M2 and the grain is recorded as M3 work.)
 * - **Marker** — "constant-ish width, multiply blend at low alpha". Ink's
 *   geometry and floor, painted with `multiply`: two overlapping marker strokes
 *   darken each other, which is what a real highlighter does.
 * - **Nib** — a calligraphic pen: a flat face whose stroke width depends on the
 *   direction of travel. Up/right is a thin line, straight up is medium, and
 *   up/left is the thickest. Unlike the other three its identity is *geometry*,
 *   so it is the second preset field the pipeline consumes ({@link PenPreset.nib});
 *   the paint is ink's.
 *
 * Deliberate boundaries:
 *
 * - **A closed set, not a plugin table.** Adding a preset is a product decision
 *   with golden images; the union makes a new one a compile error in every switch
 *   rather than a silently unknown string. The nib's width law lives in
 *   `pen/outline.ts` (`widthFactorAt`), and its face direction is data here.
 * - **Velocity thinning is not implemented.** Plan §7.1 lists it for ink, but the
 *   sample timestamps it needs are carried and unused (`tools/pen-tool.ts`), and
 *   a velocity term without a device measurement to tune it is a number invented
 *   from nothing. It is recorded as unimplemented rather than approximated.
 * - **The blend must survive tile boundaries.** Plan §7.1 warns that a per-object
 *   `globalCompositeOperation` across tiles gives seams. The rasterizer batches a
 *   run of same-style strokes into one composite operation *within* a tile, and
 *   because a tile is flushed to an opaque bitmap after painting, a multiply
 *   stroke crossing a tile boundary multiplies against the same background in
 *   both tiles. That is why multiply is safe here and a cross-tile alpha
 *   accumulation would not be.
 */

import type { NibSpec } from './pen/outline.ts';
import type { BlendMode } from './styles.ts';

export type { NibSpec } from './pen/outline.ts';

/** The presets v1 ships (plan §7.1). */
export type PenPresetId = 'ink' | 'pencil' | 'marker' | 'nib';

/**
 * The nib preset's thin axis: the screen's "up/right" diagonal, at 45°.
 *
 * The world frame is y-down, so up/right on screen is `(1, −1)`, and the face runs
 * along it. `widthFactorAt` projects the stroke's normal onto the face, giving the
 * three-way spread the tool is specified by, with no clamps reached:
 *
 * | travel | fraction of the setting |
 * |---|---|
 * | up/right | 0.00 → the hairline floor (thin) |
 * | up | 0.71 (medium) |
 * | up/left | 1.00 (thick) |
 *
 * The face is stored as a direction, not an angle, so `widthFactorAt` is
 * arithmetic only — no trigonometry in the per-vertex loop that runs inside the
 * tile raster budget. It is a line, not an arrow: a stroke drawn up/right and one
 * drawn down/left are equally thin, because the projection is absolute.
 */
const NIB_FACE: NibSpec = { nibCos: Math.SQRT1_2, nibSin: -Math.SQRT1_2 };

/** One preset's paint settings. */
export interface PenPreset {
  readonly id: PenPresetId;
  /** Human name for the tool UI and `aria-label`. */
  readonly name: string;
  /** One line for the settings UI; also the "what is this?" tooltip. */
  readonly description: string;
  /** Paint opacity, `(0, 1]`. This is *also* the style's opacity for that tool. */
  readonly opacity: number;
  readonly blend: BlendMode;
  /**
   * Smallest fraction of the base width a zero-pressure point keeps.
   *
   * Replaces `outline.ts`'s single constant: a pencil at a feather touch should
   * be a hairline, whereas an ink pen at the same touch should still mark the
   * paper. This is the one preset field the geometry pipeline consumes.
   */
  readonly pressureFloor: number;
  /**
   * For a calligraphic preset, the nib face that makes width direction-dependent.
   *
   * Absent for the round-nib presets (ink, pencil, marker), which is why their
   * width depends only on pressure. Present on `nib`.
   */
  readonly nib?: NibSpec;
}

/**
 * The shipped presets, in the order the settings UI offers them.
 *
 * `as const` and a lookup table rather than a class: presets are data, and a
 * table of three is cheaper to read than three constructors.
 */
export const PEN_PRESETS: readonly PenPreset[] = [
  {
    id: 'ink',
    name: 'Ink',
    description: 'Crisp, opaque line that responds to pressure.',
    opacity: 1,
    blend: 'source-over',
    // A light touch still leaves a readable line: 0.35 of base width.
    pressureFloor: 0.35,
  },
  {
    id: 'pencil',
    name: 'Pencil',
    description: 'Soft graphite that builds up where strokes overlap.',
    opacity: 0.55,
    blend: 'source-over',
    // A feather touch is a hairline, which is what a pencil does.
    pressureFloor: 0.12,
  },
  {
    id: 'marker',
    name: 'Marker',
    description: 'Broad translucent highlighter; overlapping strokes darken.',
    opacity: 0.4,
    blend: 'multiply',
    // Constant-ish width: a light touch still lays a broad band.
    pressureFloor: 0.35,
  },
  {
    id: 'nib',
    name: 'Nib',
    description: 'Calligraphic pen: thin when drawn up/right, thick up/left.',
    // Ink's paint: a calligraphic pen is a shaped mark, not a translucent one.
    opacity: 1,
    blend: 'source-over',
    // Ink's floor, because the nib supplies the width variation; pressure still
    // narrows a light touch the way it does for ink.
    pressureFloor: 0.35,
    nib: NIB_FACE,
  },
];

/** Presets indexed by id, built once. */
const BY_ID: ReadonlyMap<PenPresetId, PenPreset> = new Map(
  PEN_PRESETS.map((preset) => [preset.id, preset]),
);

/**
 * Looks up a preset.
 *
 * @param id - The preset id.
 * @returns The preset.
 * @throws RangeError when the id is not one this build ships. A typoed preset
 *   must not silently fall back to ink: the stroke would then be painted in a
 *   style the user did not choose.
 */
export function penPreset(id: PenPresetId): PenPreset {
  const preset = BY_ID.get(id);
  if (preset === undefined) {
    throw new RangeError(`pen preset: unknown preset ${String(id)}`);
  }
  return preset;
}

/**
 * Reports whether a value is a known preset id.
 *
 * Used by the style table's validator, which receives boundary data (a loaded
 * document) where the type is `unknown` rather than the union.
 *
 * @param value - A candidate from untrusted input.
 * @returns True when it names a shipped preset.
 */
export function isPenPresetId(value: unknown): value is PenPresetId {
  return value === 'ink' || value === 'pencil' || value === 'marker' || value === 'nib';
}

/** The preset a fresh install starts with, and the default style's preset. */
export const DEFAULT_PEN_PRESET: PenPresetId = 'ink';
