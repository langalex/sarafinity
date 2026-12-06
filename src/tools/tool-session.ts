/**
 * The commit path: gesture → scene object → dirty tiles (plan M2-7, M2-8).
 *
 * This is the seam where the three otherwise-independent pieces meet:
 * {@link PenTool} produces geometry, `SceneStore` owns it and reports its
 * dirty bbox, and the tile math turns that bbox into tiles to re-rasterize. A
 * caller (the app's input wiring) drives it and draws; the session never touches
 * a canvas (AGENTS.md §7, plan §4.2 invariant 1).
 *
 * Why a session and not just "call the store from the input handler":
 *
 * - **The commit must be atomic.** Add the object and push its inverse as one
 *   step, or an undo between them leaves the store and the history disagreeing.
 * - **The dirty bbox is derived, not reported.** The session unions the dirty
 *   bbox the store already tracks with the tiles derived from the stroke's own
 *   bbox, so a caller cannot commit ink and forget to invalidate it (invariant 4).
 * - **Tiles, not a bbox, cross the boundary.** The raster queue wants tile
 *   addresses; converting the bbox here is what stops each caller from
 *   re-deriving the same math and disagreeing at the edges.
 *
 * Invalidation happens at the **ideal LOD for the camera at commit time**, which
 * is the LOD the user is looking at. Coarser LODs are handled the same way when
 * they are visible — see `tilesInvalidatedBy` and the plan's M2-8 note: stale
 * cache entries at other LODs are regenerated lazily rather than eagerly.
 */

import type { CameraState } from '../camera/index.ts';
import { idealLod, tilesInvalidatedBy, type TileKey } from '../render/index.ts';
import type {
  LayerId,
  ObjectId,
  PenStroke,
  SceneStore,
  StyleId,
  StyleSpec,
  StyleTable,
  UndoStack,
} from '../scene/index.ts';
import type { WorldRect } from '../shared/index.ts';
import { PenTool, type PenSample } from './pen-tool.ts';

/** What a commit produced, for the caller that has to repaint. */
export interface CommitResult {
  /** The committed stroke, or `undefined` when the gesture was a tap or was voided. */
  readonly stroke: PenStroke | undefined;
  /** The stroke's world bbox, for LODs other than the commit-time ideal. */
  readonly dirtyWorld: WorldRect;
  /** Tiles at the commit-time ideal LOD that must be re-rasterized. */
  readonly dirtyTiles: readonly TileKey[];
}

export interface ToolSessionOptions {
  readonly store: SceneStore;
  readonly undo: UndoStack;
  readonly styles: StyleTable;
  /** The active tool's style row (plan §7.6: colour is per tool). */
  readonly styleId: StyleId;
  /** Mints a fresh object id per commit. */
  readonly nextId: () => ObjectId;
  readonly layerId: LayerId;
  readonly z: number;
  /** Read at commit time so invalidation uses the LOD the user is looking at. */
  readonly camera: () => CameraState;
  /**
   * Resolves the active style before each gesture, when the caller's settings can
   * change between strokes (M2-14).
   *
   * Absent for a caller with a fixed style — the session then keeps `styleId` for
   * its whole life. The app supplies it so the tray's changes take effect on the
   * next stroke without `tools` importing `tool-settings`.
   */
  readonly resolveStyleId?: () => StyleId;
}

/** The result of a gesture that committed nothing; a shared value, not fresh state. */
const NO_COMMIT: CommitResult = {
  stroke: undefined,
  dirtyWorld: {
    minXWorld: Number.POSITIVE_INFINITY,
    minYWorld: Number.POSITIVE_INFINITY,
    maxXWorld: Number.NEGATIVE_INFINITY,
    maxYWorld: Number.NEGATIVE_INFINITY,
  },
  dirtyTiles: [],
};

/**
 * Drives the pen tool and commits its output into the scene.
 *
 * One session owns one tool and one scene. Switching tools (M2-9 onward) means
 * constructing a session with a different tool; nothing here is tool-specific
 * beyond the width lookup, which comes from the style table.
 */
