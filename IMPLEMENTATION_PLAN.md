# Sarafinity — Implementation Plan

**Status:** Draft v0.2  
**Product:** Web-based infinite-canvas drawing app  
**Primary target (launch gate):** **iPad with M1 or later** (iPad Air 5th gen+, iPad Pro 11" 3rd gen+, iPad Pro 12.9" 5th gen+), Safari, Apple Pencil. Desktop Chromium is the development target. Android tablets are best-effort secondary support, not a launch gate.  
**Core promise:** pan/zoom at native refresh rate, crisp vector output at rest, tools that feel immediate, and documents that stay fast even when large.

### Decisions locked for v1 (v0.2)

| Decision | Consequence in this plan |
|---|---|
| **No third-party file import** — only this app’s own `.srfn` documents | File format, validation, and open path are single-format. No PSD/Procreate/SVG/AI parsers. |
| **Minimum device: iPad with M1 or later** | M1 iPad Pro (120 Hz) and iPad Air M1 (60 Hz) are the reference devices. Older iPads are unsupported. Android support is best-effort; no mid-range Android device gates a milestone. |
| **No cloud sync, no accounts, no collaboration** | Local-first only. Op log is kept for undo/persistence, not as a sync substrate. No server, auth, or CRDT work. |
| **Print export is in scope** | First-class print/PDF output path (M5), with a dedicated page-layout UI and high-DPI tiled rendering. |
| **No canvas rotation** | Two-finger rotation gesture is explicitly disabled; document stays axis-aligned. |


---

## 1. Scope and assumptions

### 1.1 What we are building

A local-first drawing app with:

- an infinite, pannable/zoomable canvas;
- vector document model (strokes, brush strokes, text), rendered through a tile cache;
- several pens and brushes plus a text tool;
- **child-simple color selection** from a curated palette — one tap, no dialog (§7.6);
- append-only persistence that autosaves to the device and survives crashes;
- import/export of documents so work is not trapped in browser storage;
- print/PDF export at print quality.

### 1.2 Assumptions

| # | Assumption | Status |
|---|---|---|
| A1 | “Open any file quickly” means **any document produced by this app** (`.srfn`). Third-party formats (PSD, Procreate, AI, SVG import) are **out of scope**. | **Decided** |
| A2 | Single-user, single active tab per document. **No cloud sync, no accounts, no collaboration.** | **Decided** |
| A3 | Working document sizes: **10k–250k objects, 10MB–500MB files**. | Assumed; validate in M0 |
| A4 | Supported browsers: **iPadOS 17+ Safari on M1+ iPads** (launch gate), desktop Chromium for development, Android 10+ Chrome best-effort. Firefox and desktop Safari are unsupported. | Launch gate decided; Android level assumed |
| A5 | World coordinates bounded to roughly **±1,000,000 world units**, zoom range **0.02×–16384×**. | Tuned post-M2: ceiling raised from 256× by ADR 0012 |
| A6 | The app ships as a **PWA** (installable, offline app shell). A native wrapper (Capacitor) is a contingency only if the web platform proves unable to meet the file or perf bar. | Assumed |
| A7 | Fonts used for document text are **bundled open-source fonts**; system fonts are a fallback, not a fidelity guarantee. | Assumed |
| A8 | Layers exist in the **file format and model from day one**, but the v1 UI may expose only one layer. | Assumed |
| A9 | **Print/PDF export is a v1 feature** — page layout, tiling, and high-DPI rendering are part of the milestone plan (M5), not a post-launch addition. | **Decided** |
| A10 | **No canvas rotation.** The document is axis-aligned at all times. | **Decided** |
| A11 | **Color UX is a curated palette (16 + black/white), one tap, no modal**; a full color wheel, hex entry, and eyedropper are not v1. Audience includes children. | **Decided** |

### 1.3 Non-goals for v1

Shapes, selection/transform of arbitrary objects, layer UI, collaboration, cloud sync, accounts, third-party file import (PSD/Procreate/SVG/AI), animation, filters/effects, plugin API, canvas rotation, native installers, **color wheel / hex input / eyedropper / per-swatch opacity**. These can be added on top of the architecture; they must not shape v1.

---

## 2. The performance contract

“Always 60fps” is not a wish — it is a set of budgets, scheduling rules, and measurements. Write them down, instrument them, and gate milestones on them.

### 2.1 Targets

**Reference devices (launch gate):**

- **R1 — iPad Pro 11" or 12.9" with M1/M2 (ProMotion, variable 24–120 Hz)** — the hardest target: 8.3 ms budget.
- **R2 — iPad Air with M1 (60 Hz)** — the floor: 16.6 ms budget, but a slower GPU/raster profile. iPad 9th gen and older, and all Android tablets, are unsupported or best-effort.

| Metric | Target | Measured on |
|---|---|---|
| Frame time while panning/zooming (cached tiles) | p95 ≤ 8 ms on R1 (120 Hz); p95 ≤ 12 ms on R2 (60 Hz); no frame > 50 ms | R1, R2 |
| Frame time while drawing | p95 ≤ 8 ms on R1; ≤ 12 ms on R2; overlay stroke never blocks on tile work | R1, R2 |
| Input-to-ink latency | ≤ 2 display frames (≈17 ms on R1, ≈33 ms on R2) | R1 with Apple Pencil (high-speed camera or timestamp instrumentation) |
| Tile raster budget | ≤ 4 ms of main-thread time per frame on R1; ≤ 6 ms on R2; max 1–2 tiles/frame | in-app HUD |
| Time to crisp image after zoom stops | ≤ 250 ms (progressive sharpening allowed) | visual test + HUD |
| Open 10MB file → first vector paint | < 250 ms | R1, R2 |
| Open 100MB file → first vector paint | < 750 ms | R1, R2 |
| Open 500MB file → first vector paint | < 1.5 s on R1; < 2.5 s on R2 | R1, R2 |
| Edit committed → journal persisted | ≤ 500 ms (debounced) | instrumentation |
| Peak memory, 500MB document | ≤ 400 MB RSS-equivalent; tile cache ≤ 96 MB; decoded-object cache ≤ 100 MB | Safari memory tooling on iPad |
| Idle CPU | rAF stopped when nothing is dirty | HUD |

These are engineering targets to validate in M0 with real devices. If a target is impossible on R2, **degrade quality, never the frame rate**: lower LOD, fewer brush details while moving, reduce tile overscan. Android tablets get the same degradation ladder but are not allowed to lower the bar for iPad.

### 2.2 What “60fps” means on 120 Hz devices

On M1/M2 iPad Pros, `requestAnimationFrame` fires at the display’s adaptive rate (120 Hz under ProMotion, and it can dip to 24/30/60 Hz when idle or thermally limited). A 16.6 ms frame is already a dropped frame at 120 Hz. Budget **8.3 ms** for pan/zoom there, and **detect the actual refresh rate at runtime** — read it via `requestAnimationFrame` timestamp deltas over ~30 frames at startup and on focus. Budget `frameBudget = 1000 / measuredRefresh` rather than hard-coding 16.6 ms. If the measured rate falls (thermal throttling, low-power mode), degrade proactively instead of dropping frames.

### 2.3 The crispness contract

Cached tiles are bitmaps; bitmaps cannot be infinitely crisp. The honest contract:

1. **While static:** output is rendered from vector data at the current device-pixel density. No visible pixelation at any zoom (after ≤250 ms refinement).
2. **While actively zooming:** cached LOD tiles may be bilinearly upscaled by at most 2×, which looks mildly soft during motion, never blocky. The in-progress ink stroke is always drawn vector-crisp on the overlay.
3. **Optional “crisp zoom” mode:** for documents below a visible-object threshold (e.g. 5k visible objects) or on desktop, draw vectors directly every frame while zooming. Benchmark before enabling by default.

If the product requirement is literally “zero softness even during a pinch gesture”, that is achievable only by rendering vectors every frame during zoom — budget for it as an alternative renderer mode, and accept a lower object-count ceiling.

---

## 3. Key decisions (ADR summary)

| Area | Decision | Why | Alternatives / revisit trigger |
|---|---|---|---|
| Rendering | **Canvas2D tiled renderer first**, behind a `Renderer` interface | Canvas2D is fastest to build, works everywhere (including Safari workers), handles vector paths/text well | WebGL2 when profiling shows Canvas2D is the bottleneck for brushes or object counts; WebGPU later |
| Scene representation | Plain vector objects, geometry in typed arrays, style/font tables | Compact, deterministic re-raster, editable | CRDT graph (not needed — no sync) |
| Spatial index | In-memory **R-tree (rbush)** + persistent **cell → object directory** | Fast viewport queries; persistent grid enables lazy loading without reading the whole file | Quadtree; benchmark both only if rbush shows up in profiles |
| Tiles | **World-aligned LOD pyramid**, 512 device-pixel tiles, LRU cache | Panning blits bitmaps; LOD bounds bitmap resolution; world-aligned avoids re-raster on every pan | Screen-space tiles (re-raster constantly — rejected) |
| Threading | Main thread: input, camera, compositing. Workers: file I/O, parsing, optional tile raster | Keeps input latency low; Safari-safe without SharedArrayBuffer | Document worker owning scene + raster (Figma-style) if main-thread raster misses budgets |
| Persistence | Custom append-only binary `.srfn`, fixed footer + summary index, journal + checkpoint (ADR 0009) | Fast open, crash safety, cheap appends, and full control over lazy loading | SQLite/WASM on OPFS (journal/transactions for free, but bigger binary + format lock-in); revisit if format code becomes a time sink |
| File access | **OPFS-first** via worker `FileSystemSyncAccessHandle`; File System Access API only as desktop Chromium enhancement | `showSaveFilePicker` does not exist on iPad Safari; OPFS does | Native wrapper for direct Files/iCloud access |
| Print export | **Dedicated tiled high-DPI render pass → PDF (vector paths + embedded fonts) and raster fallback** | Print quality demands vector-accurate output at 300–600 DPI, far beyond screen LODs | Screenshot-based print (rejected: pixelated at print DPI) |
| Text editing | DOM `<textarea>` overlay; text remains a vector model object | Real input handling, IME, selection, caret for free | Custom canvas caret (rejected for v1) |
| Undo | Command/op log with inverse ops; bounded by count and bytes | Simple, supports persistence and lazy-loaded objects | Full state snapshots (too large) |
| UI framework | Vite + TypeScript strict + Svelte for chrome only | Tiny runtime; render loop stays framework-free | React/Vue equally viable; do not put scene state in framework reactivity |
| Rust/WASM | **Not in M1.** Introduce only if M4 profiles justify it (codec and/or brush raster), behind a stable flat-buffer ABI; keep a TS fallback | Boundary/compile/debug cost is real; premature Rust slows iteration | Trigger: parse >100ms of a 100MB index, or brush raster >4ms/tile on R1 |
| SharedArrayBuffer | Avoid in v1 | Requires COOP/COEP headers, complicates Safari deployment, unclear payoff | Revisit with a dedicated render worker if copying is the bottleneck |
| Testing | Vitest + Playwright (Chromium) + manual iPad matrix (R1 + R2) | Safari-on-device behavior cannot be fully automated | Add macOS `safaridriver` smoke tests where CI permits |

---

## 4. Architecture at a glance

```
┌──────────────────────────────────────────────────────────────────────┐
│ DOM UI (Svelte): toolbar, color/size, dialogs, perf HUD             │
├──────────────────────────────────────────────────────────────────────┤
│ Input pipeline  →  ToolManager  →  SceneStore (ops, undo)            │
│  (pointer events)      │                 │                           │
│                        │                 ├─→ SpatialIndex (rbush)    │
│                        │                 └─→ dirty bbox              │
│                        ▼                                            │
│ Camera  ─────────→ RenderScheduler (single rAF loop)                 │
│                        │                                            │
│                        ├─→ TileCompositor  → <canvas id="scene">     │
│                        ├─→ OverlayCanvas   → <canvas id="overlay">   │
│                        └─→ TileQueue       → TileRasterizer          │
│                                              (main, later worker)    │
├──────────────────────────────────────────────────────────────────────┤
│ PersistenceService → IO Worker → OPFS / imported File / download    │
│                     Parse Worker (decode buckets, indexes)           │
└──────────────────────────────────────────────────────────────────────┘
```

Two stacked canvases are deliberate:

