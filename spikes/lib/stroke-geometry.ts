/**
 * Synthetic pen-stroke geometry for the raster spike (M0-2).
 *
 * Produces a closed variable-width outline polygon per stroke, which is what the
 * real pen rasterizer will fill (plan §7.1). Spikes may be throwaway code, but
 * if they measure the wrong primitive the numbers are worthless — a spike that
 * measures `strokeRect` tells us nothing about a pen.
 */

import type { Rng } from './prng.ts';

export interface SyntheticStroke {
  /** Flat polygon points in tile-local pixels: `[x0, y0, x1, y1, ...]`. */
  readonly outline: Float32Array;
  /** Representative width in pixels, for reporting only. */
  readonly widthPx: number;
}

export interface StrokeOptions {
  readonly pointCount: number;
  readonly widthPx: number;
  readonly areaPx: number;
}

/**
 * Builds one variable-width stroke as a closed outline polygon.
 *
 * The path is a seeded random walk confined to the area; each vertex is offset
 * perpendicular to the local tangent on both sides by half the width, which is
 * the same construction the pen tool uses (plan §7.1). Width varies along the
 * stroke to mimic pressure.
 *
 * @param rng - Seeded generator; identical seed ⇒ identical geometry.
 * @param options - Point count, nominal width, and the square area to fill.
 * @returns The outline polygon plus its nominal width.
 */
export function buildStroke(rng: Rng, options: StrokeOptions): SyntheticStroke {
  const { pointCount, widthPx, areaPx } = options;
  const half = areaPx / 2;

  const xs = new Float32Array(pointCount);
  const ys = new Float32Array(pointCount);
  let x = rng.range(-half, half);
  let y = rng.range(-half, half);
  let heading = rng.range(0, Math.PI * 2);

  for (let i = 0; i < pointCount; i += 1) {
    heading += rng.range(-0.45, 0.45);
    x += Math.cos(heading) * 6;
    y += Math.sin(heading) * 6;
    if (Math.abs(x) > half || Math.abs(y) > half) {
      heading += Math.PI;
      x = Math.max(-half, Math.min(half, x));
      y = Math.max(-half, Math.min(half, y));
    }
    xs[i] = x;
    ys[i] = y;
  }

  return {
    outline: buildOutline(xs, ys, widthPx, rng),
    widthPx,
  };
}

/** Offsets the path left then right, closing the polygon at both caps. */
function buildOutline(xs: Float32Array, ys: Float32Array, widthPx: number, rng: Rng): Float32Array {
  const count = xs.length;
  const outline = new Float32Array(count * 4);
  let cursor = 0;

  // Left side, forward.
  for (let i = 0; i < count; i += 1) {
    const offset = perpendicular(xs, ys, i);
    const pressure = 0.55 + rng.next() * 0.9;
    const halfWidth = (widthPx * pressure) / 2;
    outline[cursor] = (xs[i] ?? 0) + offset.nx * halfWidth;
    outline[cursor + 1] = (ys[i] ?? 0) + offset.ny * halfWidth;
    cursor += 2;
  }
  // Right side, backward — closes the polygon without a separate segment.
  for (let i = count - 1; i >= 0; i -= 1) {
    const offset = perpendicular(xs, ys, i);
    const pressure = 0.55 + rng.next() * 0.9;
    const halfWidth = (widthPx * pressure) / 2;
    outline[cursor] = (xs[i] ?? 0) - offset.nx * halfWidth;
    outline[cursor + 1] = (ys[i] ?? 0) - offset.ny * halfWidth;
    cursor += 2;
  }
  return outline;
}

/** Unit normal at vertex `i`, from the neighbouring vertices. */
function perpendicular(xs: Float32Array, ys: Float32Array, i: number): { nx: number; ny: number } {
  const prev = Math.max(0, i - 1);
  const next = Math.min(xs.length - 1, i + 1);
  const dx = (xs[next] ?? 0) - (xs[prev] ?? 0);
  const dy = (ys[next] ?? 0) - (ys[prev] ?? 0);
  const length = Math.hypot(dx, dy) || 1;
  return { nx: -dy / length, ny: dx / length };
}

/**
 * Traces an outline into a `Path2D`, using tile-local coordinates.
 *
 * Plan §5.1: rasterize in tile-local space to preserve float precision, so the
 * spike does the same and its cost is comparable to the real rasterizer.
 *
 * @param path - The path to extend.
 * @param outline - Flat `[x0, y0, ...]` polygon.
 * @returns The same path, for chaining.
 */
export function traceOutline(path: Path2D, outline: Float32Array): Path2D {
  for (let i = 0; i < outline.length; i += 2) {
    const x = outline[i] ?? 0;
    const y = outline[i + 1] ?? 0;
    if (i === 0) {
      path.moveTo(x, y);
    } else {
      path.lineTo(x, y);
    }
  }
  path.closePath();
  return path;
}
