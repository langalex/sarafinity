/**
 * The pen tool: a gesture becomes a committable stroke (plan §7, M2-4, M2-6).
 *
 * This is the object behind the `Tool` interface in plan §7. It owns exactly one
 * piece of state — the samples of the stroke in progress — and nothing else. It
 * does not touch the scene, the renderer, or the overlay canvas; the caller
 * decides when to commit and what to draw. That separation is what keeps the tool
 * testable without a DOM and what stops a tool from growing a renderer
 * dependency (AGENTS.md §7).
 *
 * Three rules the tests pin down:
 *
 * - **A tap commits nothing.** Plan §6.6 and §7.1 describe a stroke as a path;
 *   what a one-sample dot should look like (a round cap of the active width? a
 *   bigger stamp?) is a product decision that has not been taken. Refusing is
 *   honest; inventing a dot silently is not.
 * - **A non-finite sample voids the stroke.** Committing the healthy prefix
 *   would draw a stroke shorter than the gesture the user made, and dropping the
 *   bad sample and continuing draws a straight line across the gap. Both are
 *   lies about input the tool cannot represent.
 * - **Pressure is all-or-nothing per stroke, decided by the first sample.** A
 *   hybrid device or a coalesced batch that dropped a field must not produce a
 *   stroke whose width dissolves halfway through. If the stroke starts without
 *   pressure it stays flat; if it starts with pressure, a later gap carries the
 *   last known value forward.
 */

import {
  DEFAULT_WORLD_PER_PX,
  buildPenStroke,
  type LayerId,
  type ObjectId,
  type PenStroke,
} from '../scene/index.ts';
import type { PenPresetId, StyleId } from '../scene/index.ts';

/**
 * One pointer sample in world units.
 *
 * `timeMs` is carried even though the current pipeline does not read it: M2-6's
 * velocity taper and M3's speed-responsive brushes need it, and retrofitting a
 * timestamp into every sample producer later is a wider change than carrying it
 * now.
 */
export interface PenSample {
  readonly xWorld: number;
  readonly yWorld: number;
  /** Normalized `[0, 1]`; absent means the pointer has no pressure. */
  readonly pressure?: number;
  /** Input timestamp in milliseconds, on any monotonic clock. */
  readonly timeMs: number;
}

/** Identity and style the tool stamps onto every stroke it commits. */
export interface PenToolOptions {
  /** Mints a fresh id per committed stroke. Must be deterministic in tests. */
  readonly nextId: () => ObjectId;
  readonly layerId: LayerId;
  readonly z: number;
  readonly styleId: StyleId;
  /** Stroke width in world units, from the tool settings (plan §7.5). */
  readonly widthWorld: number;
  /** Seed stored on the stroke for deterministic re-rasterization (plan §7.2). */
  readonly seed: number;
  /**
   * The pen preset, which decides the pressure floor (M2-10).
   *
   * Passed straight through to the stroke builder so the committed outline, its
   * bbox, and the outline the rasterizer rebuilds all use one floor.
   */
  readonly preset: PenPresetId;
  /**
   * World units per device pixel at the moment of commit, `1 / (zoom × dpr)`.
   *
   * A callback rather than a value because the tool lives across gestures and
   * the camera moves between them: a stroke drawn at 20× needs roughly
   * twenty times the world-space detail of the same stroke drawn at 1×.
   * The scene builder resamples at this spacing, so the committed centreline
   * keeps about one vertex per rendered pixel. Absent means the 1:1 baseline
   * (a caller with no camera, such as the bench).
   */
  readonly worldPerPx?: () => number;
}

/**
 * Shortest gesture, in device pixels, that becomes a stroke rather than a tap.
 *
 * Screen-space, like the stroke pipeline's own thresholds: at deep zoom a
 * world-fixed 0.5-unit threshold is thousands of pixels of travel, so a
 * deliberate line at 16384× would be rejected as a tap (ADR 0012). The value is
 * below what a deliberate line covers and above the jitter of a finger held
 * still on glass.
 */
const MIN_TRAVEL_PX = 0.5;

/** A sample as the stroke pipeline consumes it. */
interface RawSample {
  readonly xWorld: number;
  readonly yWorld: number;
  readonly pressure?: number;
}

/**
 * Collects pointer samples into a stroke.
 *
 * Not reusable across concurrent strokes by design: one tool instance means one
 * drawing pointer, which matches plan §8.1's "reject a second drawing pointer
 * while one stroke is active". The recognizer in `input/` enforces that; the
 * tool has no way to represent two.
 */
