# Rendering

The tile/LOD pipeline as implemented through M2 (tiles, LOD, cache, compositing,
scene rasterization, invalidation, overlay). The normative product intent is plan
§5; this document describes the code.

## The pipeline, one frame

```
scheduler.requestFrame()            any subsystem, idempotent
        │
        ▼
frame body (src/app/frame.ts)
  1. sample refresh rate while booting (30 frames)
  2. drainDirtyTiles()             edited ink first, budgeted
  3. ensureVisibleTiles()          newly revealed tiles, budgeted raster fill
  4. renderer.render(ctx, camera)  composite cached tiles
  5. drawOverlay()                 in-progress stroke or eraser cursor
  6. hud.update(...)               throttled to ~4 Hz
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

## Scene geometry (M2, in the frame path)

The pen pipeline in `src/scene/pen/` produces the polygon the scene rasterizer
fills. It is wired into the frame loop: the default app rasterizes scene objects,
and the synthetic document is bench-only (`?mode=bench`).

The document's paper is `CANVAS_BACKGROUND` (`#FFFFFF`, ADR 0007): the per-tile
fill, the composite clear, and the diagnostic renderers all use that one value, so
a tile that has not rasterized yet is the same colour as its neighbours. The
overlay cursor's idle and active rings are darkened to read on a light surface.

The shape of the work:

```
raw pointer samples
  → thin      drop samples < 0.25 device pixels apart, keep first and last
  → smooth    centripetal Catmull–Rom, positions and pressure together
  → resample  uniform arc-length step (1 device pixel at commit zoom, widened
              for very long strokes)
  → outline   perpendicular offset both sides, round caps, one closed polygon
  → bbox      from the outline, not the centreline
```

**The pipeline's spatial units are device pixels at commit zoom, not world
units.** `worldPerPx = 1 / (zoom × dpr)` is read at commit and both the thinning
threshold and the resample step scale by it. The distinction is load-bearing: a
step fixed at one *world* unit stores vertices sixteen screen pixels apart at
16× zoom, and the outline then draws a visible chain of straight segments where
the user drew a curve. Scaling by `worldPerPx` makes a stroke store roughly one
vertex per device pixel of the tile it rasterizes into, so the same on-screen
path has the same detail at every zoom. A caller with no camera (the bench, a
test) gets `worldPerPx = 1`, the 100% CSS-pixel baseline, which is the old
fixed-step behaviour.

**The base width is screen-space.** The tool's width setting is in CSS pixels
(`widthPx`); the app divides it by the camera zoom when it interns the style, so
`widthWorld = widthPx / zoom` (ADR 0008). A stroke drawn at 4× zoom therefore
stores a quarter of its setting in world units and looks the same thickness on
screen as one drawn at 1×. The conversion happens once, at the gesture boundary;
raster and composite never read the live zoom to scale a committed stroke, which
is what keeps tiles world-aligned and a stroke identical after pan, zoom, and
reload.

Four order/shape rules with a real bug behind them:

- **Smooth before resample.** Resampling first collapses a corner to a single
  vertex among collinear neighbours, and a spline through collinear points is a
  straight line — smoothing then does nothing visible. A test asserts the
  committed corner bows.
- **Pressure shares the position's parameterisation.** Smoothing the channels
  independently yields different vertex counts and misaligns the taper from the
  shape.
- **A round cap always sweeps a half-turn counter-clockwise.** The two rim
  points at an end are exactly antipodal, so the fan's direction is fixed by the
  polygon's winding and must not be inferred from the angle between them.
  Deriving it from `endAngle − startAngle` looks equivalent, but that delta is
  `±π` up to floating point; reading its sign picked the inward half for about
  one stroke direction in seven, which at a large diameter reads as the end of
  the stroke flipped or rotated. The cap now sweeps a constant `+π` from the
  first rim point, and `caps.test.ts` checks every direction at three widths
  that no cap vertex lands inside the stroke's half-width.
- **The cap fan's segment count is fixed and generous — 32, not six.** A fan of
  straight segments inscribes a polygon inside the true cap circle. Six segments
  put the flat spots 3.4% of the radius inside it: one device pixel on a 32 px
  half-width and more as the width setting rises, so a wide stroke ended in a
  visibly faceted, blunt tip while the overlay's native round cap looked smooth.
  Thirty-two segments push the flat spots below a tenth of a device pixel at the
  widest setting (64 px at dpr 2). The count is world-fixed rather than
  zoom-derived because the stored outline is resolution-independent: the same
  polygon is rebuilt at every LOD, and a count that varied would change the cap's
  extent between the commit-time bbox and the raster fill.

**Direction comes from a chord only if the chord can carry one.** Geometry is
stored as `Float32Array`, so at world ±1e5 a quantum is ~0.008 and at ±1e6 it is
~0.06. The resampler emits about one vertex per device pixel, which at high zoom
is *below* that quantum: a chord of one quantum in one axis and nothing in the
other has a perpendicular 90° off the stroke. Averaged into the end vertex's
mitre it rotated both rim points and the whole cap by half that error — a wide
stroke ended in a step. `outline.ts` now compares each chord against a
float32-derived noise floor (`magnitude · 2^-21`, four to eight quanta) and uses
the nearest leg that clears it. When *no* leg clears it — the whole path is
quantised — the longest available baseline is used rather than nothing, because
returning a constant normal would flatten the stroke into one straight band.
`caps.test.ts` pins both the far-origin cap and the fully-quantised path.

The rasterizer builds a per-tile draw plan (paint order, style-run batching,
cull) and fills every stroke with one `fill('nonzero')` at tile-local
coordinates. Geometry is rebuilt per tile rather than cached per object: a tile's
candidate set is small after culling, and the cache the plan calls for
(`objectId, styleRevision`) is a measurement-driven optimisation with no
measurement behind it yet. The plan is plain data, so it is asserted without a
canvas in `tile-draw-plan.test.ts`.

## Invalidation

An edit produces a dirty world bbox. ADR 0004 fixes *which* tiles that bbox
re-rasterizes: the ideal LOD at the edit's time plus its cached ancestors, with
coarser levels regenerated lazily on demand.

Two paths consume the dirty rect, and both must read it in the same order:

1. **Commit / erase.** `ToolSession.end` and `EraserTool.onErase` read the stroke
   bboxes from the store and queue the tiles.
2. **Undo / redo.** Discard the stored rect, apply the op, then read the rect the
   op produced. Reading before the mutation invalidates the *previous* edit's
   tiles — a bug that showed up as two undos in a row re-rasterizing the wrong
   region, and is now covered by `drawing-undo-invalidation.test.ts`.

The eraser cursor is drawn on the overlay, not into tiles: a ring is transient
feedback and must never trigger rasterization (invariant 3).

A **whole-drawing clear** ("Erase all") and its undo/redo do not go through the
rect path at all. The union of every stroke's bbox can cover the world bound, so
at a coarse LOD `pushRect` would enumerate millions of tiles. ADR 0011 fixes the
rule: flush the cache (`TileCache.clear`) and drop the queue, then let the frame
body's pan fill re-rasterize what is visible. A bulk history entry is recognised
by its op count (`UndoStack.undoOpCount`/`redoOpCount` > 1), so a single-stroke
undo keeps ADR 0004's rect rule.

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