- **Scene canvas:** tiles only, re-composited when the camera or tiles change.
- **Overlay canvas:** the in-progress stroke, eraser cursor, selection handles, text-edit affordances. Cheap to clear and redraw; never forces tile work.

### 4.1 Module map

```
src/
  app/            bootstrap, feature detection, lifecycle, PWA
  camera/         camera state, gesture math, clamping, coordinate transforms
  scene/          object types, SceneStore, ops, undo, styles, layers
  scene/index/    rbush wrappers, bucket index, hit testing
  render/         renderer interface, tile cache, LOD math, scheduler,
                  compositor, rasterizer, simplification, text raster
  input/          pointer normalization, coalescing, gesture arbitration,
                  palm rejection, keyboard
  tools/          Tool interface, pen, brush, eraser, text, hand
  persist/        format codec, journal, checkpoint, manifest, OPFS, import/export
  workers/        io.worker.ts, parse.worker.ts, raster.worker.ts (later)
  ui/             Svelte components, toolbar, dialogs, HUD
  perf/           marks, budgets, synthetic document generators, debug overlay
  wasm/           optional Rust crate + TS fallback (M4+)
tests/            unit, golden-image, format fuzz, Playwright perf
docs/             this plan, format spec, device lab checklist
```

### 4.2 The ten invariants that protect the frame budget

Everything in the codebase must respect these. Code review should reject violations.

1. **Input handlers never render.** They append samples, update camera targets, or dispatch tool state. Drawing happens in the rAF callback.
2. **One rAF, one frame.** Exactly one scheduled frame loop. No nested rAFs, no `setTimeout`-driven animation, no library animation loop.
3. **Committed geometry is never redrawn per frame during pan/zoom.** Only cached tiles are composited. The in-progress stroke lives on the overlay.
4. **Every model edit produces a dirty world-space bbox.** That bbox invalidates only intersecting cached tiles; rasterization is queued, never synchronous.
5. **No synchronous I/O, parsing, or decompression on the main thread.** Everything file-related runs in workers.
6. **No allocation in hot loops.** Reuse typed arrays, vectors, tile keys, and draw lists. Profile allocations, not just time.
7. **Cull and simplify before drawing.** Query the spatial index for the tile/viewport; simplify geometry to the current LOD tolerance.
8. **Missing tiles never block.** Show a coarser cached LOD (scaled) or the background while the correct tile renders.
9. **rAF stops when idle.** Rendering on demand saves battery and thermal headroom on tablets.
10. **Any feature that can break 1–9 sits behind a feature flag and is benchmarked on device.** Includes fancy brushes, live eraser, shadows, filters, live text reflow.

---
## 5. Rendering — how 60fps and infinite crisp zoom are actually achieved

### 5.1 Coordinates and precision

World space is defined in **CSS-independent world units** (1 unit ≈ 1 pt on screen at 100%). A stroke at any position and zoom maps to screen pixels through the camera matrix:

```
screen = (world − camera.center) * zoom * dpr + viewportOrigin
```

Camera transform is applied at composite time (`ctx.setTransform`), not baked into stored geometry.

**Float precision guard:** with Float32 geometry coordinates and a world bound of ±1e6, the quantum at the far edge is roughly 1e-1 units; at 256× zoom that is ~25 px — unacceptable. Mitigations, in order (implemented by ADR 0012 via per-stroke origin-relative geometry):

1. Store geometry in world coordinates as Float32 (compact), but **rasterize tiles in tile-local coordinates** (subtract tile origin before building paths). This keeps full precision where it matters.
2. For very high zoom (≥ 32×), apply a **local origin offset** per tile/viewport when drawing text and small glyph geometry.
3. Keep the stated world bound. If larger canvases are needed, raise geometry to Float64 at midpoint coordinates or introduce a sparse chunk-coordinate system (revisit only if users complain).

Write a unit test that strokes a 1-unit-wide line near (1e6, 1e6) at 256× and asserts it stays 256 device px wide. ADR 0012 adds the deep-zoom equivalent at 16384× with origin-relative storage.

### 5.2 Tile model

- Tile size: **512 world-aligned units = 512 device pixels at LOD 0**, i.e. 512×512 canvas per tile. (512 is a good Safari texture/canvas size; validate on device.)
- Tiles align to world space: tile `(i, j, lod)` covers `[i·S, (i+1)·S) × [j·S, (j+1)·S)` where `S = 512 / 2^lod`.
- **LOD** is derived from zoom: `lod = clamp(floor(log2(zoom × dpr)), MIN_LOD, MAX_LOD)`; choose the level that makes one world unit map to 1–2 device pixels. ADR 0012: the pyramid runs from lod -6 (the 0.02× floor) to lod 15 (16384× at dpr 2), with tile-local precision and per-stroke origin-relative geometry.
- **Tile key:** key by the `(i, j, lod)` struct in nested maps (`TileIndex`). ADR 0012: a packed safe-integer key cannot hold two deep-zoom indices plus the lod without aliasing.
- **Composite rule:** for the current camera, compute the visible world rect; determine the ideal LOD; request ideal-LOD tiles. For every ideal tile not yet resident, composite the closest available ancestor/descendant from the cache, scaled (nearest ancestor is preferred; drawing a descendant requires compositing multiple child tiles — implement as a "fallback draw" path).
- **Overscan:** composite a margin (10–20% of viewport or one tile ring) so panning reveals no blank edges before new tiles render.

### 5.3 Tile cache and memory

- LRU cache with a byte budget, **default 64 MB, max 128 MB on M1 iPads** (validate against the memory ceiling measured in M0-7). Tiles are `ImageBitmap` (GPU-backed where available) or `OffscreenCanvas`; prefer `ImageBitmap` + `transferToImageBitmap()` to avoid copies.
- Cache key is tile key + a content revision; edits bump the revision for dirty tiles only.
- Eviction never evicts tiles used in the current frame or queued for render.
- Track hit rate. Below ~85% hit rate during pan, increase overscan or the budget before optimizing raster.
- **Battery mode:** on low-power/thermal pressure, shrink budget and disable direct-vector zoom.

### 5.4 What gets rasterized per tile (the real cost)

Top-down, draw only objects whose bbox intersects the tile, from large to small importance:

1. Query bucket index: `visibleBuckets(tileWorldRect)` → object IDs (already sorted by a stable z-order per layer).
2. For each object, map its geometry to tile-local coordinates and draw:
   - **Pen strokes:** precomputed outline polygon (see §7), simplified to LOD tolerance, `fill` once per stroke. No shadows, no per-point circles.
   - **Brush strokes:** stamp along the path at LOD-appropriate spacing; batch by stamp bitmap. Same stamps regardless of LOD, just spaced/simplified.
   - **Text:** `fillText` with the bundled font at LOD-scaled size. Glyph rasterization is browser-cached — measure; if 200 text blocks per tile cost > 4 ms, switch to pre-rastered glyph atlas later.
3. Apply layer opacity/compositing once per tile (avoid per-object `globalAlpha` where possible).

**Budget policy:** rasterizer receives a queue of dirty/needed tiles; the scheduler gives it a per-frame time slice (e.g. 5 ms on 120 Hz, 8 ms on 60 Hz). Tiles render synchronously inside that slice; a tile is atomic (never half-drawn). If a tile cannot finish within budget on a target device, split work by object batches within the tile and cache partial `ImageBitmap`s (advanced — revisit).

### 5.5 One rAF loop, precisely

```
frame(now):
  dt = now - last
  if updateCamera(now) or camera is animating: needsComposite = true
  if dirtyTiles.size or missingTiles.size:
     renderSomeTiles(budgetMs)            // may produce tiles
     needsComposite = true
  if needsComposite or overlay dirty:
     compositor.draw(camera)              // transform + drawImage tiles + fallback LODs
     overlay.draw(camera, toolState)      // in-progress stroke only
  updateHud()
  if nothing needs work: schedule nothing; wake on events
  else requestAnimationFrame(frame)
```

Wake sources: camera changes, tool input, tile arrival, resize, animation tick. Keep a small `RequestFrame()` function so any subsystem can request the next frame; it must be idempotent. **Coalesce pointer events:** read `getCoalescedEvents()` inside the rAF frame (not inside the event handler) and append all samples; on iOS/Android this is essential for smooth Pencil/finger input.

### 5.6 Progressive sharpening on zoom

1. During pinch/wheel zoom, keep a `settleTimer` (≈120–180 ms). Composite using cached LODs; overlay stroke stays vector.
2. On settle, switch to the new ideal LOD, enqueue visible tiles at full device resolution.
3. Refinement order: **center-out** (or bottom-up in z-order) so the user’s focus area sharpens first.
4. Cross-fade or hard-swap? Hard swap on landing is usually imperceptible; offer cross-fade behind a flag. Measure on real devices.
5. Never let refinement fight scrolling: if a new camera change arrives, cancel/restart the settle timer and requeue.

### 5.7 Alternative renderer path (documented escape hatch)

If M4/C1 shows Canvas2D is the bottleneck (very heavy brushes, >50k visible objects, or direct-vector zoom required), replace `Renderer` internals with **WebGL2**:

- One texture atlas of brush stamps; strokes as instanced quads with per-instance attributes (position, pressure, tint, seed).
- Tile rasterization itself stays Canvas2D for complex vector data at first; only the brush-heavy and direct-zoom path moves to GL.
- Keep typed-array flat buffers so renderer swap does not touch the model.

**Do not start with WebGL.** Canvas2D is the lowest-risk way to validate the tile pipeline; the interface boundary is what buys the option later.

---

## 6. Scene model and spatial indexing

### 6.1 Object model

```ts
type ObjectId = string;              // ULID/UUID; stable, sortable
type LayerId  = string;
type StyleId  = number;              // index into document style table

interface SceneObjectBase {
  id: ObjectId;
  layerId: LayerId;
  z: number;                         // fractional index for z-order
  bbox: [minX, minY, maxX, maxY];    // world coords, updated on edit
  chunkId?: string;                  // where geometry lives; absent = in memory
}

interface PenStroke extends SceneObjectBase {
  kind: 'pen';
  styleId: StyleId;
  geometry: StrokeGeometry;          // see below; may be unloaded
  seed: number;
}

interface BrushStroke extends SceneObjectBase {
  kind: 'brush';
  styleId: StyleId;
  geometry: StrokeGeometry;
  seed: number;                      // deterministic jitter
  spacing: number;                   // in world units, derived from style
}

interface TextBlock extends SceneObjectBase {
  kind: 'text';
  styleId: StyleId;
  fontId: number;
  text: string;                      // could be chunked if huge; cap at 32KB per block
  layout: { width: number; lines?: number };   // measured lazily
}
```

**StrokeGeometry** is a struct-of-arrays stored in a shared `Float32Array` per bucket chunk:

```
xs: Float32Array, ys: Float32Array, pressure: Float32Array | null,
ts: Float32Array (optional for velocity-based tapering)
```

Unloaded objects have `bbox` and style but no geometry; a viewport query returns IDs and the renderer asks the `SceneStore` to hydrate the buckets it needs (async). Used by both the renderer and file loader.

### 6.2 SceneStore

- Owns objects, layers, style table, font table.
- All mutations go through **ops** (`AddObject`, `RemoveObject`, `UpdateText`, `MoveObject`, …) which return an inverse for undo.
- Maintains `spatialIndex` (rbush) of bboxes **and** a persistent bucket map (`bucketId → objectIds`) whose bucket geometry mirrors the storage chunk grid (see §10).
- Emits `edit(bbox, revision)` events; the renderer listens and marks tiles dirty. Decoupled via a tiny event bus with no allocations per emit (reuse a dirty-bbox struct).
- Coalesces batched edits during a frame (e.g. eraser sweeping multiple objects) into one dirty union.

### 6.3 Spatial index choices

- **rbush** for viewport and tile queries (`search({minX, minY, maxX, maxY})`). Bulk-load on open from the manifest; incremental insert/remove on edit.
- For hit testing (eraser, text selection), query rbush then precise path/bbox test.
- **Bucket index** is independent of rbush: fixed world cells (e.g. 4096 units) derived from the storage bucket grid, so “which chunks do I need to load for this viewport” is a direct computation. Do **not** mix chunk-grid and dynamic R-tree — keep both, they answer different questions.
- Performance target: 100k objects, viewport query < 0.3 ms.

### 6.4 Layers

