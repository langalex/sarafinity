# Architecture

**This document describes the code as it exists today.** It covers M1 (the
infinite canvas) plus the M2 work landed so far: the scene model, ops, undo, the
spatial index, the style table, and the pen geometry pipeline. Modules listed in
the plan's map (§4.1) but not described here do not exist yet. If this doc and
the source disagree, the doc is wrong.

## Status: M2 in progress — scene model and pen geometry

The repository contains the toolchain, the camera, tile math, a tile cache, a
single rAF scheduler, the compositor, pointer/wheel input, a synthetic document
bench, and now:

- **`src/scene/`** — object types, `SceneStore`, ops with inverses, a bounded
  undo stack, an rbush-backed spatial index, a deduplicated style table, and the
  pen pipeline (smoothing → resampling → outline → bbox).
- **ADR 0003** — rbush and fast-check were added, verified, and recorded.

What is still M1-era: **the app does not draw.** There is no tool, no overlay
stroke, no commit path, and the bench rasterizer still draws the synthetic
document rather than scene objects. The pen pipeline produces a `PenStroke`, but
nothing calls `buildPenStroke` from input yet. Those are the remaining M2 tasks
(M2-4, M2-5, M2-7, M2-8) and M2-9 onward. Persistence is M4.

M0-9 (the go/no-go spike review) is **open**: the recorded spike numbers were
measurement artifacts and could not be trusted. M1 and M2 proceed on the
assumption that the plan §2.1 budgets hold, which is a decision, not a
measurement. See `docs/spikes.md`.

## What runs today

```
index.html
  └─ src/app/main.ts            composition root: camera state, wiring
       ├─ src/app/shell.ts      two stacked canvases, touch-action:none
       ├─ src/app/tile-rasterizer.ts   bench document → ImageBitmap tiles
       ├─ src/app/frame.ts      the per-frame body
       ├─ src/input/            gestures + wheel → camera commands
       ├─ src/camera/           projection and camera ops
       ├─ src/render/           tiles, LOD, cache, scheduler, compositor
       └─ src/perf/             refresh rate, HUD, synthetic document
```

`src/app/main.ts` is the only file allowed to import across module boundaries
freely; nothing may import `app` (AGENTS.md §7). It owns exactly one piece of
mutable state — the camera — and delegates the frame body to `frame.ts` so that
booting stays under the 50-line function limit.

`src/scene/` is **not yet wired into the app**: it is a complete, tested module
waiting for the M2 tool and commit-path tasks. That is deliberate — the scene and
the renderer stay decoupled until the tool exists to drive them.

## Modules

### `src/shared/` — pure primitives

`geometry.ts` holds `WorldRect` and the rect algebra (union, intersect, expand,
empty sentinel). `prng.ts` holds the seeded mulberry32 generator that replaces
`Math.random` everywhere (AGENTS.md §6).

Two decisions worth knowing:

- **Touching rects count as intersecting.** An object whose bbox ends exactly on
  a tile boundary must be drawn into the neighbouring tile too, or a one-pixel
  seam appears along tile edges.
- **A zero-area rect is not empty.** A hairline stroke has a zero-area bbox but
  must still be drawn; only an inverted rect (`min > max`) is empty.

### `src/camera/` — projection and camera commands

`transform.ts` holds `CameraState`, `worldToScreen`, `screenToWorld`, and
`clampZoom`. `ops.ts` holds the *transitions*: `zoomToCursor`, `panByScreen`,
`fitToContent`. Splitting them keeps the projection allocation-free on the hot
path while the ops stay individually testable.

- **No rotation term.** Translate + uniform scale only (plan A10).
- **`dpr` does not appear in the projection.** `worldToScreen` returns CSS
  pixels; device-pixel density is applied once at composite time.
- **`zoomToCursor` derives the new center** so the world point under the cursor
  is invariant. The tests assert exactly that at a far world coordinate.
- `fitToContent` is implemented and tested but **not used at boot**: fitting a
  whole document makes strokes sub-pixel, which reads as a blank canvas. It is
  for a future UI action.

### `src/render/` — the tile pipeline

| File | Responsibility |
|---|---|
| `tile-key.ts` | packing `(i, j, lod)`, LOD selection, visible-tile enumeration |
| `viewport.ts` | the camera's world rect |
| `tile-cache.ts` | byte-budgeted LRU of `ImageBitmap`s |
| `scheduler.ts` | the single rAF loop and frame statistics |
| `compositor.ts` | pure blit-list construction (fallback, dedupe, snapping) |
| `canvas-compositor.ts` | the `drawImage` adapter |
| `canvas-layer.ts` | backing-store sizing and the dpr transform |
| `renderer.ts` | the `Renderer` seam, `NullRenderer`, `DebugTileRenderer` |
| `tile-renderer.ts` | the production renderer: draws cached tiles |

