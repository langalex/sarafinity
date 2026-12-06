/**
 * Traces the preview outline onto the overlay canvas (plan §4, §5.6; M2-5).
 *
 * The in-progress stroke must look like the stroke that will be committed, or
 * the user watches their ink change shape at pen-up. That means the preview has
 * to be built by the **same outline function the tile rasterizer uses**, with
 * the same preset fields — the pressure floor and the nib's direction law — not
 * a constant-width `stroke()`. A single `lineWidth` cannot express a 2.3×
 * direction-dependent width or a pressure taper, so a nib stroke previewed as a
 * full-width bar and turned into a hairline on release.
 *
 * Split from `overlay-stroke.ts` so that file stays the projection rule (which
 * transform, which allocation budget) and this one owns the canvas work. It
 * deliberately routes through {@link outlineOptionsFor} rather than calling
 * `buildOutline` itself: that function owns the coordinate frame (offsets from
 * the stroke's origin, ADR 0012), and a preview built any other way would flatten
 * a deep-zoom stroke for the same reason the tile path would.
 *
 * Cost: one flat polygon and two typed arrays per frame while a stroke is in
 * progress. Bounded by the stroke's own length and the same work the commit does
 * once; the overlay never touches scene tiles or the spatial index (plan §4.2
 * invariant 3).
 */

import type { CameraState } from '../camera/index.ts';
import { buildOutline, layerId, objectId, type PenStroke, type StyleSpec } from '../scene/index.ts';
import { outlineOptionsFor } from './stroke-path.ts';

/** The subset of a 2D context {@link outlineForPreview} traces into. */
export interface OutlineSink {
  beginPath(): void;
  moveTo(x: number, y: number): void;
  lineTo(x: number, y: number): void;
  closePath(): void;
  fill(fillRule?: CanvasFillRule): void;
}

/** What the overlay needs to preview an in-progress stroke (AGENTS.md §6: ≤ 4 parameters). */
export interface PreviewOutlineOptions {
  /** The tool's live samples as flat offsets from the stroke's start. */
  readonly pointsWorld: readonly number[];
  /** The active style; its preset supplies the width laws. */
  readonly style: StyleSpec;
  /** One pressure value per point. Omit for no pressure channel. */
  readonly pressures?: readonly number[] | undefined;
}

/**
 * Wraps the live samples as the stroke the preview is drawn from.
 *
 * The samples are offsets from `(0, 0)`, not absolute world coordinates, so the
 * origin is zero and the outline is built at small magnitudes — exactly the frame
 * `outlineOptionsFor` expects and the one the direction noise floor is tuned for.
 *
 * @param pointsWorld - Flat `[x0, y0, …]` offsets.
 * @param pressures - One value per point, or `undefined`.
 * @returns A stroke-shaped view with no bbox, which the preview never reads.
 */
function previewStroke(
  pointsWorld: readonly number[],
  pressures: readonly number[] | undefined,
): PenStroke {
  let minX = 0;
  let minY = 0;
  let maxX = 0;
  let maxY = 0;
  for (let index = 0; index < pointsWorld.length; index += 2) {
    const x = pointsWorld[index] ?? 0;
    const y = pointsWorld[index + 1] ?? 0;
    minX = Math.min(minX, x);
    minY = Math.min(minY, y);
    maxX = Math.max(maxX, x);
    maxY = Math.max(maxY, y);
  }
  return {
    kind: 'pen',
    id: objectId('preview'),
    layerId: layerId('preview'),
    z: 0,
    bbox: { minXWorld: minX, minYWorld: minY, maxXWorld: maxX, maxYWorld: maxY },
    styleId: 0 as PenStroke['styleId'],
    seed: 0,
    geometry: {
      origin: { xWorld: 0, yWorld: 0 },
      xs: Float32Array.from(pointsWorld.filter((_, index) => index % 2 === 0)),
      ys: Float32Array.from(pointsWorld.filter((_, index) => index % 2 === 1)),
      pressure: pressures === undefined ? null : Float32Array.from(pressures),
    },
  };
}

/**
 * Builds the preview outline and fills it on the overlay.
 *
 * Coordinates are projected to CSS pixels after the device-pixel transform has
 * been installed by the caller, so `dpr` is not applied twice. Preview geometry
 * is *not* smoothed or resampled: doing so would lag the pointer by the smoothing
 * window and make ink feel detached from the pen. The width law, which is what
 * the user is watching for, is identical to the committed stroke's.
 *
 * A single point (a tap) has no direction, so the builder returns nothing and the
 * preview draws nothing rather than guessing at a committed appearance.
 *
 * @param sink - The overlay context.
 * @param camera - The current camera, for the offset → CSS-pixel projection.
 * @param preview - The live samples, the active style, and the pressure channel.
 */
export function outlineForPreview(
  sink: OutlineSink,
  camera: CameraState,
  preview: PreviewOutlineOptions,
): void {
  const { pointsWorld, style, pressures } = preview;
  const outline = buildOutline(
    outlineOptionsFor(previewStroke(pointsWorld, pressures), style.widthWorld, style.preset),
  );
  if (outline.length < 6) {
    return;
  }
  const halfWidth = camera.viewportWidthPx / 2;
  const halfHeight = camera.viewportHeightPx / 2;
  const projectX = (offset: number): number =>
    (offset - camera.centerWorldX) * camera.zoom + halfWidth;
  const projectY = (offset: number): number =>
    (offset - camera.centerWorldY) * camera.zoom + halfHeight;
  sink.beginPath();
  sink.moveTo(projectX(outline[0] ?? 0), projectY(outline[1] ?? 0));
  for (let index = 2; index < outline.length; index += 2) {
    sink.lineTo(projectX(outline[index] ?? 0), projectY(outline[index + 1] ?? 0));
  }
  sink.closePath();
  // Nonzero winding, matching the tile rasterizer: the outline is one closed
  // polygon whose self-overlap at a tight turn must fill, not punch holes.
  sink.fill('nonzero');
}
