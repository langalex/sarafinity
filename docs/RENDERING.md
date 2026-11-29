# Rendering

The tile/LOD pipeline as implemented in M1. The normative product intent is plan
§5; this document describes the code.

## The pipeline, one frame

```
scheduler.requestFrame()            any subsystem, idempotent
        │
        ▼
frame body (src/app/frame.ts)
  1. sample refresh rate while booting (30 frames)
  2. ensureVisibleTiles()          budgeted raster fill
  3. renderer.render(ctx, camera)  composite cached tiles
  4. hud.update(...)               throttled to ~4 Hz
        │
        ▼
idle: no further frame unless something calls requestFrame()
```

## Tile identity

A tile is `(i, j, lod)` covering world rect
`[i·S, (i+1)·S) × [j·S, (j+1)·S)` where `S = 512 / 2^lod`.

- **World-aligned, not screen-aligned.** The same world region always maps to the
  same cache entry, which is the entire reason the cache stays warm while
  panning.
- **Packed keys.** `(lod, i, j)` is packed into one safe integer for `Map`
  lookup. Out-of-range indices throw instead of aliasing; a shared key would draw
  the wrong tile silently. The lod is stored in both a high field and the low four
  bits so a corrupt key is detectable.
- **Addressable range** is `i, j ∈ [-2^19, 2^19)` and `lod ∈ [0, 9]`, consistent
  with the plan's ±1e6 world bound at lod 9.

## LOD selection

`idealLod = clamp(floor(log2(zoom × dpr)), 0, 9)`.

`dpr` belongs here even though it is absent from the camera projection: tiles are
device-pixel bitmaps, so a retina display needs one extra LOD step at the same
zoom. `worldToScreen` returns CSS pixels; the compositor applies `dpr` once via
`setTransform`.

## Cache

Byte-budgeted LRU (default 64 MB, plan §5.3). Two invariants:

1. Every eviction calls `close()`. An `ImageBitmap` pins GPU memory the GC will
   not reclaim.
2. Pinned tiles are never evicted, even over budget — the frame being built must
   be drawable.

`get` counts a hit and promotes; `has` does neither. The compositor probes
fallback candidates with `has` so a merely-considered ancestor does not outrank a
tile the frame actually drew.

## Compositing

`buildBlitList` is pure and returns plain data; `compositeFrame` performs the
`drawImage` calls. The split exists so the interesting rules are testable in
`node` with no DOM.

- **Ancestor fallback.** A missing ideal-LOD tile draws its nearest resident
  ancestor scaled up instead of a blank (invariant 8). At lod 0 there is no
  ancestor and the caller falls back to the background.
- **Deduplicated fallbacks.** Zoomed in, many ideal tiles share one coarse
  ancestor; it is drawn once.
- **Device-pixel snapping.** Blit position is snapped and size derived from
  snapped edges, so neighbouring tiles share an exact boundary. Placing tiles on
  fractional pixels makes the browser resample each edge independently and leaves
  a visible 1 px seam.
- **No `save`/`restore` per tile**, no `shadowBlur`, no `filter`, no layout reads.

## Raster budget

Plan §5.4 gives the rasterizer a per-frame slice. `src/app/main.ts` implements
`RASTER_BUDGET_MS = 4`: it fills visible tiles until the deadline, then requests
another frame and returns. Tiles still missing composite from an ancestor in the
meantime.

This is not an optimization, it is a correctness requirement. An unbudgeted cold
fill measured 1.2 s for 64 tiles in Chromium — roughly 150 dropped frames.

## Scene geometry (M2, not yet in the frame path)

The pen pipeline in `src/scene/pen/` produces the polygon a future rasterizer will
fill. It is **not wired into the frame loop yet** — the app still rasterizes the
synthetic bench document. The shape of the work:

```
raw pointer samples
  → thin      drop samples < 0.25 world units apart, keep first and last
  → smooth    centripetal Catmull–Rom, positions and pressure together
  → resample  uniform arc-length step (1 world unit, widened for very long strokes)
  → outline   perpendicular offset both sides, round caps, one closed polygon
  → bbox      from the outline, not the centreline
```

Two order/shape rules with a real bug behind them:

- **Smooth before resample.** Resampling first collapses a corner to a single
  vertex among collinear neighbours, and a spline through collinear points is a
  straight line — smoothing then does nothing visible. A test asserts the
  committed corner bows.
- **Pressure shares the position's parameterisation.** Smoothing the channels
  independently yields different vertex counts and misaligns the taper from the
  shape.

When this reaches the rasterizer it must be one `fill()` per stroke at tile-local
coordinates, with geometry cached per `(objectId, styleRevision)` and regenerated
only on edit (plan §7.1).

## What is not implemented yet

- **Progressive sharpening on zoom** (plan §5.6): no settle timer, no center-out
  refinement ordering. Zoom picks a new ideal LOD immediately; missing tiles
  composite from ancestors.
- **Degradation ladder** (plan §10.5): no overscan reduction, no LOD bias while
  moving, no battery-mode cache shrink. `TileCache.setBudget` exists for it.
- **Worker rasterization**: raster runs on the main thread inside the budget.
- **Direct-vector zoom** (plan §2.3 item 3).
- **Golden seam test** (plan M1-7): the seam rule is implemented and unit-tested
  through `projectBlitRect`, but there is no pixel-level checkerboard golden yet.