Load-bearing rules:

- **World-aligned tiles.** A tile covers `[i·S, (i+1)·S)` with `S = 512 / 2^lod`,
  so panning never invalidates a tile.
- **Keys are packed into one safe integer** with an error on out-of-range input
  rather than aliasing: two tiles sharing a key would silently draw the wrong
  content. The lod is stored twice so a corrupt key is detectable.
- **`idealLod` includes `dpr`** because tiles are device-pixel bitmaps, even
  though the projection does not.
- **Eviction always calls `close()`.** An `ImageBitmap` holds GPU memory the GC
  will not reclaim. A queue that forgets this runs out of memory after twenty
  minutes of panning.
- **A pinned tile is never evicted**, even over budget: the frame being
  composited must be drawable.
- **`has` does not count a hit.** The compositor probes fallback candidates with
  `has`; a merely-considered ancestor must not outrank a tile the frame drew.
- **Fallbacks are deduplicated.** Zoomed in, many ideal tiles share one coarse
  ancestor; drawing it once per child multiplies blit cost for no visual change.
- **Blit rects are snapped to whole device pixels**, and size is derived from
  snapped edges, so neighbours share an exact edge and no seam appears.

### `src/render/scheduler.ts` — one loop, idle when nothing is dirty

Everything that needs the screen to change calls `requestFrame()`; nobody calls
`requestAnimationFrame` directly. The request is idempotent, so fifty calls in
one frame schedule exactly one rAF. The loop stops when nothing asks again
(invariant 9).

`tests/e2e/idle.spec.ts` asserts this against a real Chromium: it wraps rAF,
waits out the boot sample, and requires **zero** further frames over a second.
That test exists because nothing *looks* broken when a drawing app renders
forever — it just drains the battery.

### `src/input/` — input never renders

`gestures.ts` arbitrates pointers; `wheel.ts` normalises trackpad and mouse
input; `samples.ts` narrows DOM event fields; `apply.ts` folds updates into the
camera; `attach.ts` wires listeners.

- **A second finger cancels the first gesture** and starts a pinch. This is palm
  rejection for the stroke: a palm landing mid-stroke voids the stroke rather
  than dragging the camera.
- **A pen owns the gesture**; touch input is ignored while a stylus is down, so
  a resting hand cannot pinch mid-sentence.
- **A pinch is scale about the focal point, then translate by the focal
  movement.** Applying only the scale makes a two-finger drag slide the document
  away from the fingers.
- **ctrl+wheel is zoom**, because that is how browsers report a trackpad pinch.
- Handlers use `offsetX/offsetY`, never `getBoundingClientRect`, and never touch
  a canvas (invariant 1).

### `src/perf/` — instrumentation

`refresh-rate.ts` measures the display cadence rather than hard-coding 16.6 ms:
the median positive delta is snapped to a canonical rate within 10% tolerance.
`hud.ts` renders a throttled readout. `synthetic-document.ts` generates the bench
document deterministically from a seed.

The generator deliberately spreads geometry over a configurable area. The M0-2
spike confined every stroke to a single 512-unit square, so it measured one
pathological tile rather than a document; the bench must not repeat that.

### `src/app/` — composition

`tile-rasterizer.ts` draws the synthetic document into `ImageBitmap`s, working in
tile-local coordinates (plan §5.1) and culling by bbox first (invariant 7). The
filler in `main.ts` is **budgeted** at `RASTER_BUDGET_MS` per frame: a cold cache
otherwise rasterizes every visible tile in one frame, which was measured at
1.2 s for 64 tiles — a 150-frame stall.

Degradation ladder (plan §10.5) is not implemented yet; `?renderer=debug` and
`?renderer=none` exist as diagnostic modes.

### `src/scene/` — object model, ops, undo, pen geometry

`scene` is a leaf: it imports only `shared`, so the renderer may read scene state
and nothing in the scene reaches toward rendering, UI, or persistence.

| File | Responsibility |
|---|---|
| `types.ts` | `SceneObject` union, branded `ObjectId`/`LayerId`, SoA `StrokeGeometry` |
| `ops.ts` | `SceneOp` as data, plus the undo byte accounting |
| `store.ts` | object map + spatial index + revision + dirty bbox, behind one funnel |
| `undo.ts` | bounded two-stack undo/redo over inverse ops |
| `styles.ts` | value-deduplicated `StyleSpec` table |
| `index/spatial-index.ts` | the rbush wrapper and its validation |
| `pen/spline.ts` | centripetal Catmull–Rom, single- and multi-channel |
| `pen/resample.ts` | uniform arc-length resampling |
| `pen/outline.ts` | variable-width closed outline polygon |
| `pen/stroke.ts` | the pipeline entry point: samples → `PenStroke` |