- Layer list in manifest, each layer has `z`, visibility, opacity, locked flag, and a set of buckets.
- Rasterization composites layers into a tile in order. Hidden layers skip entirely.
- v1 UI: one base layer plus optional future layering; format supports N from day one.

### 6.5 Undo/redo

- In-memory stack of op records with inverse payloads. Text edits store old/new strings. Stroke creation stores ID; stroke deletion stores geometry reference (do not clone large geometry unless it was evicted — keep a strong ref until the undo entry is trimmed).
- Bounds: **max 200 entries or 32 MB of retained geometry**, whichever comes first; drop oldest, keep recent.
- Undo/redo is persisted as journal records (`op` + `inverse`) so it survives reload; coalesce text edits within 750 ms into one entry.
- Multi-touch: no undo *during* an active stroke; finish stroke first.

### 6.6 Document limits and validation

- Max objects per document: 1M hard cap (UI warning at 250k).
- Max points per stroke: 10k; decimate beyond with a preview simplification and store full samples in a compaction-friendly chunk.
- Max text block 32KB; max document dimension bounds from A5.
- Reject invalid imported files with actionable errors, never partially mutate the open document.

---
## 7. Tools — pens, brushes, text

Tools implement a small interface and never talk to the renderer directly:

```ts
interface Tool {
  begin(ctx: ToolContext, sample: InputSample): void;
  update(ctx: ToolContext, samples: InputSample[]): void;   // coalesced batch
  end(ctx: ToolContext, sample: InputSample): void;
  cancel(ctx: ToolContext): void;
  drawOverlay(ctx: CanvasRenderingContext2D, camera: Camera): void;  // optional
}
```

`InputSample` carries `x, y, pressure, tiltX?, tiltY?, twist?, time, pointerType`. Normalize pressure across platforms (Apple Pencil, Android stylus, finger, mouse) — see §8.

### 7.1 Pen (vector, variable width)

- **Sampling:** collect coalesced pointer samples; discard samples closer than ~0.5 device px; keep the last N for smoothing.
- **Smoothing:** centripetal Catmull–Rom through samples, resampled adaptively by curvature and LOD tolerance; clamp overshoot.
- **Width:** `width = baseWidth × f(pressure) × taper(time/distance)`. Build a **closed outline polygon** by offsetting perpendicular to the smoothed path on both sides (`left = p + n·w/2`, `right = p − n·w/2`), then close the caps with round or flat joins (round caps = extra arc segments; keep the segment count LOD-aware).
- **Self-intersection:** `fill()` with nonzero winding handles crossings well; for very sharp turns where offsets flip, fall back to stamping round caps at joints or using a polygon union (expensive — only if visual artifacts appear).
- **Rendering:** one `Path2D`/path per stroke, filled once, at tile-local coordinates. Cache the outline geometry per stroke keyed by `(objectId, styleRevision)`; regenerate only when style changes and the object is edited.
- **Variants (ship as presets):**
  - *Ink pen:* pressure→width, slight velocity thinning, hard edges.
  - *Pencil:* pressure→width + opacity; grain via a tiled noise pattern or a pre-rendered stamp along the outline at LOD-scaled density.
  - *Marker:* constant-ish width, multiply blend at low alpha (note: multiply across tile edges must match — use a per-tile offscreen composite and consistent blending, never `globalCompositeOperation` across tiles without a defined composite step).
- **Anti-aliasing:** rely on browser AA at tile raster; ensure strokes never land exactly on tile seams without overscan. **Paint by overlapping strokes, never by drawing seams:** a stroke crossing 4 tiles is rasterized independently in each; identical geometry clipped to tile bounds makes edges line up. Avoid per-tile `globalAlpha` differences that create visible seams — test with a diagonal line across a 2×2 tile boundary.

### 7.2 Brushes (texture stamping)

- Stamps are pre-baked `ImageBitmap`s (or atlas frames), generated at load from a small set of procedural brush definitions (soft round, bristle, chalk, smudge-like texture).
- Placement: fixed **spacing** as a fraction of stamp diameter (e.g. 0.25), jittered by `seed` (deterministic; same seed = same render at every LOD and on every device). **The seed is stored in the object**, so re-rasterization is reproducible.
- Per stamp per LOD: skip stamps below a minimum device size (e.g. < 0.75 px) — this is the main LOD win. For coarse LODs, increase effective spacing rather than drawing sub-pixel stamps.
- Rendering cost control: batch by stamp bitmap within a tile; limit total stamps per tile per frame; if a brush blows the budget at a target LOD, degrade that LOD to a simplified pen-like outline (documented, flag-guarded) rather than dropping frames.
- **Fancy brushes (watercolor, smudge) are explicitly out of scope for v1** — they require cross-tile neighborhood information and cannot be trivially tiled. If they land later, they need a dedicated non-interactive render path and are excluded from the 60fps guarantee during refinement.

### 7.3 Eraser

- **v1: whole-stroke eraser.** Hit test via spatial index; remove the object (undoable). Deterministic, cheap, tile-friendly.
- **Later: segment eraser** (split stroke into pieces) — requires geometry surgery and chunk rewrites; schedule after M5.
- Visual feedback: erase radius cursor on overlay; on touch, show only while eraser is active.

### 7.4 Text

- Model: text string + bundled font ID + font size (world units) + max width + alignment + color. Rendered as vector glyphs with `fillText` at tile raster time — crisp at any zoom because tiles re-raster at the ideal LOD.
- **Editing overlay:** position a DOM `<textarea>` (or `contenteditable` div) absolutely over the text bbox, transformed to match camera zoom; set font, size, color, line-height to match the rendered text as closely as possible. While editing, the model text object is hidden from the tile raster (or drawn as a light placeholder) to avoid double-drawing.
- Commit on blur/Escape/done. One undo entry per edit session (coalesced).
- **Fonts:** bundle 3–5 open-source fonts (e.g. Inter, Literata, a handwriting face, a mono). Load via `FontFace` API before first document use; store `fontId` in the document. Font loading must block first text paint, not the whole document paint — text tiles queue behind font availability and re-raster when fonts arrive.
- **IME and mobile keyboards:** textarea handles composition; position the viewport so the on-screen keyboard doesn't cover the text (visualViewport API). Test Japanese/CJK IME on iPad and Android.
- **Limits:** no rich text, no per-character styles in v1. Text layout: simple line breaks, optional max-width wrapping measured via `measureText`.

### 7.5 Tool UX details that matter

- Modifier-free gestures: one finger draws (or pans if the tool is Pan), two fingers pan/zoom, three-finger tap = undo (configurable).
- Pinch zoom anchors to the **focal point** between fingers, not the viewport center.
- Double-tap with Pencil or two-finger tap: undo; three-finger: redo (match platform conventions where possible).
- Cursor/brush preview follows the pointer with one frame of latency maximum; never rebuild tiles for the preview.
- Tool settings (size, opacity, color) persist per tool in local storage; presets are part of the app, not the document.

### 7.6 Color selection — a crayon box, not a color picker

**Product rule: picking a color is one tap, never a modal.** A six-year-old must be able to change color without reading anything or dismissing a dialog. Choice is deliberately bounded — a curated palette beats a full picker for this audience, and it also happens to be faster for adults.

#### The palette

- **16 curated colors + black + white**, presented as a single visible tray. No categories, no tabs, no search.
- Colors are **named** (`Sky`, `Grass`, `Sun`, `Bubblegum`, `Ocean`, `Lava`, …). Names are shown as `aria-label`, in a long-press tooltip, and are useful for teaching color words. They also make verbal instructions possible (“use the Ocean one”).
- **Print-safe by construction.** Every palette color is chosen inside a CMYK-reproducible gamut so a printed page matches the screen. Do not add P3-only vivid colors to the default palette — they will look wrong on paper (see §9.9).
- **Contrast-checked.** Every swatch has ≥3:1 contrast against the tray background, and the selected state uses a ring *plus* a checkmark so selection is never conveyed by color alone.
- Palette is defined as **data, not hard-coded UI**: `{ id, name, hex }` in one module. Adding a color is a one-line change; palette changes are a document-compatible additive change because styles store the resolved color value, not the index.

#### Layout and touch targets

- **Bottom dock in portrait, left rail in landscape** on iPad — both within thumb reach. The dock is horizontally scrollable if it must be, but 18 swatches should fit as two rows of 9 on an 11" iPad.
- **Minimum 48×48 pt touch targets** (Apple HIG is 44; go larger for kids). Swatches are circles ~44 pt with 8 pt gutters.
- **The current color is always visible as a large chip** showing the actual ink color, doubling as the “more shades” button. The active pen’s icon is tinted with it, so the tool and its color read as one object.
- No hover-dependent affordances; everything works on first touch. No double-tap-to-confirm.

#### Progressive disclosure (still one tap to the common case)

1. **Tap a swatch → selected.** That is the whole interaction. The tray stays open; no commit step.
2. **Tap the current-color chip → a shade sheet** opens with 5 tints and 5 shades of the current hue. Still one tap to choose; swipe or tap outside to dismiss. This gives range without exposing a full color picker. Blacks and greys are already in the palette, so the sheet does not repeat them.
3. **Recents row** (max 5) appears automatically after the user uses shades, holding the last non-palette colors. Hidden until it has content.
4. **No hex input, no HSL wheel, no eyedropper, no per-color opacity slider in v1.** These are power-user features; they dilute the one-tap promise. Revisit after beta feedback (M6 backlog).

#### Rules that keep it simple

- **Color is per tool, not per document.** Switching from pen to brush keeps each tool’s own last color; the tray always edits the color of the *active* tool. There is no global “current color” that silently changes another tool.
- **Opacity is a tool setting, not a color setting.** One slider per tool, not per swatch — otherwise “light blue” and “blue at 30%” become indistinguishable to a kid.
- **Changing color never alters existing artwork** (no selection/transform in v1), so the action is always safe and needs no confirmation or undo entry.
- **Default color on first launch is black**; the pen is selected and ready to draw. A kid can draw without touching anything but the canvas.
- **Keyboard shortcuts** `1`–`9` select the first nine palette colors; `0` selects black. Useful on desktop and with an external iPad keyboard.
- Color choice persists per tool across sessions (localStorage), and is part of the app state, not the document.

#### Data model and rendering

- A style stores the resolved color as **sRGB 8-bit** (`#rrggbb`) plus the existing opacity. Palette entries are just convenient sources of that value, so a palette change never alters existing strokes.
- Style objects are deduplicated by `(color, opacity, width, blend)` — picking from a palette reuses an existing style row most of the time, which keeps the style table tiny.
- Changing the active color affects **only the overlay preview and new strokes**; it invalidates no tiles and touches no scene objects. Cost is effectively zero.
- Print converts stored sRGB to PDF color space at export; because palette colors are chosen in-gamut, screen and print match.

#### Accessibility and testing

- Each swatch is a real `<button>` with `aria-pressed`, a name, and a visible focus ring — screen-reader users hear “Ocean, selected”.
- Do not rely on color alone for the selected state (ring + check), and keep the tray reachable by keyboard.
- **Tests:** snapshot test of the rendered palette; automated contrast check per swatch against the tray background; a “kid test” checklist item (can a child change color in one tap without instruction?) in the device-lab pass; golden-image test that a stroke drawn in `Ocean` rasterizes to the exact palette hex.

---

## 8. Input on iPad (primary) and Android (best-effort) — the part that makes or breaks the feel

Touch and stylus are the primary input; get this right before adding features.

### 8.1 Events

- Use **Pointer Events** exclusively (`pointerdown/move/up/cancel`), with `touch-action: none` on the canvas container and `preventDefault` where required to stop Safari scroll/zoom.
- Call `setPointerCapture` on the drawing element; handle `pointercancel` by cleanly ending the stroke (do not leave a dangling stroke).
- In the rAF loop, read `event.getCoalescedEvents()` for the pending pointer; append all intermediate samples. This gives smooth high-frequency Pencil input on 120 Hz screens.
- **Prediction:** optional `getPredictedEvents()` for the last sample to shave perceived latency; only draw predicted points on the overlay, never commit them. Safely discard on mismatch.
- Keep a single `pointerId → stroke` map; reject a second drawing pointer while one stroke is active (two-handed drawing is out of scope v1).

### 8.2 Palm rejection and multi-touch arbitration