export class ToolSession {
  private readonly options: ToolSessionOptions;
  /**
   * The current style id.
   *
   * Mutable because the tray changes it between gestures (M2-14). It is read
   * once per commit, so a change can never reach a stroke already in the store:
   * the stroke recorded the style row it was built with (plan §7.6 "Changing
   * color never alters existing artwork").
   */
  private currentStyleId: StyleId;
  private tool: PenTool;

  constructor(options: ToolSessionOptions) {
    this.options = options;
    this.currentStyleId = options.styleId;
    this.tool = this.buildTool(options.styleId);
  }

  /**
   * Switches the style the next stroke uses.
   *
   * The pen tool is rebuilt because it caches the width it was constructed with.
   * The in-progress stroke belongs to the gesture that started it, so this
   * cancels any stroke in flight rather than silently re-styling it midway: the
   * tray is a between-gestures control, and a mid-gesture change means a caller
   * made a mistake this refuses rather than hides.
   *
   * Because the style also encodes a zoom-dependent width (ADR 0008),
   * `activeStyle` deliberately does **not** call this while a stroke is active.
   * That is what stops a pinch or wheel zoom during a stroke from looking like a
   * style change and cancelling the ink.
   *
   * @param styleId - A row already interned in the style table.
   * @throws Error when the id was never interned, which would commit an
   *   unrenderable stroke.
   */
  setStyleId(styleId: StyleId): void {
    this.requireStyle(styleId);
    if (styleId === this.currentStyleId) {
      return;
    }
    this.tool.cancel();
    this.currentStyleId = styleId;
    this.tool = this.buildTool(styleId);
  }

  /**
   * Re-reads the active style before a gesture, when the caller supplies one.
   *
   * This is how the app's per-tool settings reach the session without `tools`
   * importing `tool-settings` (AGENTS.md §7). The callback is expected to intern
   * on demand and return an id; it must be cheap, because it runs once per
   * stroke rather than once per sample.
   */
  private syncStyle(): void {
    const resolve = this.options.resolveStyleId;
    if (resolve === undefined) {
      return;
    }
    this.setStyleId(resolve());
  }

  /** Builds the pen tool for a style row. */
  private buildTool(styleId: StyleId): PenTool {
    const style = this.requireStyle(styleId);
    return new PenTool({
      nextId: this.options.nextId,
      layerId: this.options.layerId,
      z: this.options.z,
      styleId,
      widthWorld: style.widthWorld,
      // A per-session seed is enough for the pen: nothing in the pen pipeline
      // draws random values yet. M3's jittered brushes take a per-stroke seed
      // from here, and it must be deterministic, so it is derived from the id
      // at build time rather than from a clock.
      seed: 0,
      preset: style.preset,
      // The tool is rebuilt only when the style changes, but its resolution has
      // to follow the camera. A callback read at commit is what lets one tool
      // instance store a 20×-zoom stroke at 20× the world-space detail of a 1×
      // one without being reconstructed on every zoom.
      worldPerPx: () => worldPerPxAt(this.options.camera()),
    });
  }

  /**
   * Starts a stroke.
   *
   * Also the point a settings change is picked up: the style is resolved here,
   * once per gesture, so a colour chosen while a stroke was in flight cannot
   * re-style that stroke midway. Resolving at commit instead would let a caller
   * change colour mid-gesture and get one stroke painted in a style the user
   * never saw on the overlay.
   *
   * @param sample - The pointer-down position in world units.
   */
  begin(sample: PenSample): void {
    this.syncStyle();
    this.tool.begin(sample);
  }

  /**
   * Appends a coalesced batch of samples.
   *
   * @param samples - Samples newer than the last appended, in input order.
   */
  update(samples: readonly PenSample[]): void {
    this.tool.update(samples);
  }