export class PenTool {
  private readonly options: PenToolOptions;
  private samples: PenSample[] = [];
  private active = false;
  /** Whether the stroke in progress carries a pressure channel. */
  private hasPressure = false;
  /** The most recent pressure seen, carried across a sample that omitted it. */
  private lastPressure = 0;
  /**
   * Flat `[x0, y0, …]` preview, maintained alongside the sample list.
   *
   * The overlay reads this every frame while drawing. Rebuilding it from
   * `samples` would allocate one array per point per frame, which is the
   * hot-loop allocation invariant 6 forbids (AGENTS.md §10).
   */
  private preview: number[] = [];
  /**
   * The preview's pressure channel, one value per preview point.
   *
   * Parallel to {@link preview} and maintained with it so the overlay can rebuild
   * the preset's real geometry each frame without walking `samples` (which would
   * allocate per point per frame — AGENTS.md §10).
   */
  private previewPressuresBuffer: number[] = [];

  constructor(options: PenToolOptions) {
    if (!Number.isFinite(options.widthWorld) || options.widthWorld <= 0) {
      throw new RangeError(`pen tool width must be positive, got ${String(options.widthWorld)}`);
    }
    this.options = options;
  }

  /**
   * Starts a stroke at the first sample.
   *
   * @param sample - The pointer-down position, in world units.
   * @throws RangeError when the sample contains a non-finite value.
   */
  begin(sample: PenSample): void {
    // A begin while a stroke is active is a lost pointer-up, not a gesture: the
    // input layer guarantees one pointer. Reset rather than throw so a missed
    // event cannot wedge the tool permanently.
    this.reset();
    this.assertFinite(sample);
    this.active = true;
    this.hasPressure = sample.pressure !== undefined;
    this.lastPressure = sample.pressure ?? 0;
    this.pushSample(sample);
  }

  /**
   * Appends a coalesced batch of pointer samples.
   *
   * Called once per frame from the rAF callback with every sample the browser
   * coalesced, not once per event (plan §5.5, §8.1).
   *
   * @param batch - Samples newer than the last appended, in input order.
   * @throws RangeError when any sample is non-finite; the stroke is voided.
   */
  update(batch: readonly PenSample[]): void {
    if (!this.active) {
      return;
    }
    try {
      for (const sample of batch) {
        this.assertFinite(sample);
        this.pushSample(sample);
      }
    } catch (error) {
      // Void the stroke rather than commit a truncated one. Rethrowing after the
      // reset means the caller still learns about the bad input.
      this.reset();
      throw error;
    }
  }

  /**
   * Lifts the pen and returns the committed stroke, if there is one.
   *
   * The final sample is appended before building, so the ink reaches the pen
   * lift rather than stopping at the last move event.
   *
   * @param sample - The pointer-up position, in world units.
   * @returns The stroke to add to the scene, or `undefined` for a tap or when no
   *   stroke was active.
   * @throws RangeError when the final sample is non-finite or the geometry is
   *   rejected by the pipeline.
   */
  end(sample: PenSample): PenStroke | undefined {
    if (!this.active) {
      return undefined;
    }
    try {
      this.assertFinite(sample);
      this.pushSample(sample);
    } catch (error) {
      this.reset();
      throw error;
    }
    const samples = this.samples;
    this.reset();
    // Read at commit, for the same reason the resample step is: the threshold is
    // screen-space and the camera may have zoomed since the gesture began.
    const worldPerPx = this.options.worldPerPx?.() ?? DEFAULT_WORLD_PER_PX;
    if (samples.length < 2 || travelWorld(samples) < MIN_TRAVEL_PX * worldPerPx) {
      return undefined;
    }
    return this.build(samples);
  }

  /**
   * Discards the stroke in progress.
   *
   * Called for a `pointercancel`, a second pointer landing (palm rejection), or
   * a tool switch. Idempotent: cancelling an idle tool does nothing.
   */
  cancel(): void {
    this.reset();
  }

  /** True while a stroke is being collected. */
  isActive(): boolean {
    return this.active;
  }

  /** Number of samples collected for the stroke in progress. */
  sampleCount(): number {
    return this.samples.length;
  }

  /**
   * The stroke in progress as flat `[x0, y0, …]` world pairs.
   *
   * The overlay traces this directly. The returned array belongs to the tool and
   * is dropped, not mutated, on the next sample — a caller must not retain it.
   *
   * @returns The preview polyline; empty when no stroke is active.
   */
  previewPoints(): readonly number[] {
    return this.preview;
  }