- If any active pointer has `pointerType === 'pen'`, ignore touches for drawing until the pen is lifted and a short cooldown expires (e.g. 300 ms). Palm contact must never pan while the Pencil draws — but note: on iPadOS, a second finger *can* be used to pan while Pencil draws. Decide explicitly; v1 disables pan during pen strokes for predictability.
- Two-finger gestures pan/zoom. When the second finger lands during a one-finger drawing stroke, **cancel the stroke** (discard) and transition to gesture; this is the least surprising behavior for drawing apps and prevents accidental ink.
- Gesture math: track active touch pointers; on 2 pointers compute centroid + distance; pan by centroid delta, zoom by distance ratio. **Rotation is not supported — at all.** Ignore the rotation component of two-finger gestures (do not apply it, do not show a rotation affordance). The camera has no rotation term: keep the transform as translate + uniform scale only. This is a deliberate product decision (axis-aligned documents keep tile math, text rendering, and print output simple), not a v1 shortcut.
- Inertia: after lift, apply momentum with exponential decay (≈0.92–0.95 per frame) and stop when velocity < threshold. Inertia must be cancellable by any touch.

### 8.3 Safari/iPad specifics

- `dpr` can change (external display, split view); listen to `resize`/`visualViewport` changes and re-raster tiles at the new resolution.
- Safari may throttle rAF in low-power mode; detect long frames and reduce work (smaller overscan, coarser LOD) rather than trying to catch up.
- **Canvas memory limits** on iOS are real. Keep canvases small (512²), release `ImageBitmap`s (`close()`) aggressively, and cap total canvas memory to avoid Safari killing the tab.
- **Storage persistence:** call `navigator.storage.persist()` after first save; surface storage usage. Safari evicts OPFS under pressure if not persisted.
- Avoid `position: fixed` inside translated containers; keep the canvases in a plain full-viewport container.
- Audio cues and haptics are not available; do not design around them.
- Test with **Stage Manager/split view** and **external keyboard** (shortcuts).

### 8.4 Android specifics

- Chrome on Android has pointer events with stylus `pressure` on supported devices; some OEM browsers report no pressure — fall back to constant width with velocity modulation.
- Passive event listeners cause jank if scrolling is allowed; keep `touch-action: none` and non-passive handlers on the canvas.
- Multi-window and dark mode changes can trigger resizes mid-gesture; handle gracefully.
- Performance varies widely and Android is **Tier 2**: it must be usable on high-end tablets, but it never gates a milestone and it must not cause defaults to be tuned down for iPad. If a feature is slow on Android, degrade it there with a device profile — do not weaken the iPad path.

### 8.5 Accessibility and input parity

- Mouse and trackpad: wheel = pan, ctrl/⌘+wheel = zoom, space-drag = pan, arrow keys pan, +/- zoom, `F` toggles fit-to-content.
- Keyboard shortcuts for tools (P/B/E/T/H), undo/redo, save/export.
- Visible focus rings on UI; canvas is focusable and announces the current tool and zoom via ARIA live region (basic a11y, not full screen-reader drawing support in v1).

---
## 9. Persistence — opening huge files fast and never losing work

Two independent goals that are often conflated:

1. **Open speed:** the first frame must not require reading the whole file. Requirement: an index at a known place, then lazy, range-based loading of only the visible region.
2. **Write safety:** every committed edit must reach durable storage within ~500 ms, and a crash must lose at most that window.

The design below serves both.

### 9.1 File format family

- Primary file: **`.srfn`** — a chunked, append-friendly binary container.
- **A single-file container is required for portability** (share via Files, email, AirDrop). Therefore: no sidecar files for user-facing documents.
- Cache (rendered tiles for fast reopen) stored **inside the same container** as an optional section, but always reproducible from vector data. Caches are versioned and invalidated safely; a file with corrupt/stale cache must still open correctly (fall back to vector raster).

### 9.2 Container layout (v1)

```
┌───────────────────────────────────────────────┐
│ Header (64 bytes)                             │
│   magic "SRFN", version u16, flags u16        │
│   geometry/chunk size params                  │
│   footerOffset u64 (0 until first checkpoint) │
│   headerCRC32                                 │
├───────────────────────────────────────────────┤
│ Meta chunk: manifest JSON/CBOR (layers,       │
│   bounds, counts, style/font tables, seed)    │
│   [may be appended/updated by rewriting? No — │
│    see footer; meta is written once at create]│
├───────────────────────────────────────────────┤
│ Bucket chunks (geometry) — immutable once     │
│   written. Each: chunkId, zstd/lz4 payload,   │
│   CRC32, object ids + SoA typed arrays        │
├───────────────────────────────────────────────┤
│ Text chunk(s): deduplicated string table      │
│   + per-object text refs                      │
├───────────────────────────────────────────────┤
│ Journal region: sequence of framed records    │
│   [len u32][type u8][seq u64][payload][crc]   │
│   append-only; may be truncated by checkpoint │
├───────────────────────────────────────────────┤
│ Tile cache region (optional): tile bitmaps    │
│   keyed by (lod,i,j) + revision; advisory     │
│   [len][key][codec][pixels][crc]              │
├───────────────────────────────────────────────┤
│ Footer: offset of index, index bytes, journal │
│   LSN, checkpoint LSN, tile-cache directory,  │
│   footer length, footer CRC32                 │
└───────────────────────────────────────────────┘
```

**Append-only rule:** normal edits never rewrite the middle. A commit appends journal records (and, for large new geometry, bucket chunks) then rewrites only the fixed-size **header tail pointer** and/or appends a new footer. Two safe strategies:

- **Strategy F (preferred): footer-at-end.** Append a new footer after each flush/checkpoint; the header stores the offset of the latest valid footer, updated last with a CRC. A torn footer is detected by CRC and the previous footer offset is recovered by scanning backward from EOF (bounded scan, e.g. 64KB) — or by a small fixed "double-header" at both start and end.
- Compaction rewrites the file into a fresh temporary file and atomically swaps (see §9.5).

**Journal records (v1 types):** `AddObject`, `UpdateObject`, `RemoveObject`, `AddLayer`, `UpdateLayer`, `TextEdit`, `UndoMark`, `SnapshotStart/End`, `SetManifestValue`. Records reference object IDs and payloads in bucket chunks where large; small payloads (text, bbox tweaks) inline. Include `seq` monotonically increasing.

**Compression:** zstd (wasm) is ideal but adds a large wasm payload; lz4/fzstd is fast with tiny code. **Start with a simple fast codec (fzstd/lz4) and make codec ID part of the chunk header**, so better codecs can be added later.

**Checksums everywhere** (chunk + record). Corrupt chunk = skip + report, never crash the app.

### 9.3 Opening a file — the fast path

Budget: **< 250 ms for 10MB, < 750 ms for 100MB, < 1.5 s for 500MB** to first vector paint.