  /**
   * Lifts the pen and commits.
   *
   * @param sample - The pointer-up position in world units.
   * @returns The commit result; `stroke` is absent for a tap or a cancelled
   *   gesture, and `dirtyTiles` is then empty.
   * @throws RangeError when a sample is non-finite or the geometry is rejected.
   */
  end(sample: PenSample): CommitResult {
    const stroke = this.tool.end(sample);
    if (stroke === undefined) {
      return NO_COMMIT;
    }
    // Add and record the inverse as one step. `apply` computes the inverse from
    // pre-edit state, so undo and redo are the same code path (store.ts).
    const inverse = this.options.store.apply({ kind: 'add', object: stroke });
    this.options.undo.push(inverse);
    // The store already unioned the stroke's bbox into its dirty rect; converting
    // the stroke's own bbox at the current LOD is the same set of tiles, derived
    // without a second read of mutable state.
    const lod = idealLod(this.options.camera());
    return {
      stroke,
      dirtyWorld: stroke.bbox,
      dirtyTiles: tilesInvalidatedBy(stroke.bbox, lod),
    };
  }

  /** Discards the stroke in progress. */
  cancel(): void {
    this.tool.cancel();
  }

  /** True while a stroke is being collected. */
  isDrawing(): boolean {
    return this.tool.isActive();
  }

  /** The in-progress stroke as flat world `[x0, y0, …]` pairs, for the overlay. */
  previewPoints(): readonly number[] {
    return this.tool.previewPoints();
  }

  /**
   * The in-progress stroke's pressure channel, one value per preview point.
   *
   * Forwarded from the pen tool so the overlay can rebuild the preset's real
   * width while drawing; `undefined` for a pointer that reports no pressure.
   *
   * @returns One value per preview point, or `undefined`.
   */
  previewPressures(): readonly number[] | undefined {
    return this.tool.previewPressures();
  }

  /**
   * The active style, for the overlay preview.
   *
   * Resolves through the caller's style callback first, because the overlay
   * previews the colour the *next* stroke will use: a tray change must show up in
   * the preview immediately, not only once a gesture starts. That is also why the
   * preview and the commit cannot disagree — both read the same resolution.
   *
   * **While a stroke is in flight this does not re-resolve.** The frame body
   * calls this every frame to draw the overlay, and the style resolver now
   * depends on the camera zoom (ADR 0008: the width is screen-space). Re-resolving
   * mid-gesture would produce a different style id on a zoom, and `setStyleId`
   * cancels the stroke in flight — a zoom would silently erase the line under the
   * pen. The stroke keeps the style it began with, which is also what it will be
   * committed with; the preview scales that committed world width by the current
   * zoom, so it still tracks the screen at any zoom.
   *
   * @throws Error when the style id was never interned; the constructor already
   *   checks this, so a throw here means the table was mutated out from under
   *   the session.
   */
  activeStyle(): StyleSpec {
    if (!this.tool.isActive()) {
      this.syncStyle();
    }
    return this.requireStyle(this.currentStyleId);
  }

  private requireStyle(styleId: StyleId): StyleSpec {
    const style = this.options.styles.get(styleId);
    if (style === undefined) {
      throw new Error(`tool session: style ${String(styleId)} is not in the table`);
    }
    return style;
  }
}

/**
 * World units per device pixel for a camera.
 *
 * `worldToScreen` maps one world unit to `zoom` CSS pixels, and a device pixel is
 * `1 / dpr` of a CSS pixel, so one device pixel covers `1 / (zoom × dpr)` world
 * units. The scene pipeline turns this into its resample spacing, which is why a
 * zoomed-in stroke stores proportionally more vertices.
 *
 * The guard mirrors the one on the width conversion in `app/drawing.ts`: a
 * mis-wired camera must not hand `NaN` to the geometry builder, which would
 * refuse the commit and lose the user's stroke.
 *
 * @param camera - The camera at commit.
 * @returns A finite positive scale, or 1 when the camera is degenerate.
 */
function worldPerPxAt(camera: CameraState): number {
  const scale = camera.zoom * camera.dpr;
  if (!Number.isFinite(scale) || scale <= 0) {
    return 1;
  }
  return 1 / scale;
}
