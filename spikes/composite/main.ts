/**
 * M0-3 — Composite spike.
 *
 * Answers plan §2.2 and §5.3: can we composite ~20 resident `ImageBitmap` tiles
 * per frame at the display's native rate, and does runtime refresh-rate
 * detection (the `src/perf` module) report the right number on R1 (120 Hz) and
 * R2 (60 Hz)?
 *
 * The frame loop here is *deliberately* a local copy rather than the production
 * scheduler: M1 builds the real single-rAF loop with `RequestFrame()` wake
 * discipline. Spikes must not become the architecture.
 *
 * Budget: p95 ≤ 8.3 ms on R1, ≤ 16.6 ms on R2 for the composite alone.
 *
 * URL parameters: tiles=20 frames=600 seed=42
 */

import { detectRefreshRate, frameBudgetMs } from '../../src/perf/index.ts';
import { formatSummary, mountSpikePage } from '../lib/harness.ts';
import { createRng, intParam, parseSeed } from '../lib/prng.ts';
import { summarise } from '../lib/stats.ts';

const TILE_SIZE_PX = 512;

/**
 * Renders one tile into an `ImageBitmap`.
 *
 * `transferToImageBitmap` lives on `OffscreenCanvas`, not `HTMLCanvasElement` —
 * which is also the right primitive here, since plan §5.3 specifies
 * `ImageBitmap` + `transferToImageBitmap()` to avoid a copy, and plan §11.2 lists
 * `OffscreenCanvas` as available on iPadOS 17+.
 */
function makeTileBitmap(seed: number): ImageBitmap {
  const canvas = new OffscreenCanvas(TILE_SIZE_PX, TILE_SIZE_PX);
  const ctx = canvas.getContext('2d');
  if (ctx === null) {
    throw new Error('composite spike: 2d context unavailable');
  }
  const rng = createRng(seed);
  // Faintly tinted, high-frequency content: an empty black tile would let the
  // GPU shortcut the blit and understate the cost.
  ctx.fillStyle = `hsl(${String(rng.range(0, 360))} 40% 22%)`;
  ctx.fillRect(0, 0, TILE_SIZE_PX, TILE_SIZE_PX);
  ctx.strokeStyle = 'rgba(255,255,255,0.35)';
  for (let i = 0; i < 200; i += 1) {
    ctx.beginPath();
    ctx.moveTo(rng.range(0, TILE_SIZE_PX), rng.range(0, TILE_SIZE_PX));
    ctx.lineTo(rng.range(0, TILE_SIZE_PX), rng.range(0, TILE_SIZE_PX));
    ctx.stroke();
  }
  return canvas.transferToImageBitmap();
}

function run(): void {
  const page = mountSpikePage(
    'M0-3 · Tile composite',
    'Composites a grid of resident ImageBitmap tiles while panning, and measures ' +
      'frame time plus the detected display refresh rate. Record p50/p95 frame ms ' +
      'and whether the detected Hz matches the device.',
  );

  const params = new URLSearchParams(location.search);
  const tileCount = intParam(params, 'tiles', 20, 4, 64);
  const frameTarget = intParam(params, 'frames', 600, 60, 5000);
  const seed = parseSeed(params.get('seed'));

  const canvas = document.createElement('canvas');
  canvas.width = 1024;
  canvas.height = 768;
  canvas.style.width = '100%';
  page.root.append(canvas);
  const ctx = canvas.getContext('2d');
  if (ctx === null) {
    page.status('canvas 2d context unavailable');
    return;
  }

  const bitmaps: ImageBitmap[] = [];
  for (let i = 0; i < tileCount; i += 1) {
    bitmaps.push(makeTileBitmap(seed + i));
  }

  const frameTimes: number[] = [];
  const refreshSamples: number[] = [];
  let lastTimestamp = 0;
  let panPx = 0;

  const frame = (timestampMs: number): void => {
    if (lastTimestamp !== 0) {
      frameTimes.push(timestampMs - lastTimestamp);
    }
    if (refreshSamples.length < 120) {
      refreshSamples.push(timestampMs);
    }
    lastTimestamp = timestampMs;

    // Pan the tile field by one pixel per frame, wrapping — this is the
    // steady-state composite path during a pan (plan §4.2 invariant 3).
    panPx = (panPx + 1) % TILE_SIZE_PX;
    ctx.setTransform(1, 0, 0, 1, 0, 0);
    ctx.fillStyle = '#0b0b10';
    ctx.fillRect(0, 0, canvas.width, canvas.height);

    const columns = Math.ceil(Math.sqrt(tileCount));
    let drawn = 0;
    for (let row = 0; drawn < tileCount; row += 1) {
      for (let column = 0; column < columns && drawn < tileCount; column += 1) {
        const bitmap = bitmaps[drawn];
        if (bitmap !== undefined) {
          ctx.drawImage(bitmap, column * TILE_SIZE_PX - panPx, row * TILE_SIZE_PX);
        }
        drawn += 1;
      }
    }

    if (frameTimes.length < frameTarget) {
      page.status(`Frame ${String(frameTimes.length)} / ${String(frameTarget)}…`);
      requestAnimationFrame(frame);
      return;
    }

    const refreshHz = detectRefreshRate(refreshSamples);
    const budget = refreshHz === undefined ? undefined : frameBudgetMs(refreshHz);
    const summary = summarise(frameTimes);

    page.report([
      {
        label: 'Detected refresh rate',
        value: refreshHz === undefined ? 'unknown' : `${String(refreshHz)} Hz`,
        note: 'compare with the device spec (120 Hz R1, 60 Hz R2)',
      },
      {
        label: 'Frame budget',
        value: budget === undefined ? '—' : `${budget.toFixed(2)} ms`,
      },
      {
        label: 'Frame time',
        value: formatSummary(summary, 'ms'),
        note: `${String(tileCount)} tiles of 512²`,
      },
      {
        label: 'Dropped frames',
        value:
          budget === undefined ? '—' : String(frameTimes.filter((ms) => ms > budget * 1.5).length),
        note: 'frames over 1.5x budget',
      },
      { label: 'Seed', value: String(seed) },
    ]);
    page.status('Done.');
  };

  page.status('Running…');
  requestAnimationFrame(frame);
}

run();