1. Read header (64 bytes) — file handle range read.
2. Read footer at `footerOffset` — gives index location, LSNs, tile-cache directory offset.
3. Read index (compressed) in a worker: bucket → (offset, length, revision), object directory summaries, style/font tables. Index should be **O(#buckets)**, not O(#objects). Target index < 1–4 MB even for huge docs.
4. Build the in-memory bucket index + an rbush of bucket bboxes. **Do not load object geometry yet.** Renderer needs object bboxes per bucket to know what to draw; store a per-bucket **object summary table** (id, bbox, style, z) in the index, compressed. This is the key trick: opening reads summaries, not geometry.
5. Tile cache lookup: if a valid cached tile exists for the initial viewport and LSN matches (or is compatible), blit it immediately. Target: **< 100 ms for a cached reopen**.
6. Determine visible buckets; begin hydrating them in a worker with **center-out priority**; as each arrives, mark its objects drawable and schedule tile raster.
7. Until geometry arrives, paint from cached tiles; if none, show bucket bbox placeholders (faint) or a low-res bundled preview thumbnail stored in the file (cheap and effective — **store a 1024px preview PNG** at save time).

**Range reads:** With a local `File`/`Blob`, use `file.slice(offset, end).arrayBuffer()` — never read the whole blob. With OPFS sync handle, use `read(buffer, {at: offset})`. With File System Access handle, `getFile()` + slice. All in a worker.

**Key performance note:** avoid decompressing the whole index if it’s large — store it as fixed-stride arrays so individual buckets can be looked up by binary search without inflating per-bucket entries. If zstd on the whole index is fast enough (<100 ms for 100MB docs), keep it simple and measure.

### 9.4 Editing + journal

- Edits update the in-memory scene immediately; the persistence service debounces a flush **250–500 ms after the last edit** (never during an active stroke; stroke commits on pointer-up).
- Flush batches: write one append containing all pending records + updated footer pointer. `flush()` (OPFS sync handle) or `close()` the writable stream.
- **Never block the frame:** all I/O in `io.worker.ts`. Main thread sends messages with transferable `ArrayBuffer` payloads.
- On open, replay journal records from `checkpointLSN + 1` to `journalLSN` on top of the checkpointed indexes/geometry. Journal replay must be idempotent per `seq`.
- Autosave UX: subtle "saved" indicator; no modal spinners.

### 9.5 Checkpoint and compaction

Run in the worker, only when idle (**≥ 2 s without edits**, or journal > 8 MB / 10 000 records):

1. Snapshot current in-memory state (or read from disk if memory pressure demands a disk-based compaction — v1: in-memory).
2. Write a new file body to `checkpoint.tmp` in OPFS (or a temp writable on File System Access): header, manifest, compacted bucket chunks (geometry grouped by bucket, deduplicated styles/strings), optional tile cache kept only for the visible region + recent tiles (or dropped).
3. Write footer; flush; close.
4. Atomically replace the real file. **OPFS provides atomic `move()`**; File System Access has no atomic rename — for that path, write the new content to the same writable only if the browser supports truncate+write (it doesn't atomically). Therefore on File System Access, checkpoint by writing a full new copy and using `showSaveFilePicker` once per session... **Practical rule:** OPFS is the primary; on the exported-file path, checkpoint less frequently and keep a journal-only append strategy, with explicit "Save a copy" for compaction. Document this limitation honestly.
5. Delete temp; update header pointer.
6. Update in-memory LSNs; keep journal replay markers.

Compaction must be crash-safe: if the app dies mid-checkpoint, the original file and its journal remain valid (temp file is discarded on next open).

**Wear/space:** OPFS writes are flash-backed; append+checkpoint is modest. Track file size growth (journal) and compact before it doubles.

### 9.6 Storage targets and file access by platform

| Platform | Primary storage | Import | Export | Notes |
|---|---|---|---|---|
| **iPad Safari 17+ (M1, Tier 1)** | OPFS in worker (`createSyncAccessHandle`) | `.srfn` only — `<input type=file>` → copy into OPFS (stream via slice; do not load fully) | Web Share API with a `File` (if supported for large files; test), else download via anchor + `Blob` streaming — **large Blob memory risk**; chunked download via service worker stream if needed | Files.app integration via share sheet; no showSaveFilePicker; **print PDF also exits via share sheet** |
| Android Chrome (Tier 2, best-effort) | OPFS first; File System Access available on Chrome Android (limited) | `.srfn` only — `<input type=file>` / `showOpenFilePicker` where available | Download/share sheet | Test large share (>100MB) |
| Desktop Chromium | File System Access (`showSaveFilePicker`), persisted handle in IndexedDB | picker → handle, read ranges in place | save directly to chosen file | Dev target; ideal for dogfooding |

Other Safari limitations to design around:

- `FileSystemSyncAccessHandle` is worker-only (that’s fine — workers are already the design).
- `navigator.storage.getDirectory()` is available in Safari 16.4+; confirm the exact iPadOS minimum in M0.
- Persistent storage requires a user gesture on some versions; call `persist()` from the first save action.
- `Blob` > ~1–2GB is risky; cap document sizes well below that.

### 9.7 Import/export

- **Import:** accepts `.srfn` **only** — anything else is rejected with a clear message (“This app opens .srfn documents; PSD, Procreate, and other formats are not supported.”). Copy the file into OPFS (streamed), validate header/version/CRC of index, then open. Never open in place from a `File` object for large files (the `File` may be re-read slowly or invalidated after reload); copy-on-import gives a stable working copy.
- **Export:** write a compacted copy (no journal, optional cache stripped by default, flag to include) and hand it to share/download. Show progress; allow cancel. This is the document export; **print/PDF export is a separate path** (§9.9).
- **Recovery export:** if a file fails validation, offer a best-effort content export (skip corrupt chunks, report what was lost).
- **Format versioning:** `version` in header; forward-compatible readers reject unknown major versions with a clear message, and accept minor versions with unknown chunks ignored.

### 9.8 Multi-tab and lifecycle

- **Web Locks:** acquire `navigator.locks.request('doc:' + docId, {mode:'exclusive'}, ...)` while a document is open. A second tab shows “Document is open in another tab” (with read-only or take-over). Without this, two tabs will silently overwrite each other.
- Visible-tab heartbeat (`visibilitychange` + periodic `BroadcastChannel` ping) to detect stale locks from crashed tabs.
- Flush on `visibilitychange → hidden` and `pagehide` (mobile-safe). Do **not** rely on `beforeunload`.
- On reopen after crash, replay journal; show a one-time “Recovered unsaved changes” notice with the count of recovered edits.

### 9.9 Print and PDF export (v1 feature)

Print is a first-class output path, not a screenshot. The screen tile cache is irrelevant here — print quality (300–600 DPI) is orders of magnitude beyond it, so print must render **directly from vector data**.

**Deliverables:**

1. **PDF export (primary).** Generate a real PDF with vector paths for pen/brush outlines and embedded font subsets for text. Requires a PDF writer (either a small TS library, or `pdf-lib`-class dependency) that can emit path operators and embed TrueType fonts. Brush strokes are vector outlines/stamped geometry — at print DPI, stamping density is recomputed, not upscaled from screen.
2. **Print dialog integration.** `window.print()` on iPadOS renders the page via WebKit and is unreliable for canvas content at high DPI. **Preferred path: generate the PDF, then hand it to the iOS share sheet → Print** (AirPrint) or save to Files. Expose a “Print…” action that does PDF generation + share with the print destination.
3. **Raster fallback.** For files containing effects that cannot be vectorized (none in v1, but keep the hook), render the page at the requested DPI into a tiled buffer and embed as an image. Guard memory: render page tiles sequentially and stream them into the PDF, never hold a full 600 DPI page bitmap (a 600 DPI A4 page is ~140 MB uncompressed).

**Page layout model:**

- A `PrintJob` describes: paper size (A4/Letter/A3/custom), orientation, margins, scale mode (fit-to-page / fit-to-width / actual size / custom %), and which page region of the infinite canvas to print (visible viewport, a user-dragged print frame, or the document bounds).
- The infinite canvas needs an explicit **page frame** overlay for printing: a draggable/resizable rectangle on the canvas (non-destructive, not part of the document) that defines what gets printed. Support multi-page tiling of a large region (e.g. poster mode: “print this region across 2×2 A4 pages” with crop marks and optional overlap).
- Show a print preview (rendered from the same vector pipeline, at lower DPI) before generating.

**Correctness rules:**

- Every stroke/text must render identically to screen at equivalent scale — reuse the same outline/geometry generation code with a different output backend (`PrintBackend` implementing the same drawing primitives as the tile rasterizer).
- Vector output has no LOD: always generate full-detail geometry. Simplification tolerances do **not** apply to print.
- Fonts must be embedded/subsets; text must never fall back to a system font in the PDF.
- Coordinate precision: world units → PDF points mapping must be computed in Float64 at print time, in page-local coordinates (the same precision discipline as §5.1).
- Test with golden PDFs: compare rendered PDF pages via a rasterizer at a fixed DPI for a reference document.

### 9.10 Sync: deliberately out of scope

There is **no collaboration or cloud sync in v1**, and none planned on this architecture. Consequences: no server, no accounts, no auth, no CRDT. The op log exists purely for undo, crash recovery, and efficient appends — do not add merge metadata or vector clocks “in case sync happens later”; that would cost complexity and bytes for a may-never feature. Document this explicitly so future contributors don’t reintroduce it.

---
## 10. Performance engineering and measurement

You cannot “always hit 60fps” without knowing where frames go. Build the instrumentation before the features.

### 10.1 Instrumentation (M0)

- **Frame stats:** rolling 120-frame buffer of frame times; p50/p95/max; dropped-frame counter. Display in a dev HUD (toggle with a triple-tap on the canvas or `?hud=1`).
- **Phase timers:** `performance.mark/measure` around input processing, camera, tile raster, composite, overlay, UI updates. Aggregate per second, log on demand; export as JSON.
- **Tile stats:** resident tiles, bytes, hit/miss, queue depth, average raster time per tile, evictions.
- **Long-task observer** for >50 ms main-thread tasks with attribution.
- **Memory:** `performance.memory` (Chromium) and a manual estimate; on Safari use `measureUserAgentSpecificMemory()` where available.
- **Input latency probe:** timestamp `pointerdown` and the first frame that shows ink; assert ≤ 2 frames on device.
- **Synthetic dtrace:** optionally replay recorded input traces (JSON of pointer samples) for reproducible profiling.

### 10.2 Benchmarks (must be reproducible)

Generators producing deterministic documents:

- `bench/gen.ts --objects 100000 --strokes 80% --text 5% --spread 20000 --seed 42` → `.srfn`
- Variants: dense overlapping strokes (tile paint heavy), uniformly scattered (index/culling heavy), text-heavy, one giant stroke, many tiny strokes, brush-heavy.
- **Scenarios:** cold open → first paint; cached reopen; pan sweep across document; continuous zoom in/out; draw 10k-point stroke; erase sweep; text edit; checkpoint of 100MB doc.
- Run on real devices with remote debugging. Store results in `docs/perf/results.csv` (device, build, scenario, p50/p95/max, notes). Regressions are reviewed.

### 10.3 Profiling workflow

1. Reproduce with a record/replay trace (deterministic input).
2. Safari Web Inspector / Chrome DevTools timeline: separate main-thread script from raster/GC.
3. Check GC first — allocation churn in the frame loop is the most common cause of 1–2 ms hiccups.
4. Check image decode/upload (`drawImage` of fresh bitmaps can trigger uploads).
5. Then algorithmic cost (culling, path building, text).
6. Only then consider WebGL/WASM.

### 10.4 Known performance traps (read before coding)

| Trap | Symptom | Mitigation |
|---|---|---|
| Recreating `Path2D`/strings per frame | GC hitches | Cache per (object, revision); reuse arrays |
| Drawing objects clipped but not culled | Slow tiles at high object counts | Spatial query per tile; skip by bbox first |
| `ctx.save/restore` per object | 10–30% raster overhead | Batch by state; explicit transform math |
| `shadowBlur`/filters | 5–20× raster cost | Forbidden in tile path (flag-only) |
| `drawImage` scaling from huge bitmaps | GPU upload stalls | Keep tiles 512², `ImageBitmap` with `imageOrientation:'none'`, avoid animating from full-document bitmaps |
| Re-rasterizing all tiles on pan | Constant CPU | World-aligned tiles; only composite |
| `globalAlpha` per object across tiles | Seams, twice the work | Composite layer alpha per tile |
| Text layout per frame | Slow at many text objects | Layout once, cache; invalidate on text/style change |
| Worker message storms | Main-thread overhead | Batch requests, cap in-flight, transferables |
| Safari canvas size/memory | Tab crashes | Tile size cap, `ImageBitmap.close()`, budget |
| Overdraw from full-viewport dimming/background | Waste | Draw background once in tile (only where needed) or CSS |

### 10.5 Degradation ladder (automatic, invisible where possible)

1. Reduce overscan.
2. Bias LOD down (slightly softer while moving).
3. Reduce brush stamp density during motion only.
4. Freeze invisible layer rasterization.
5. Disable blurred/advanced effects.
6. Cap direct-vector zoom mode.

Never degrade input sampling or the overlay stroke.

---

## 11. Platform strategy: M1 iPad is the product; Android is best-effort

### 11.1 Support tiers

| Tier | Devices | Promise |
|---|---|---|
| **Tier 1 — launch gate** | iPad with M1 or later (Air 5+, Pro 11" 3rd gen+, Pro 12.9" 5th gen+), iPadOS 17+, Apple Pencil | All §2.1 budgets measured and met. Every milestone gates on R1 and R2. |
| **Tier 2 — best effort** | Android 10+ tablets with Chrome, stylus where available | Works well on modern high-end tablets; no milestone gates; no support promises for low-end devices. |
| **Tier 3 — development** | Desktop Chromium | Full functionality for development; useful for dogfooding and automated tests. |
| **Unsupported** | Older iPads, desktop Safari, Firefox | Show an explicit capability warning at boot; do not silently underperform. |

The boot-time `Capabilities` check should detect a Tier-1 iPad (or, failing UA-independent detection, at least verify required APIs) and show a clear “this device may not meet performance targets” banner on Tier 2/3 rather than degrading silently.

### 11.2 Feature matrix

| Capability | iPad Safari (M1+) | Android Chrome | Desktop Chromium | Fallback |
|---|---|---|---|---|
| OffscreenCanvas in worker | Yes (17+) | Yes | Yes | Main-thread raster |
| `transferToImageBitmap` | Yes | Yes | Yes | `OffscreenCanvas` retained |
| `createImageBitmap` from Blob | Yes | Yes | Yes | `Image` element |
| OPFS sync access handle | Yes (worker) | Yes | Yes | Async OPFS writes |
| File System Access | No | Partial | Yes | OPFS + share/download |
| Web Share with files | Yes | Yes | n/a | Download |
| Web Locks | Yes | Yes | Yes | `BroadcastChannel` best effort |
| `navigator.storage.persist` | Yes | Yes | Yes | Prompt user |
| Apple Pencil pressure | Yes | n/a | n/a | — |
| Stylus pressure (Android) | n/a | Device-dependent | — | Constant width + velocity |
| `getCoalescedEvents` | Yes | Yes | Yes | Use raw pointermove |
| `getPredictedEvents` | Yes | Yes | Yes | Disable prediction |
| WebGL2 | Yes | Yes | Yes | Canvas2D only |
| SharedArrayBuffer | Needs COOP/COEP | Same | Same | Avoid |

Feature-detect at runtime; never UA-sniff for capability decisions (UA sniffing only for tiny cosmetic fixes). A `Capabilities` module returns a frozen object at boot; renderer chooses a profile (e.g. raster-in-worker vs main).

### 11.3 iPad specifics to validate in M0 (spike, timeboxed 3 days — R1 and R2)

- OPFS `createSyncAccessHandle` throughput for append writes (e.g. 1–10MB) in a worker.
- Range-read latency (`read({at})`) for random 64KB reads — this governs open speed.
- Canvas2D raster throughput: strokes per ms, text per ms at 512² tiles (test both M1 Pro at 120 Hz and M1 Air at 60 Hz).
- rAF cadence with Pencil; measured refresh rate detection; actual frame budget headroom with tiles + overlay on both devices.
- Memory ceiling before Safari kills the tab (test 200MB/400MB/600MB working sets).
- File input → OPFS copy speed for a 200MB file (streamed).
- Share-sheet export of a 100MB+ file (memory, failure modes).
- Behavior in split view / Stage Manager (dpr and resize).
- Print path: confirm `window.print()` on iPadOS, and whether a generated PDF via share sheet is the reliable route for high-DPI print export.

Any failed spike changes the plan (e.g. if sync-handle throughput is poor, batch appends larger; if memory ceiling is low, shrink caches).

### 11.4 Android tablets (best-effort validation, not gating)

- One high-end tablet (e.g. Galaxy Tab S9 class) for smoke testing.
- Stylus pressure reporting on Samsung S Pen vs generic.
- Chrome's canvas memory and raster performance vs Safari.
- Download/share behavior for large files.

### 11.5 PWA and offline

- Manifest + service worker caching the app shell and bundled fonts; versioned cache with prompt-to-update.
- No network dependency at runtime; offline is the default state.
- Install prompts on iPad are weak (Add to Home Screen manually); document it in onboarding.
- `beforeinstallprompt` only on Chromium.

### 11.6 Deployment

- Static hosting (any CDN) + immutable asset hashes; small HTML; no server logic.
- Optional COOP/COEP headers only if/when a feature (SharedArrayBuffer, wasm threads) requires them; design v1 without.
- Error telemetry is opt-in only; the app must work fully offline and without accounts.

### 11.7 Native wrapper (contingency, not v1)

If iPad file access or performance proves unacceptable, wrap with Capacitor to get Files/iCloud integration and a WKWebView with a tuned canvas. Keep the web app as the single codebase; the wrapper adds native file bridging and nothing else. This is **not** a planned milestone — trigger it only if M0 or beta shows a blocking web-platform limit.

---
## 12. Quality strategy

### 12.1 Testing layers

| Layer | Tooling | What it covers |
|---|---|---|
| Unit (pure logic) | Vitest | camera math, LOD selection, tile keys, simplification, op/undo, format encode/decode round-trip, journal replay |
| Golden image | Vitest + node-canvas? (no) → run raster tests in Playwright under Chromium; store accepted PNGs | stroke outlines, brush stamps determinism, text rendering, tile seams, LOD sharpness |
| Property/fuzz | fast-check + a fuzz harness for the format parser | parser never throws on corrupt input; round-trip equality |
| Integration | Playwright (Chromium) | open → draw → undo → reload → state restored; import/export |
| Perf regression | Playwright + synthetic generators, on-device runs | budgets in §2.1; fail CI on desktop regressions beyond 15% |
| Device lab | Manual checklist on R1 + R2 (+ one Android tablet, smoke) | gesture feel, Pencil pressure, palm rejection, memory, storage, print |

**Golden-image tests are non-optional** for a drawing app: they catch seams, AA differences, pressure-curve bugs, and text regressions that unit tests miss. Keep a small (20–40 image) suite; regeneration requires review.

**Determinism:** brush stamps seeded; no `Math.random()` in render paths; text metrics may vary across platforms, so multi-platform goldens must tolerate AA/metric differences (compare perceptual hash with a threshold, or only assert geometry AA on Chromium).

### 12.2 Crash and corruption testing

- Fuzz the container: random truncation at every offset category, bit flips, bogus lengths, huge counts. Requirements: no crash, clear error, no data loss for unaffected chunks.
- Kill the tab mid-flush (Playwright/DevTools) repeatedly; assert recovery from journal.
- Fill storage to quota; assert graceful “storage full” with export path.
- Test files from “the future” (version+1) and “the past” (version−1 if migrations exist).

### 12.3 Definition of done for every feature

- Budgets in §2.1 still met on R1 and R2 (measured, not assumed).
- Undo works; edit persists across reload.
- Golden images updated intentionally, not accidentally.
- Empty state, error state, offline state handled.
- No new console errors/warnings in Safari (Safari is stricter about some APIs).
- Accessible keyboard path for the feature where applicable.

---

## 13. Milestones and todo list

Estimates are for **one experienced engineer working full-time** and are guidance, not commitments. Each milestone ends with a demo on **both reference iPads (R1 M1 Pro 120 Hz and R2 M1 Air 60 Hz)** plus a written perf report. Android is smoke-tested only.

### M0 — Spike & validate (1.5 weeks) 🔬

Goal: de-risk the assumptions that can invalidate the architecture. No polish; throwaway code allowed. Run every spike on **both R1 and R2**.

- [ ] M0-1 Scaffold repo: Vite + TS strict + Svelte + Vitest + Playwright; CI on GitHub Actions (typecheck, unit, chromium e2e).
- [ ] M0-2 **Raster spike:** 512² Canvas2D tile; draw 2k variable-width strokes + 200 text blocks; measure raster ms on R1, R2, and one high-end Android. Record numbers.
- [ ] M0-3 **Composite spike:** 20 resident `ImageBitmap` tiles; pan/zoom composite at 120 Hz on R1 and 60 Hz on R2; measure frame times, dropped frames, and **runtime refresh-rate detection**.
- [ ] M0-4 **OPFS spike:** worker sync handle; append 5MB, read 64KB at random offsets, measure throughput/latency; `persist()` behavior.
- [ ] M0-5 **File input spike:** import 200MB `File` → OPFS via streaming slices; measure time and memory. Test export via share sheet.
- [ ] M0-6 **Pencil/input spike:** pointer events + `getCoalescedEvents` on R1 (120 Hz) and R2; measure input-to-ink latency; verify `pointercancel` behavior.
- [ ] M0-7 **Memory ceiling spike:** grow canvas/bitmap memory until Safari kills the tab; record the ceiling on both iPads.
- [ ] M0-8 **Print spike:** generate a minimal vector PDF (a few paths + one embedded font) and verify it prints correctly via AirPrint/share sheet from iPadOS. Confirm whether `window.print()` is usable at all or if share-sheet is the only path.
- [ ] M0-9 Write `docs/spikes.md` with results and any plan changes; update §2.1 targets if needed. **Go/no-go review.**

**Exit criteria:** numbers for raster, composite, OPFS, import, latency, memory, and print on R1 and R2; no unresolved blocker. If composite or raster misses budgets on R1, prototype the worker-render or WebGL path before M4 (updates §5.7 and the milestone order). If print via share sheet fails, escalate as a product risk and discuss a native wrapper.

### M1 — Infinite canvas foundation (2 weeks) 🧱

Goal: buttery pan/zoom over an empty canvas, then over a synthetic document. No drawing tools yet.

- [x] M1-1 Camera: center/zoom state, screen↔world transforms, clamping (A5), zoom-to-cursor, fit-to-content; unit tests including a 1e6-coordinate precision test. *(fit-to-content is implemented and tested and now frames a document when it opens (`app/open-view.ts`). The synthetic bench still keeps the boot camera at zoom 1, because fitting 2000 strokes into one viewport makes them sub-pixel. There is no dedicated fit-to-content UI action yet.)*
- [x] M1-2 Single rAF scheduler with `RequestFrame()` wake discipline; stop when idle; frame budget from refresh rate; HUD (frame times p50/p95, tile stats). *Idle-stop asserted in `tests/e2e/idle.spec.ts` against real rAF.*
- [~] M1-3 Touch gestures: one-finger pan (Hand tool), two-finger pan/pinch with focal anchoring, cancellation; pointer capture; `touch-action:none`. **Inertia is not implemented.** Pinch, focal anchoring, cancellation, and hover-vs-press are unit-tested; two-finger pan and pinch are covered end to end with real CDP multi-touch (`tests/e2e/gestures.spec.ts`); nothing has run on hardware.
- [~] M1-4 Mouse/trackpad: wheel pan, ctrl+wheel zoom, keyboard. **Space-drag is not implemented.** Wheel, ctrl+wheel and keyboard (arrows, `+`/`-`, `0`) are done and covered by unit + e2e tests.
- [~] M1-5 Tile math: world-aligned keys, LOD selection, visible-tile enumeration, ancestor/descendant fallback, overscan. **Descendant fallback is not implemented** (only nearest ancestor). Keys, LOD, enumeration and ancestor chain are unit-tested.
- [~] M1-6 Tile cache: LRU with byte budget, `ImageBitmap` lifecycle (`close()`), stats; placeholder tile rendering (checker/blank) for missing tiles. **No placeholder tile rendering** — missing tiles draw the background or an ancestor. Cache and close-on-evict are unit-tested.
- [~] M1-7 Compositor: draw tiles with one transform; integer-snapped blits to avoid shimmer at boundaries; verify no seams (golden test with a checkerboard). **The golden checkerboard seam test does not exist**; the snapping rule is unit-tested through `projectBlitRect`.
- [x] M1-8 Renderer interface + a `NullRenderer` and `DebugTileRenderer` (draws tile borders + LOD labels) to validate LOD/culling visually. *Plus `TileRenderer`, the production path.*
- [x] M1-9 Synthetic document generator + a “bench mode” page that loads N random strokes without the file format. *The app boots into the bench document; `?hud=1`, `?renderer=debug`, `?renderer=none`.*
- [ ] M1-10 Device pass: pan/zoom budgets with 10k strokes visible; tune overscan/LOD bias. **Not done — needs both reference iPads, and M0-9 is open, so there is no trusted baseline to compare against.**

**Exit:** 120 Hz iPad holds ≤8.3 ms p95 pan/zoom with 10k cached-stroke objects; no blank tiles visible while panning; idle CPU ~0.

### M2 — Scene model, pens, overlay drawing (2.5 weeks) ✒️

Goal: draw crisp pen strokes that commit into tiles; undo; eraser.

- [x] M2-1 Scene object types + `SceneStore` + ops + inverse ops + undo/redo stack with bounds; unit tests. *(Pen strokes only; `brush`/`text` added in M3. Undo bounded at 200 entries or 32 MB retained geometry.)*
- [~] M2-2 rbush spatial index; insert/remove/update on edits; viewport/tile queries; hit test API; performance test at 100k objects (<0.3 ms query). *Insert/remove/query and the 100k perf test are done (measured p50 0.011 ms). The precise hit-test API landed with M2-9 (`scene/hit-test.ts`: distance to the centreline against the pressure-tapered width). **Text selection still has no caller**, so its hit-test shape is unexercised.*
- [~] M2-3 Styles table (color, width, opacity, blend, pen preset) and layer scaffolding; styles deduplicated by `(color, opacity, width, blend)`. *Table, dedupe, validation and load-time `define` are done. **Layer scaffolding is not implemented** (plan §14.1 item 3 — layers user-visible in v1? — is still open). Pen preset is not part of `StyleSpec` yet; presets land with M2-10.*
- [~] M2-4 Input pipeline: normalized samples, coalesced batching in rAF, palm rejection, second-finger cancel → gesture, pressure normalization per pointer type. *Coalesced batching (`getCoalescedEvents`), second-finger cancel, pen-owns-the-gesture palm rejection, and per-type pressure normalization are implemented and unit-tested (`src/input/tool-input.ts`, `samples.ts`). A pen stroke now survives a palm landing and a palm's `pointercancel`; a pen landing on a touch stroke takes over. The pinch hand-over was fixed: after a second finger voids the stroke, both fingers' moves reach the camera, which is what makes pinch and two-finger pan work (`tests/e2e/gestures.spec.ts`). **Prediction (`getPredictedEvents`) is not implemented**; the pen cooldown after a lifted stylus is not implemented either — a touch simply does not draw while a pen is active.*
- [x] M2-5 Overlay canvas + in-progress stroke rendering (vector, crisp) with predicted-point option behind a flag. *The overlay draws a crisp filled outline from the tool's live samples and is cleared on commit/cancel (`src/render/overlay-stroke.ts`, `src/render/outline-stroke.ts`). It previews the **committed outline** — the same `outlineOptionsFor`/`buildOutline` assembly the tile rasterizer uses, including the pressure floor and the nib's direction law — but skips resampling and smoothing, which would lag the pointer (ADR 0022). **Predicted-point option is not implemented.***
- [~] M2-6 Pen tool: Catmull–Rom smoothing, adaptive resampling, pressure→width, taper; outline polygon generation; round/flat caps; self-intersection handling. *The geometry pipeline exists and is tested (`src/scene/pen/`: centripetal smoothing, uniform resampling, pressure→width with a floor, a closed outline with round or flat caps and an optional distance taper, outline-derived bbox). Thinning and resampling are **screen-space** — scaled by `1 / (zoom × dpr)` at commit — so a stroke drawn at high zoom no longer stores a curve as long straight segments. **Truly adaptive (curvature-driven) resampling is not implemented**; the step is uniform but pixel-scaled. **Self-intersection is left to nonzero-winding `fill()`**; the plan's "union or stamp" fallback has not been needed. **No cap style is user-selectable yet**: `buildOutline` accepts `'flat'`, but every style is round. The round cap's fan is a fixed 32 segments rather than the plan's "LOD-aware" count, deliberately: the stored outline is resolution-independent and the same polygon is rebuilt at every LOD, so a count that varied would change the cap's extent between the commit-time bbox and the raster fill (see `docs/RENDERING.md`). **The tool itself (begin/update/end) is M2-4/M2-5.***
- [~] M2-7 Commit path: on pointer-up, add object → dirty tiles → queue raster → clear overlay; ensure no frame > 20 ms on commit. *Implemented as `ToolSession.end` + the dirty queue in `src/app/drawing.ts`; the overlay clears on the next frame. **No on-device commit-frame measurement yet** — the budget claim needs R1/R2.*
- [~] M2-8 Dirty-tile invalidation from edits (bbox→tiles at all LODs that could render the object? — see note) with budgeted queue and center-out priority. *`tilesInvalidatedBy` + `ancestorsOf` in `src/render/tile-key.ts`; the queue deduplicates and drains within `RASTER_BUDGET_MS`. **Only the commit-time ideal LOD is queued eagerly**; coarser cached ancestors are queued too, but the centre-out priority of plan §5.6 is not implemented (the queue is FIFO).*
- [x] M2-9 Whole-stroke eraser with hit testing + undo; eraser cursor on overlay. *`EraserTool` removes every stroke a circular probe touches, through one undoable `apply` per stroke; `e`/`p` select eraser/pen. The cursor is a ring sized to the true world radius, thickened **and** recoloured over ink so the active state is not colour-only (AGENTS.md §15). **Not measured on device**: the erase-frame cost and cursor latency need R1/R2.*
- [ ] M2-10 Pen presets: ink, pencil, marker (AA/seam verified); golden-image tests for each; pressure-curve tests. *A fourth preset, **nib**, was added at a user's request (ADR 0019): a calligraphic pen whose width follows the direction of travel — thin up/right, medium up, thick up/left — via `widthFactorAt` in `pen/outline.ts`. Pressure-curve and per-preset geometry are covered by unit/property tests; committed PNG goldens remain the open part of this task.*
- [~] M2-11 **Color palette** (§7.6): 16 curated + black/white as `{id, name, hex}` data; **one-tap swatch selection, no modal**; 48 pt targets; bottom dock / landscape rail; current-color chip; selected state = ring + checkmark (not color alone); `aria-pressed` + names; `1`–`9`/`0` shortcuts. Tray never closes on selection. *Landed in `src/ui/`: 18 named swatches, 48 pt targets, shared ring + checkmark swatch (`swatch.ts`, ADR 0005), `aria-pressed`, `1`–`9`/`0` shortcuts, and the current-colour chip (`current-colour-chip.ts`, which names the active colour and opens the shade sheet). A landscape media query turns the dock into a left rail of two columns and flips the toolbar's announced orientation (`aria-orientation`) to match, with the chip and sheet repositioned so they never sit behind it. Proven in `tests/e2e/palette.spec.ts` at 1024×768 (rail at the left edge, 48 pt targets, vertical orientation) and at iPad portrait size (bottom dock).
- [~] M2-12 **Shade sheet** behind the current-color chip: 5 tints + 5 shades + grayscale row; recents row (max 5) appearing only when populated. No hex input, wheel, or eyedropper in v1. *Built in `ui/shade-sheet.ts` + `ui/shade-sheet-content.ts`: a `role="dialog"` sheet derived from the active hue per open, five tints, five shades, the eight-grey row, a recents group that exists only when populated, one-tap choose-and-close, Escape / outside-tap dismissal, and focus return to the chip. Swatch names carry the base hue ("Ocean, tint 3") for screen readers. Covered end to end in `tests/e2e/settings.spec.ts`.*
- [~] M2-13 **Palette correctness checks:** all swatches inside a print-safe sRGB subset (cross-check with §9.9 PDF path); automated ≥3:1 contrast test per swatch; golden test that an `Ocean` stroke rasterizes to the exact palette hex; kid test in the device pass (change color in one tap, no instruction). *The contrast test exists (`palette.test.ts`, ADR 0005). Print safety is now measured: `print-gamut.ts` bounds CIELAB chroma and `print-gamut.test.ts` checks the palette, every derived shade, and the greyscale row (ADR 0010) — a chroma proxy, **not** a profile-based CMYK proof, which waits for M5's PDF path. The "golden" is `render/palette-golden.test.ts`, which pins the exact paint state (Ocean's hex, alpha, blend) through the production raster path; it is **not a committed PNG**, because no canvas runs in the node suite. **Kid test not done** — needs the device pass.*
- [x] M2-14 Remaining tool settings UI (size; opacity per tool via the preset) + keyboard shortcuts + persistent per-tool settings. Color is **per tool**, opacity is a **tool** setting — never per-swatch. *`ui/tool-settings-bar.ts` mounts a named size slider and the four preset buttons for the active tool — shown as **icon** buttons whose accessible names are the preset names (`ui/tool-preset-icon.ts`, ADR 0019); the size is shown as a circle drawn at exactly the tool's `widthPx`, colour, and stored opacity (`ui/tool-size-preview.ts`, ADR 0013) rather than as a pixel number, with the exact value kept in `aria-valuetext` and the tooltip. There is no opacity slider: the preset sets opacity (ADR 0013). The store clamps, persists per tool to `localStorage`, and restores the active tool on reload. Tool shortcuts `p`/`e` and colour shortcuts `1`–`9`/`0` are wired. The eraser's size slider drives its probe: the radius is the eraser's `widthPx` read as an on-screen diameter at the live zoom (`app/eraser-radius.ts`), so the control is not a no-op (it was one before this task). Proven end to end in `tests/e2e/settings.spec.ts` (per-tool persistence across reload, a marker's 40% Ocean compositing to exactly `(170, 196, 223)`, that 0.4 opacity previewed in the circle, the circle matching 30 px and 1 px settings, a small eraser missing ink a large one removes).*