  /**
   * The in-progress stroke's pressure channel, one value per preview point.
   *
   * The overlay needs it to preview the preset's geometry: without pressure the
   * preview would be a constant-width line, so a pressure-tapered or
   * direction-dependent stroke (the nib, M2-10) would change shape at pen-up —
   * the ink you see while drawing must be the ink you get. Returns `undefined`
   * for a stroke with no pressure channel (a mouse or a flat preset), which the
   * outline builder treats as full width.
   *
   * @returns One value per preview point, or `undefined` when there is none.
   */
  previewPressures(): readonly number[] | undefined {
    if (!this.hasPressure) {
      return undefined;
    }
    return this.previewPressuresBuffer;
  }

  /** Runs the geometry pipeline over a completed gesture. */
  private build(samples: readonly PenSample[]): PenStroke {
    const { id, layerId, z, styleId, widthWorld, seed, preset } = {
      id: this.options.nextId(),
      layerId: this.options.layerId,
      z: this.options.z,
      styleId: this.options.styleId,
      widthWorld: this.options.widthWorld,
      seed: this.options.seed,
      preset: this.options.preset,
    };
    // Read at commit, not at construction: the camera may have zoomed between
    // gestures, and a value captured at boot would store every stroke at the
    // resolution of whatever zoom the app happened to start at.
    const worldPerPx = this.options.worldPerPx?.();
    return buildPenStroke(
      {
        id,
        layerId,
        z,
        styleId,
        widthWorld,
        seed,
        preset,
        ...(worldPerPx === undefined ? {} : { worldPerPx }),
      },
      samples.map(toRawSample),
    );
  }

  private pushSample(sample: PenSample): void {
    const pressure = this.resolvePressure(sample);
    this.samples.push(pressure === undefined ? sample : { ...sample, pressure });
    this.preview.push(sample.xWorld, sample.yWorld);
    // One entry per preview point, so the two channels stay index-aligned. A
    // stroke with no pressure channel still records full width here; the getter
    // hides it so callers cannot mistake it for stylus data.
    this.previewPressuresBuffer.push(pressure ?? 1);
  }

  /**
   * Decides whether this sample contributes a pressure value.
   *
   * A stroke that begins without pressure stays flat; a stroke that began with
   * pressure carries the last known value across a sample that omitted it, so a
   * dropped field cannot taper the stroke to a hairline.
   */
  private resolvePressure(sample: PenSample): number | undefined {
    if (!this.hasPressure) {
      return undefined;
    }
    if (sample.pressure !== undefined) {
      this.lastPressure = sample.pressure;
    }
    return this.lastPressure;
  }

  /**
   * Rejects a sample the pipeline cannot represent.
   *
   * A `NaN` coordinate propagates into the outline, then the bbox, then the
   * R-tree, where it breaks pruning for every later query — the failure mode
   * `spatial-index.ts` documents. The first boundary the data crosses is the
   * only cheap place to stop it.
   */
  private assertFinite(sample: PenSample): void {
    if (!Number.isFinite(sample.xWorld) || !Number.isFinite(sample.yWorld)) {
      throw new RangeError(
        `pen tool sample is not finite: (${String(sample.xWorld)}, ${String(sample.yWorld)})`,
      );
    }
    if (sample.pressure !== undefined && !Number.isFinite(sample.pressure)) {
      throw new RangeError(`pen tool pressure is not finite: ${String(sample.pressure)}`);
    }
  }

  private reset(): void {
    this.samples = [];
    this.preview = [];
    this.previewPressuresBuffer = [];
    this.active = false;
    this.hasPressure = false;
    this.lastPressure = 0;
  }
}

/** Sum of the chord lengths between consecutive samples. */
function travelWorld(samples: readonly PenSample[]): number {
  let total = 0;
  for (let index = 1; index < samples.length; index += 1) {
    const previous = samples[index - 1];
    const current = samples[index];
    if (previous === undefined || current === undefined) {
      continue;
    }
    total += Math.hypot(current.xWorld - previous.xWorld, current.yWorld - previous.yWorld);
  }
  return total;
}

/** Converts a tool sample to the pipeline's raw form, omitting absent pressure. */
function toRawSample(sample: PenSample): RawSample {
  return sample.pressure === undefined
    ? { xWorld: sample.xWorld, yWorld: sample.yWorld }
    : { xWorld: sample.xWorld, yWorld: sample.yWorld, pressure: sample.pressure };
}