Load-bearing rules:

- **Every mutation goes through `SceneStore` and returns its inverse.** `apply`
  computes the inverse from pre-edit state, so undo and redo are the same code
  path and cannot drift. `add`/`remove` bump the revision and union the dirty
  bbox themselves, so a caller cannot forget invariant 4.
- **The spatial index cannot drift from the object map** because one funnel
  maintains both. The index rejects a `NaN` or inverted bbox at insertion: either
  would make an object present in `get` but invisible to every tile query, which
  reads as a rendering bug.
- **Ops reference whole objects, not field diffs.** Objects are immutable, so an
  undo entry holds the exact reference and restores identity. Only a *remove's*
  inverse retains geometry, which is what the undo byte budget counts.
- **Undo is bounded by 200 entries or 32 MB of retained geometry** (plan §6.5),
  whichever trips first; the newest entry is always kept.
- **Style color is resolved sRGB hex, never a palette index**, so a palette edit
  cannot alter existing artwork (plan §7.6). Hex is validated at intern time
  because the PDF path parses it.
- **Pen pipeline order is thin → smooth → resample → outline.** Smoothing must
  precede resampling: resampling first turns a corner into one vertex among
  collinear neighbours, and a spline through collinear points is a straight line,
  so smoothing silently does nothing. This was a real bug, caught by a test that
  asserted the corner bows.
- **Pressure is smoothed with the same parameterisation as position**
  (`catmullRomChannels`), not independently, or the taper shifts relative to the
  shape. Pressure is never fed through the position spline.
- **The stroke bbox comes from the outline**, so it covers the ink rather than
  the centreline, and it is derived from the float32-rounded geometry so the
  stored points cannot fall outside the stored bbox.

## Dependency direction

```
app     → input, perf, render, camera, shared
input   → camera, shared
render  → camera, perf, shared
camera  → shared
perf    → shared
scene   → shared
shared  → (nothing)
```

No cycles. Cross-module imports go through each module's `index.ts`.

`scene` is complete but **not yet imported by `app`**: the tool and commit path
that will drive it are M2-4/M2-7.

## Testing today

- **Unit** (`vite-plus/test`, `node` env, no DOM): 314 tests across camera,
  shared geometry and PRNG, tile keys and LOD, the tile cache (including
  bitmap-close-on-evict and LRU order), the scheduler (driven by a fake frame
  host — no timers), the compositor, gestures, wheel handling, the synthetic
  generator, and the whole `scene` module.
- **Property** (`fast-check`): store/index consistency under arbitrary
  add/remove sequences and arbitrary query rects; outline containment. These
  guard the invariants example tests can only sample.
- **Perf**: `spatial-index.perf.test.ts` bulk-loads 100k objects and asserts the
  viewport query median. Measured 48.9 ms load, 0.011 ms query p50 (plan §6.3
  budget is 0.3 ms).
- **Type-level**: `types.types.test.ts`. Note that `expectTypeOf` is a runtime
  no-op under `vp test`; the guard that actually bites is a `@ts-expect-error`
  checked by `vp check`.
- **e2e** (Playwright, Chromium): boot and canvas sizing, HUD toggle, drag and
  ctrl+wheel without console errors, and the idle-loop assertions above.
- **No golden-image, fuzz, or canvas raster harness exists yet.** Golden images
  start with M2's pen presets and the M3 brushes; fuzz with M4's parser.

## Glossary

| Term | Meaning |
|---|---|
| **World units** | Document space; 1 unit ≈ 1 pt at 100% zoom. |
| **LOD** | Level of detail; a power-of-two tile resolution level. |
| **Tile** | 512×512 device-pixel cached render of a world-aligned region. |
| **Dirty bbox** | World rect invalidated by an edit; source of tile invalidation. |
| **Bucket** | Fixed world cell grouping objects for storage and lazy loading. |
| **SoA** | Struct of arrays; geometry as parallel `Float32Array`s. |
| **LSN** | Log sequence number; monotonic id for journal records. |
| **Checkpoint** | Compacted rewrite of the document that truncates the journal. |
| **R1 / R2** | Reference iPads: M1/M2 Pro at 120 Hz; M1 Air at 60 Hz. |
| **Golden test** | Pixel/PDF comparison against a reviewed reference artifact. |
| **dpr** | Device pixel ratio. |
| **Outline** | The closed polygon traced from a stroke's centreline and width; what `fill()` paints. |
| **Inverse op** | The op that undoes another; `SceneStore.apply` returns it. |
| **Overscan** | Whole tile rings rendered beyond the viewport so panning reveals no blanks. |