**Note on invalidation:** an edit invalidates tiles at every LOD whose tile rect intersects the object bbox **and** which are currently cached or visible; do not eagerly re-raster the whole cache. Re-raster only visible/queued tiles; stale caches are lazily regenerated on demand.

**Exit:** input-to-ink ≤ 2 frames; drawing 10 strokes/s for 30 s stays within budget; strokes remain crisp across 0.1×–64× zoom after settle; undo/redo correct across 200 operations; golden tests green.

### M3 — Brushes + text (2 weeks) 🖌️

- [ ] M3-1 Stamp atlas generation (procedural, deterministic) with `ImageBitmap`s; seeded PRNG (mulberry32/xoshiro) shared by render and tests.
- [ ] M3-2 Brush tool: spacing, jitter (size/rotation/opacity), pressure/speed response; LOD-aware stamp skipping.
- [ ] M3-3 Brush presets (soft round, bristle, chalk, spray) + golden tests; determinism across reload (same seed → identical tiles).
- [ ] M3-4 Brush perf guardrails: per-tile stamp cap; degradation ladder entry; on-device benchmark.
- [ ] M3-5 Text model + layout (`measureText`, wrapping, alignment); bundled fonts loaded via `FontFace`; font availability gating for text tiles.
- [ ] M3-6 Text tool: click/drag to place a box; DOM textarea overlay transformed with camera; commit/cancel; IME on iPad/Android.
- [ ] M3-7 Keyboard-avoidance on mobile (visualViewport), zoom-to-cursor while typing, caret visibility.
- [ ] M3-8 Text raster: crisp at high zoom; golden tests at several LODs; measurement of text-heavy tile cost.
- [ ] M3-9 Toolbar UX for tool switching and brush previews, reusing the §7.6 palette component (brush gets its own independent color; tray edits the active tool only).
- [ ] M3-10 Color in text: text objects take a palette color from the same tray; verify print-safe conversion for the text color at export.

