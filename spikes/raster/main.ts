/**
 * M0-2 — Tile raster spike.
 *
 * Plan §2.1 budget: ≤ 4 ms of main-thread raster time per frame on R1, ≤ 6 ms
 * on R2, at most 1–2 tiles per frame. Plan §5.4 says what gets drawn per tile:
 * pen outlines filled once, text via `fillText`, plus bucket query and culling.
 *
 * This measures the honest cost of filling N variable-width stroke outlines and
 * M text blocks into a 512² tile, repeated enough times to get a stable p50/p95.
 * It excludes the spatial-index query, which M1 owns.
 *
 * URL parameters (all optional, so a run is reproducible from the address bar):
 *   strokes=2000  points=48  texts=200  tiles=20  seed=42
 */

import { mountSpikePage, formatSummary } from '../lib/harness.ts';
import { createRng, intParam, parseSeed } from '../lib/prng.ts';
import { buildStroke, traceOutline, type SyntheticStroke } from '../lib/stroke-geometry.ts';
import { summarise } from '../lib/stats.ts';

const TILE_SIZE_PX = 512;
const TEXT_SAMPLE = 'The quick brown fox jumps over the lazy dog';

interface Config {
  readonly strokes: number;
  readonly points: number;
  readonly texts: number;
  readonly tiles: number;
  readonly seed: number;
}

function readConfig(): Config {
  const params = new URLSearchParams(location.search);
  return {
    strokes: intParam(params, 'strokes', 2000, 1, 20000),
    points: intParam(params, 'points', 48, 4, 2000),
    texts: intParam(params, 'texts', 200, 0, 5000),
    tiles: intParam(params, 'tiles', 20, 1, 200),
    seed: parseSeed(params.get('seed')),
  };
}

function buildStrokes(config: Config): SyntheticStroke[] {
  const rng = createRng(config.seed);
  const built: SyntheticStroke[] = [];
  for (let i = 0; i < config.strokes; i += 1) {
    built.push(
      buildStroke(rng, {
        pointCount: config.points,
        widthPx: rng.range(3, 22),
        areaPx: TILE_SIZE_PX,
      }),
    );
  }
  return built;
}

/** Rasterizes one tile's worth of content. Returns elapsed ms. */
function rasteriseTile(
  ctx: CanvasRenderingContext2D,
  strokes: readonly Path2D[],
  textPositions: readonly { x: number; y: number }[],
): number {
  ctx.setTransform(1, 0, 0, 1, 0, 0);
  ctx.clearRect(0, 0, TILE_SIZE_PX, TILE_SIZE_PX);
  ctx.fillStyle = 'rgb(20,20,24)';
  ctx.fillRect(0, 0, TILE_SIZE_PX, TILE_SIZE_PX);
  ctx.fillStyle = 'rgb(232,232,240)';

  const started = performance.now();
  for (const path of strokes) {
    ctx.fill(path);
  }
  ctx.font = '18px system-ui, sans-serif';
  for (const position of textPositions) {
    ctx.fillText(TEXT_SAMPLE, position.x, position.y);
  }
  // Force the glyph/path work to be submitted before stopping the clock.
  ctx.getImageData(0, 0, 1, 1);
  return performance.now() - started;
}

function run(): void {
  const page = mountSpikePage(
    'M0-2 · Tile raster',
    'Fills N variable-width stroke outlines plus M text blocks into a 512² Canvas2D ' +
      'tile. Record p50 and p95 raster ms. Budget: ≤4 ms on R1, ≤6 ms on R2.',
  );
  const config = readConfig();

  const canvas = document.createElement('canvas');
  canvas.width = TILE_SIZE_PX;
  canvas.height = TILE_SIZE_PX;
  page.root.append(canvas);
  const ctx = canvas.getContext('2d', { willReadFrequently: true });
  if (ctx === null) {
    page.status('canvas 2d context unavailable');
    return;
  }

  const strokes = buildStrokes(config);
  const paths = strokes.map((stroke) => traceOutline(new Path2D(), stroke.outline));

  const textRng = createRng(config.seed ^ 0x9e3779b9);
  const textPositions = Array.from({ length: config.texts }, () => ({
    x: textRng.range(0, TILE_SIZE_PX),
    y: textRng.range(20, TILE_SIZE_PX),
  }));

  page.status(`Warming up (${String(config.strokes)} strokes, ${String(config.texts)} texts)…`);

  // One throwaway pass so JIT and glyph caching do not pollute the sample.
  rasteriseTile(ctx, paths, textPositions);

  const samples: number[] = [];
  for (let i = 0; i < config.tiles; i += 1) {
    samples.push(rasteriseTile(ctx, paths, textPositions));
    page.status(`Tile ${String(i + 1)} / ${String(config.tiles)}…`);
  }

  const summary = summarise(samples);
  const perStrokeUs = (summary.mean * 1000) / config.strokes;
  const perTextUs = config.texts > 0 ? (summary.mean * 1000) / config.texts : 0;

  page.report([
    {
      label: 'Raster time',
      value: formatSummary(summary, 'ms'),
      note: `${String(config.tiles)} tiles`,
    },
    { label: 'p95 vs R1 budget (4 ms)', value: summary.p95 <= 4 ? 'PASS' : 'OVER' },
    { label: 'p95 vs R2 budget (6 ms)', value: summary.p95 <= 6 ? 'PASS' : 'OVER' },
    { label: 'Per stroke (mean)', value: `${perStrokeUs.toFixed(2)} µs` },
    { label: 'Per text block (mean)', value: `${perTextUs.toFixed(2)} µs` },
    { label: 'Strokes per tile', value: String(config.strokes) },
    { label: 'Text blocks per tile', value: String(config.texts) },
    { label: 'Points per stroke', value: String(config.points) },
    { label: 'Seed', value: String(config.seed), note: 'reproduces this geometry' },
  ]);
  page.status('Done.');
}

run();