**Exit:** brush strokes look identical after pan/zoom/reload; text editing is smooth with IME; brush and text tiles meet raster budget on R1 and R2; all tools undoable; **every tool (pen, brush, text) can change color in one tap from the same tray.**

### M4 — Persistence, file format, fast open (2.5 weeks) 💾

Goal: real documents that survive reloads and open fast. **Build the format early enough to dogfood.**

*Status: the format, journal, autosave, and OPFS worker are in place and a
document survives a reload end to end (proven by the persistence e2e). Fast open
via lazy bucket hydration, the tile-cache section, import/export, File System
Access, multi-tab locking, and the perf benchmarks are not built. Exit criteria
(open budgets on device, kill-tab recovery, 500 MB edits) are **not met** —
nothing has run on hardware, and M0-9 remains open.*

- [x] M4-1 Write `docs/FORMAT.md`: byte layout, chunk types, CRC, versioning, forward/backward compatibility rules. *(Written for format v1; it is the normative source for the codec.)*
- [~] M4-2 Codec (TS): encode/decode header, footer, index, bucket summary table; round-trip + fuzz tests (no Rust yet; keep codec behind an interface). *(`src/persist/format/`: header, footer, manifest, bucketed object chunks, summary table, framed journal. Round-trip property tests and an exhaustive truncation/bit-flip/absurd-length fuzz suite pass. **No codec interface seam and no compression**: the format is one TS module, compression is reserved by the frame's flags byte but not implemented.*)
- [~] M4-3 Working store in memory → sector/bucket assignment; geometry SoA encoding; style/font/string dedup tables. *(Buckets are assigned by bbox centre on a 4096-unit grid; geometry is written as the stroke's SoA arrays; the style table is in the manifest. A load adopts the document's table as its style id space rather than interning into the boot-time table, and a stroke drawn with a colour interned after the checkpoint triggers a checkpoint (the journal cannot carry a style row) — see `persist/style-guard.ts`. **Font and string tables do not exist** — text is M3 and not built.)*
- [~] M4-4 `io.worker.ts` with OPFS sync handle: create/open/read-range/append/flush/truncate/close; `persist()` call; storage quota UI. *(`create`, `open`, range `read`, `append`, `write-at`, `truncate`, `close`, `exists`, `delete`, `list`, `persist`, `estimate` are implemented over a worker-held sync handle, with validated messages and typed failures. **`persist()` is never called by the app yet**, and there is **no storage quota UI**.*)
- [~] M4-5 Open path: header → footer → index → summaries → visible-bucket hydration → first paint; preview PNG fast path; cached-tile fast path. **Measure against §9.3 budgets.** *(`openContainerIndex` reads only header, meta, footer, and summaries; `readBucketObjects` hydrates one bucket. **The app does not yet use the lazy path** — it reads the whole file and hydrates every bucket — and there is no preview PNG or cached-tile fast path. No open budget has been measured.*)
- [~] M4-6 Journal: record framing, seq/LSN, debounced flush, visibilitychange/pagehide flush; replay on open; recovered-changes notice. *(Framing, LSN, 400 ms debounced flush, `visibilitychange`/`pagehide` flush, replay on open, torn-tail repair, and a one-time recovered-edit count are implemented and tested. **The recovered-changes notice has no UI yet** — the count is exposed and unshown.)*
- [~] M4-7 Checkpoint/compaction in worker with atomic OPFS replace; idle triggers; progress + cancellation; crash-safety tests. *(`DocumentStore.checkpoint` writes a temp file and copies it over the target, with a crash-safety test proving the original survives a failed checkpoint. **No idle trigger, no progress, no cancellation**, and the replace is a copy, not an atomic OPFS move — the protocol has no `move` operation.*)
- [ ] M4-8 Dirty-tile cache stored in the container (optional section), revision-keyed, validated with CRC; stale-cache fallback. *(Not started.)*
- [ ] M4-9 Import (streamed copy into OPFS) and Export (compacted copy, share/download with progress); recovery export for corrupt files. *(Not started; the format's recoverable-error classification exists for the eventual recovery export.)*
- [ ] M4-10 File System Access path for desktop Chromium: picker, persisted handle in IndexedDB, permission re-request; keep OPFS as the universal path. *(Not started.)*
- [~] M4-11 Multi-tab locking (Web Locks + heartbeat) and lifecycle flush. *(Lifecycle flush on `visibilitychange`/`pagehide` is implemented. **Web Locks and the heartbeat are not**; a second tab will open the same document and can conflict, and the platform's `STORAGE_LOCKED` error is surfaced but not handled as a take-over flow.)*
- [ ] M4-12 Perf: cold open / cached reopen / checkpoint benchmarks at 10/100/500MB; profile and iterate to budget. *(Not run; no on-device numbers exist, consistent with M0-9 being open.)*

**Exit:** all §9.3 and §2.1 open budgets met on iPad; kill-tab tests recover all but the last ≤500 ms; 500MB doc edits don't spike frames; fuzz suite green.

### M5 — Print/PDF export + product hardening (2.5 weeks) 🚢

**Print is a milestone-level deliverable, not a nice-to-have. Build it after persistence so page frames can reference real document content and fonts are already bundled.**

- [ ] M5-1 `PrintBackend`: same drawing primitives as the tile rasterizer, emitting PDF path/text operators; unit tests comparing rasterized PDF output to screen rendering for a reference document.
- [ ] M5-2 Vector PDF writer: path emission for pen outlines and brush stamps, font subset embedding, page setup; golden PDF tests (render PDF back to raster at fixed DPI and compare).
- [ ] M5-3 Page frame UI on canvas: draggable/resizable print region, page size/orientation/margins/scale mode, multi-page tiling (poster mode with crop marks).
- [ ] M5-4 Print preview rendered through the vector path at preview DPI; “Print…” action → PDF → share sheet (AirPrint) and save-to-Files.
- [ ] M5-5 Large-region print streaming: render page by page into the PDF without holding full-page 600 DPI bitmaps; enforce memory ceiling; progress + cancel.
- [ ] M5-6 Onboarding: first-run canvas, gestures cheat sheet, install/offline notes; empty-document guidance.
- [ ] M5-7 Document browser: recent documents (OPFS metadata), rename, duplicate, delete, storage usage, export/import.
- [ ] M5-8 Undo history UI (optional), shortcuts help sheet.
- [ ] M5-9 Error surfaces: storage full, permission denied, corrupt file, unsupported device → actionable messages.
- [ ] M5-10 Autosave indicator, recovery notice, “export a backup” nudge.
- [ ] M5-11 PWA: manifest, icons, service worker, update prompt, offline test.
- [ ] M5-12 Accessibility pass on chrome; focus management for dialogs; reduced-motion option.
- [ ] M5-13 On-device test matrix full run on R1 + R2; fix the top 10 issues; perf report; file bugs for the rest.
- [ ] M5-14 Security pass: no `eval`, sanitize UI text, validate all file inputs, CSP headers.
- [ ] M5-15 Telemetry (opt-in): crash reports, perf percentiles, feature usage; privacy policy blurb.

**Exit:** beta-ready on iPad; print/PDF output verified at 300/600 DPI on both reference devices and via AirPrint; documented limitations; export path proven with a 200MB file.

### M6 — Post-v1 backlog (ordered by expected value)

1. **Segment eraser** (split strokes, `ReplaceObject` ops) — high user value.
2. **Selection & transform** (bbox selection, move/scale/rotate of vector objects).
3. **Layer panel** (visibility, opacity, reorder, merge).
4. **More brushes** and a brush editor; optional GPU stamping path.
5. **Shape tools** (line, rect, ellipse, polygon) — reuse pen outline pipeline.
6. **SVG export** (straightforward from vector objects; distinct from the print/PDF path delivered in v1).
7. **Native wrapper** (Capacitor) for iPad Files/iCloud if web limits hurt.
8. **Rust/WASM codec and raster** if profiling still demands it after M4.
9. **Image objects** (pasted/imported raster images as objects) — needs asset chunks and LOD policy.

**Permanently out of scope:** canvas rotation, cloud sync/collaboration, accounts, third-party file import. Do not schedule these.

---

## 14. Risks and mitigations

| # | Risk | Likelihood | Impact | Mitigation / trigger |
|---|---|---|---|---|
| R1 | Safari Canvas2D raster is too slow for brush-heavy tiles | Medium | High | M0 spike measures it; degradation ladder; WebGL stamping path (§5.7); reduce stamp density |
| R2 | iOS canvas memory ceiling too low for large docs | Medium | High | Small tiles, aggressive `close()`, disk-backed geometry, preview fast path; measure ceiling in M0 |
| R3 | OPFS throughput/latency worse than expected | Low-Med | Med | Larger batched appends; synchronous handles; measure in M0; if terrible, reduce checkpoint frequency |
| R4 | Custom file format bugs lose data | Medium | Very high | CRC everywhere, fuzz tests, kill-tab tests, recovery export, format freeze before beta, keep journal replay simple |
| R5 | Lazy loading complexity balloons | Medium | Med | Index-of-summaries design (no object directory scan); enforce budgets with benchmarks; consider SQLite/WASM fallback if the codec dominates |
| R6 | Text fidelity differs across devices | Low (Tier-1 only) | Low-Med | Bundled fonts; golden tests on R1/R2 with tolerance |
| R7 | “Infinite” zoom precision artifacts | Medium | Med | Tile-local rasterization; world bound; precision tests; LOD cap |
| R8 | Scope creep (sync, shapes, layers) delays core | Medium | High | Decisions locked in §0; milestone exit criteria; explicit permanently-out-of-scope list |
| R9 | iPad file workflow disappoints users | Medium | Med | Import/export UX, share sheet, clear docs; native wrapper contingency |
| R10 | 120 Hz frame budget missed on R1 | Medium | High | Runtime refresh detection; 8 ms budget on R1; direct-composite optimization; 120 Hz is the *only* hard case, so optimize there first |
| R11 | Brush determinism drifts across reloads | Low | Med | Seed stored per object; seeded PRNG; golden tests; no `Math.random` in render |
| R12 | Multi-tab overwrite | Low | High | Web Locks + visibility heartbeat; test two-tab scenario |
| R13 | Team chooses WebGL/WASM too early | Medium | Med | Renderer interface boundary; M4 gate for Rust; benchmark-first rule |
| R14 | Perf regressions unnoticed | High | Med | CI perf tests + on-device report per milestone; HUD in dev builds |
| R15 | **Print output fails or is low quality on iPadOS** | Medium | High | M0-8 print spike; vector PDF via share sheet (not `window.print()`); golden PDF tests; native wrapper as fallback |
| R16 | Android expectations outrun best-effort support | Medium | Low-Med | Tier messaging at boot; do not promise Android parity; document unsupported devices |

### 14.1 Explicit open questions

1. What is the acceptable maximum document size advertised to users? (Drives memory/format tuning.) — *suggest 500MB / 250k objects.*
2. Print paper sizes and DPI to support out of the box? (Default: A4/Letter, 300 DPI; A3 as an option.) — *confirm before M5.*
3. Are layers user-visible in v1? (Currently format-only.) — *suggest not; confirm at M2.*
4. Should the app hard-block older iPads at boot, or run in a warned “unsupported” mode? — *suggest warn, don’t block.*

### 14.2 Decided (no longer open)

- ~~Third-party format import~~ — **out of scope**.
- ~~Cloud sync / collaboration / accounts~~ — **out of scope, permanently**.
- ~~Canvas rotation~~ — **out of scope, permanently**.
- ~~Minimum device~~ — **M1 iPad or later**; iPad Pro M1/M2 (120 Hz) and iPad Air M1 (60 Hz) are the reference devices.
- ~~Print export~~ — **in scope for v1** (M5).
- ~~Color selection UI~~ — **curated 16 + black/white palette, one tap, no modal**; a color wheel, hex input, and eyedropper are deliberate non-goals for v1 (§7.6).

---

## 15. Working agreement / engineering practices

- **Benchmark-first:** any rendering or persistence change includes before/after numbers on R1 (120 Hz) in the PR description; R2 when the change is likely to hit the 60 Hz floor.
- **No feature without a budget:** new features declare their per-frame cost and get a test or HUD counter.
- **Small PRs; main always runnable on device** (deploy previews on every PR so device testing is easy).
- **Format changes require** a version bump, a migration test, and a `docs/FORMAT.md` update.
- **Render code review checklist:** allocations in loops, culling present, state batching, no filters/shadows, `close()` of bitmaps, no per-frame strings.
- **Device testing is weekly, not at the end.** Keep the reference devices charged and the build installed.
- **Document decisions** in `docs/adr/NNNN-title.md` as they are made; this plan is the starting point.

---

## 16. Definition of v1 done (the one-page checklist)

- [ ] Draw with pen, brush, eraser, and text on an infinite canvas on M1 iPads (Android best-effort).
- [ ] Pan/zoom holds the §2.1 frame budgets on **both R1 (120 Hz) and R2 (60 Hz)** with 10k+ visible objects.
- [ ] No visible pixelation when static at any zoom in 0.1×–64×; softness during motion ≤2× upscale.
- [ ] Input-to-ink latency ≤2 frames on iPad with Pencil.
- [ ] Open 100MB in <750 ms and 500MB in <1.5 s on R1 (cached reopen <100 ms); edit remains smooth.
- [ ] Autosave with ≤500 ms exposure; crash recovery verified by kill-tab tests.
- [ ] Import/export proven with a 200MB file via share sheet and download.
- [ ] **Print/PDF export at 300 DPI verified via AirPrint and save-to-Files on both reference iPads.**
- [ ] **Color change is one tap, no modal, for a child with no instruction** — verified in the device-lab kid test, with 48 pt targets, ring + checkmark selected state, and print-safe palette colors.
- [ ] Undo/redo, keyboard shortcuts, multi-tab lock, storage-full handling.
- [ ] Golden-image, golden-PDF, and fuzz suites green; perf report published.
- [ ] No known data-loss bugs; documented limitations and recovery steps.
- [ ] No sync, no rotation, no third-party import — and no half-built scaffolding for them.

---

## Appendix A — Suggested package/tooling choices

| Need | Choice | Notes |
|---|---|---|
| Build | Vite | fast HMR, worker support |
| Language | TypeScript strict | `noUncheckedIndexedAccess`, `exactOptionalPropertyTypes` |
| UI chrome | Svelte | no runtime in the render loop |
| Spatial index | rbush | battle-tested; wrap it |
| PRNG | mulberry32 (tiny, deterministic) | seed stored per object |
| Compression | fzstd or lz4-wasm | codec ID in chunk header for future zstd |
| CBOR | `cbor-x` (worker only) | manifest/summary tables; keep it out of the frame path |
| Testing | Vitest, Playwright, fast-check | golden images in Playwright; golden PDFs via `pdfium`/`mutool` rasterization in CI |
| PDF generation | Small in-house writer for paths + font subsets, or `pdf-lib` if font subsetting is adequate | Must support vector path operators and TrueType subset embedding; validate in M0-8 |
| Lint/format | ESLint + Prettier | enforce no `any` in render paths |
| CI | GitHub Actions | typecheck, unit, e2e, build size check |
| Error reporting | Sentry (opt-in) or self-hosted | no PII in payloads |
| Fonts | Inter, Literata, a handwriting face, JetBrains Mono | OFL licensed; bundled woff2 |
| Optional WASM | Rust + wasm-bindgen | only if M4/M6 profiling justifies |

## Appendix B — 60fps / fast-open cheat sheet

- Composite cached tiles only; never redraw committed vectors on pan/zoom.
- One rAF, budget from refresh rate, stop when idle.
- Draw the in-progress stroke on a separate overlay canvas.
- Invalidate by bbox → tiles; raster only visible/queued tiles within a time slice.
- LOD pyramid + refine on settle (≈150 ms); fallback to ancestor tiles, never blank.
- Device-pixel-accurate tiles at rest; that is what removes pixelation.
- All I/O, parsing, decompression in workers; range reads only; index of summaries, not objects.
- Debounced append-only journal + idle checkpoint; flush on `visibilitychange → hidden`.
- Print renders from vectors at full detail — never upscale the screen tile cache.
- Color: one tap on a visible swatch. No dialog, no wheel, no hex. Palette colors are print-safe.
- Measure on the iPad; the desktop is not the target. R1 (120 Hz M1 Pro) first, R2 (60 Hz M1 Air) as the floor.

## Appendix C — v1 palette (16 colors + black + white)

Chosen in-gamut for CMYK print, named for kids, and ordered so adjacent swatches stay distinguishable — including for common color-vision deficiencies. **Do not reorder into a rainbow; red next to green is the trap.**

| # | Name | Hex | Notes |
|---|---|---|---|
| — | Black | `#1A1A1A` | default ink; not pure `#000` (softer on screen, prints cleaner) |
| — | White | `#FFFFFF` | opaque “paper” color for covering; swatch has a visible border so it reads as a color, not an empty slot |
| 1 | Smoke | `#6B6B6B` | mid grey, for shading |
| 2 | Ink Blue | `#25406B` | dark blue; reads like pen ink |
| 3 | Sun | `#F5C518` | warm yellow |
| 4 | Grape | `#8A5CC7` | purple |
| 5 | Tangerine | `#F08A24` | orange |
| 6 | Teal | `#1F9C8F` | blue-green |
| 7 | Lava | `#D93A2B` | warm red |
| 8 | Bubblegum | `#E86AA6` | pink |
| 9 | Grass | `#4CA64C` | green |
| 10 | Ocean | `#2B6CB0` | medium blue |
| 11 | Cocoa | `#8B5E3C` | brown |
| 12 | Sky | `#68B8E8` | light blue |
| 13 | Rose | `#C97B84` | muted red-pink, distinct from Bubblegum |
| 14 | Leaf | `#8BC34A` | light green |
| 15 | Sand | `#E0CDA9` | warm neutral / skin-tone-adjacent |
| 16 | Mint | `#9FD8C8` | pale teal, for fills and highlights |

Rules for changes: every edit must pass the automated ≥3:1 contrast test against the tray background, sit inside the print-safe gamut, and keep hue separation from its tray neighbours. The ordering above deliberately alternates hue families so no two similar colors sit side by side.

<!-- END -->

