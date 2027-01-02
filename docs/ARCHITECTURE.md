# Architecture

**This document describes the code as it exists today.** It covers M1 (the
infinite canvas), the M2 work landed so far (the scene model, ops, undo, the
spatial index, the style table, the pen geometry pipeline, and the drawing
vertical slice: tool → commit → dirty tiles → overlay), and the M4 persistence
foundation (the `.srfn` codec, the journal, autosave, and the OPFS I/O worker).
Modules listed in the plan's map (§4.1) but not described here do not exist yet.
If this doc and the source disagree, the doc is wrong.

## Status: M2 drawing + M4 persistence + gallery

The pen draws end to end with a colour tray, the document survives a reload, and
several images now live side by side. Under the drawing layer sit a checksummed
binary container, an autosave journal, and an OPFS worker; a stroke committed to
the scene is appended to the file within the 400 ms debounce and replayed on the
next open. A JSON sidecar catalogs the images for the gallery (ADR 0018).

The repository contains the toolchain, the camera, tile math, a tile cache, a
single rAF scheduler, the compositor, pointer/wheel input, a synthetic document
bench, and:

- **`src/scene/`** — object types, `SceneStore`, ops with inverses, a bounded
  undo stack, an rbush-backed spatial index, a deduplicated style table, the pen
  pipeline (smoothing → resampling → outline → bbox), and the exact hit test the
  eraser uses.
- **`src/tools/`** — `PenTool` collects samples into a stroke; `ToolSession` is
  the commit path (add → inverse op → dirty tiles); `EraserTool` is the
  whole-stroke erase path (query → exact hit test → remove → inverse op).
- **`src/render/`** additions — the scene rasterizer, tile draw plans, overlay
  stroke rendering, the eraser cursor, and dirty-tile invalidation.
- **ADR 0016** — rbush and fast-check were added, verified, and recorded.
- **ADR 0004** — dirty-tile invalidation: eager at the commit-time LOD and its
  cached ancestors, lazy elsewhere.
- **`src/ui/`** — the colour tray (M2-11): the fixed palette as real buttons that
  write the active tool's colour through `tool-settings`; the gallery screen and
  its Images button (ADR 0018); and the iOS Add to Home Screen hint (ADR 0024).
- **ADR 0007** — the document canvas is paper white, so the plan's default black
  ink is visible on first launch.
- **`src/persist/`** — the `.srfn` container codec (header, footer, manifest,
  bucketed objects, framed journal), a fuzz-tested parser, the lazy open index,
  the autosave policy, a scene↔container bridge, the document file protocol, an
  OPFS I/O worker with validated messages, and the gallery catalog over that
  client.
- **ADR 0009** — the container's footer is fixed after the manifest and the
  journal appends to EOF, so a flush is one pure append and recovery is
  arithmetic rather than a scan of the file's tail.
- **ADR 0018** — images are `.srfn` files; a JSON sidecar holds dates and
  previews, and the gallery is a boot route. The file format is unchanged.

**What draws today:** the default app is the pen on an empty canvas. A pointer
drag commits a stroke, which invalidates its tiles and rasterizes into the shared
tile cache; pan and zoom, ctrl+wheel, keyboard pan/zoom, and ctrl+z/y undo/redo
work. `p` and `e` switch between the pen and the whole-stroke eraser, which
removes any stroke its probe touches and is undoable like a commit. The colour
tray (M2-11) is docked at the bottom: one tap selects a palette swatch for the
active tool, and `1`–`9`/`0` do the same from the keyboard. The chip above the
tray shows the active colour and opens a shade sheet of five tints and five
shades of that hue, with a recents row that appears once a shade has been used
(M2-12). Blacks and greys live in the palette rather than the sheet. A settings bar at bottom-left carries the size slider — shown as a
circle drawn at exactly the tool's width, colour, and opacity — and the four pen
presets (ink, pencil, marker, and the calligraphic nib, ADR 0019) for whichever
tool is active, as **icon buttons** whose accessible names stay the preset names.
It persists per tool (M2-14). There is no
opacity slider: the preset sets opacity (ADR 0013). "Erase all" and the perf HUD
are hidden until a triple-tap reveals both (ADR 0014). The **Images** button
top-right opens the gallery: previews with creation and last-access dates, sorted
by last access; tapping an image opens it, alongside New image and a two-step
Delete. `?mode=bench` keeps the M1 synthetic-document bench for measuring
composite cost.

**Persistence:** on boot the app opens the most recently accessed `.srfn`
document in OPFS, or creates the legacy first one, and attaches autosave. Every
committed edit — a stroke, an erase, an undo, a redo — is journaled through the
store's edit observer, appended within the debounce, and replayed on the next
open, so a reload brings the ink back. The gallery's catalog is metadata only:
losing it costs dates and previews, never artwork. What is
**not** built: pen presets' golden images (M2-10; the palette-to-pixels golden
that M2-13 asks for exists and pins paint state, but no committed PNG raster and
no Chromium harness for one), lazy per-bucket hydration into the live renderer
(the parser exposes the summary index, but the app opens the whole document), the
container tile-cache section, File System Access pickers, multi-tab locking, and
import/export UI. A tap commits nothing — the dot's appearance is an open product
question, not an oversight. The print-gamut check (M2-13) is a CIELAB chroma
proxy for CMYK safety, not a profile-based proof; the kid test in the device pass
is also still open, and R1/R2 numbers are unmeasured throughout (M0-9).

M0-9 (the go/no-go spike review) is **open**: the recorded spike numbers were
measurement artifacts and could not be trusted. M1 and M2 proceed on the
assumption that the plan §2.1 budgets hold, which is a decision, not a
measurement. See `docs/spikes.md`.

## What runs today

```
index.html
  └─ src/app/main.ts            composition root: camera, variant choice, teardown
       ├─ src/app/app-boot.ts   shared scaffolding: camera, resize, scheduler, input host
       ├─ src/app/drawing-app.ts  the drawing variant: wires session + frame + input
       ├─ src/app/drawing.ts    the drawing session: scene, tool, commit path
       ├─ src/app/document-boot.ts  pick a document: route id, last access, or first
       ├─ src/app/document-session.ts  open/create + autosave for one file
       ├─ src/app/save-status.ts       the one "is my drawing being saved?" state
       ├─ src/app/drawing-persistence.ts  lifecycle flush + gallery preview capture
       ├─ src/app/open-view.ts  frames a loaded drawing in the viewport
       ├─ src/app/gallery-app.ts  the gallery route: catalog, cards, delete, new
       ├─ src/app/debug-chrome.ts  shared visibility of the HUD + Erase all (ADR 0014)
       ├─ src/app/error-log.ts  bounded capture of window errors and rejections
       ├─ src/app/error-panel.ts  the debug panel that renders the error log
       ├─ src/app/erase-all.ts  whole-drawing clear as one undo entry (ADR 0011)
       ├─ src/app/dirty-tile-queue.ts  deduplicated, budgeted raster queue
       ├─ src/app/frame.ts      the per-frame body
       ├─ src/app/shell.ts      two stacked canvases, touch-action:none
       ├─ src/app/zoom-guard.ts  cancels browser pinch/wheel/keyboard zoom
       ├─ src/app/tile-rasterizer.ts   bench document → ImageBitmap tiles (bench mode)
       ├─ src/tools/            pen tool + commit path
       ├─ src/scene/            object model, store, undo, index, pen geometry
       ├─ src/input/            gestures + wheel + tool routing
       ├─ src/camera/           projection and camera ops
       ├─ src/render/           tiles, LOD, cache, scheduler, compositor, raster
       └─ src/perf/             refresh rate, HUD, synthetic document
```

`src/app/main.ts` is the only file allowed to import across module boundaries
freely; nothing may import `app` (AGENTS.md §7). It owns the camera, builds the
shared scaffolding via `app-boot.ts`, and picks the route: gallery
(`?view=gallery`), drawing (`drawing-app.ts`, default), or bench (`?mode=bench`,
in `main.ts`).

`src/app/drawing.ts` is the seam where the modules meet. It is deliberately
mechanical: every interesting rule lives in the module it belongs to, and this
file only encodes the **ordering contract** no single module can state — input
appends and asks for a frame; the frame drains dirty tiles within a budget, then
composites, then draws the overlay. The dirty queue it drives lives in
`dirty-tile-queue.ts` so the budget and dedupe rules are testable without a
canvas.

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
- `fitToContent` frames an opened drawing. `app/open-view.ts` calls it from the
  persistence load hook, so an image opens showing all of its content with the
  same margin the gallery preview uses, instead of the boot camera's origin. An
  empty drawing is left at the origin at zoom 1. It is deliberately **not** used
  for the synthetic bench document, where fitting 2000 strokes into one viewport
  makes them sub-pixel and benches nothing.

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
| `stroke-path.ts` | cull a stroke to a tile, build its outline in tile-local units |
| `tile-draw-plan.ts` | pure paint list: z-order, style batching, missing-style report |
| `scene-rasterizer.ts` | the `Path2D` adapter that fills a draw plan into a tile |
| `thumbnail.ts` | fit a whole drawing onto a gallery preview and paint it |
| `overlay-stroke.ts` | the in-progress stroke on the overlay canvas, as the committed outline |
| `outline-stroke.ts` | builds the preview outline through the rasterizer's own assembly and fills it |
| `overlay-cursor.ts` | the eraser's radius ring, sized by its true world radius |

Load-bearing rules:

- **World-aligned tiles.** A tile covers `[i·S, (i+1)·S)` with `S = 512 / 2^lod`,
  so panning never invalidates a tile.
- **Tile addresses are exact, not packed.** `{i, j, lod}` is held in a
  `TileIndex` (three nested maps). A packed safe-integer key cannot hold two
  deep-zoom indices plus the lod without aliasing (ADR 0012).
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

Drawing-specific rules, all in `stroke-path.ts`, `tile-draw-plan.ts`, and
`scene-rasterizer.ts`:

- **Cull before tracing.** A tile queries the spatial index for its world rect;
  a stroke outside it is never traced. At lod 0 a tile is 512 units and a
  document spans ±1e6, so without culling every tile would draw everything.
- **Rasterize in tile-local coordinates.** Geometry is `Float32Array`, whose
  quantum at (1e6, 1e6) is ~0.06 units. Subtracting the tile origin before the
  path is built is what keeps a 16384× zoom sub-pixel accurate (plan §5.1,
  ADR 0012). Stored positions are additionally offsets from a per-stroke f64
  origin, so the quantum is set by the stroke's own extent rather than by its
  distance from the document origin.
- **Paint order is (layer, z, id).** The id tiebreak keeps two objects at the same
  `z` in a stable order across devices and reloads; `localeCompare` is avoided
  because paint order must not depend on runtime locale data.
- **Adjacent strokes sharing a style form one run**, and one state setup is made
  per run rather than per object. Only *adjacent* strokes merge — merging across
  a different style would reorder the z stack.
- **A missing style row is reported, not guessed.** An uninterned style is a load
  or interning bug; painting it a default colour would hide the bug behind
  plausible artwork.
- **One `fill()` per stroke with the nonzero rule**, which is the plan's answer to
  self-intersection (§7.1): a stroke crossing itself fills its crossings rather
  than punching holes.
- **The overlay is CSS pixels with `dpr` applied once** by `setTransform`, the same
  rule as the compositor.
- **The preview is the committed outline, not a polyline.** `overlay-stroke.ts`
  draws through `outlineForPreview` (`render/outline-stroke.ts`), which builds the
  same outline the tile rasterizer does — via the shared `outlineOptionsFor`, so
  the pressure floor, the nib's direction law, and the origin-relative coordinate
  frame (ADR 0012) are identical — and fills it with the nonzero rule. It is
  redrawn every frame and is *not* resampled or smoothed (that would lag the
  pointer), but the width laws run, so the ink under the pen is the ink that
  commits. A constant-width `stroke()` cannot express a pressure taper or a
  direction-dependent nib, and previewing one made a nib stroke look like a
  full-width bar that snapped to a hairline at pen-up (ADR 0022).
- **The eraser's reach is its own size setting.** The probe radius is the eraser
  tool's `widthPx` read as an on-screen diameter and divided by the live zoom
  (`app/eraser-radius.ts`), so the ring under the finger is the same physical
  size at any zoom and the settings bar's size slider genuinely changes what the
  eraser can reach. Before this wiring the slider moved and nothing happened; the
  e2e test asserting a small eraser misses and a large one erases is the guard.
- **The eraser cursor is a ring at the probe's real world radius**, so it shrinks
  and grows with zoom and tells the truth about how much ink one touch removes.
  Its over-ink state thickens the ring as well as recolouring it, because
  selection and state must never be signalled by colour alone (AGENTS.md §15).
  The pointer sets its position through the session; the frame body draws it, so
  input still never touches a canvas.
- **A preview is not a tile.** `thumbnail.ts` fits the drawing's content bounds
  into a padded 320×240 box and paints the same outlines and z-order as the tile
  rasterizer, once, off the frame loop. It never asks the tile pipeline for a
  viewport-shaped window: a preview must show the whole drawing, not the last
  camera position.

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
- **A pen owns the gesture**; touch input cannot pinch while a stylus is down, so
  a resting hand cannot disturb the canvas mid-sentence. Palm touches are tracked
  so every pointer-lift stays balanced, but they never reach the tool.
- **A pinch is scale about the focal point, then translate by the focal
  movement.** Applying only the scale makes a two-finger drag slide the document
  away from the fingers.
- **A hover is not a press.** A `pointermove` with no button down — a mouse
  crossing the canvas, a hovering Apple Pencil — returns `none` from the
  recognizer. Touch is the exception: it has no hover state, so a touch move is
  always contact even when Safari reports `buttons: 0`.
- **ctrl+wheel is zoom**, because that is how browsers report a trackpad pinch.
- Handlers use `offsetX/offsetY`, never `getBoundingClientRect`, and never touch
  a canvas (invariant 1).

`tool-input.ts` arbitrates between the camera and the drawing tool:

- **The tool reports whether the recognizer should also see an event.** A pen
  stroke must not pan the camera; a pinch must not draw. When no tool is mounted
  the camera owns every pointer, which is the bench's behaviour.
- **A pen outranks touch.** A palm landing while the stylus draws is ignored: it
  does not cancel the stroke, and `pointercancel` for the palm's id does not
  either. A pen landing on a touch stroke cancels the touch stroke and takes over.
- **A second *touch* voids the stroke and disables drawing for the rest of the
  gesture.** Re-armed only when every pointer lifts, so one palm cannot disable
  ink for the session while a stray third finger cannot start a new stroke
  mid-pinch. Once the pinch owns the gesture, *both* fingers' moves and lifts are
  reported to the recognizer — the router returns true for every move of a
  gesture that is no longer drawing. Swallowing them was a real bug: the stroke
  was voided but the camera never received a scale or focal delta, so an iPad
  pinch did nothing.
- **Coalesced samples are appended once per frame**, read from
  `getCoalescedEvents`; a platform that does not implement it falls back to the
  event's own position, so input still works where coalescing does not.
- **Only a pen's pressure is trusted as width input.** A mouse reports 0.5 while
  down and a finger often reports 0 or 0.5; treating those as real pressure would
  give every mouse stroke a mid-pressure width.
- **Pointer capture is best-effort.** `setPointerCapture` throws for a pointer the
  browser no longer considers active; aborting the handler there is exactly how a
  palm fails to cancel a stroke, so a `NotFoundError` is tolerated and anything
  else still throws.

### `src/tools/` — turning a gesture into a scene object

| File | Responsibility |
|---|---|
| `pen-tool.ts` | collect samples; reject non-finite input; build a `PenStroke` on lift |
| `tool-session.ts` | the commit path: add to store, push the inverse op, report dirty tiles |
| `eraser-tool.ts` | the erase path: index query → exact hit test → remove → inverse op |
| `tool-mode.ts` | the active-tool union and its keyboard shortcuts (`p`, `e`) |

- **A tap commits nothing.** A one-sample dot's appearance is an open product
  question; refusing is honest, inventing one silently is not.
- **A non-finite sample voids the stroke.** Committing the healthy prefix draws a
  stroke shorter than the gesture; dropping the bad sample draws a straight line
  across the gap. Both lie about input the tool cannot represent.
- **Pressure is all-or-nothing per stroke, decided by the first sample.** A later
  sample that omits the field carries the last value forward rather than tapering
  the stroke to a hairline.
- **The commit is atomic** (add + inverse op), and the dirty tiles are derived
  from the stroke's own bbox at the camera's current ideal LOD — the caller
  cannot commit ink and forget to invalidate it.
- **The eraser is stateless between samples** and erases through the same
  `apply` + `push` pair, so an erase is one undo entry per removed stroke and a
  drag over already-erased ink costs one query and no history. Every coalesced
  sample of a fast drag is its own probe, so the eraser cannot skip over a stroke
  between frames.
- **Switching tools cancels the stroke in progress**, because that gesture
  belongs to the tool that started it; committing it as the new tool would be a
  surprise, and the eraser would otherwise inherit half a pen stroke.
- **The width is resolved once per gesture and never re-resolved mid-stroke.**
  The style now depends on the camera zoom (ADR 0008), so `activeStyle` — which
  the frame body calls every frame for the overlay — returns the stroke's own
  style while one is in flight instead of re-reading the settings. Otherwise a
  zoom would produce a new style id and `setStyleId` would cancel the ink under
  the pen.

### `src/perf/` — instrumentation

`refresh-rate.ts` measures the display cadence rather than hard-coding 16.6 ms:
the median positive delta is snapped to a canonical rate within 10% tolerance.
`hud.ts` renders a throttled readout. `triple-tap.ts` is the pure detector behind
the HUD's touch toggle: three taps within a window, each within a slop radius of
the sequence's first, counted from `event.timeStamp` so it is deterministic.
`synthetic-document.ts` generates the bench document deterministically from a
seed.

The HUD is hidden unless `?hud=1` or the user triple-taps the canvas;
`attachHudTripleTap` in `hud.ts` is the DOM adapter, wired in `main.ts` so both
app variants get it. It toggles an `app/debug-chrome.ts` object rather than the
HUD directly: the HUD, the "Erase all" button, and the error panel register as
panels of one shared visibility, so the gesture reveals all of them or none
(ADR 0014). The toggle calls `scheduler.requestFrame`, because the loop idles and
a hidden HUD writes nothing. The HUD sits in the top-right corner, clear of the
bottom chrome.

The error panel is the on-device answer to "the app is broken and I have no
console": `app/error-log.ts` captures `error` and `unhandledrejection` from
`window` into a bounded (50-entry) log, and `app/error-panel.ts` renders it
newest-first directly below the HUD, sharing its top-right corner. Capture is installed by
`main.ts` before either route runs, so a boot failure is recorded too, but the
panel itself is mounted only on the drawing route — errors never cover the canvas
unless the user asked for the diagnostics. The panel writes only when an entry arrives, and
its Clear button is 48 pt like every other control. It is also the one part of
the app whose text stays selectable: the document baseline disables selection
everywhere except here, so an entry can be copied into a bug report (ADR 0026).

The generator deliberately spreads geometry over a configurable area. The M0-2
spike confined every stroke to a single 512-unit square, so it measured one
pathological tile rather than a document; the bench must not repeat that.

### `src/ui/` — chrome over the canvas

Every color control is the same 48 pt circle built by `swatch.ts`: the tray's
palette row, the shade sheet's tints/shades, the recents row, and the chip. It is
one builder because ADR 0005's contrast rule (ring *plus* checkmark, never colour
alone) is one rule — four copies of it would be four chances to drift.

The pieces and their responsibilities:

| File | Responsibility |
|---|---|
| `palette-tray.ts` | the fixed palette (M2-11) as a `role="toolbar"` of named buttons, with `1`–`9`/`0` shortcuts; a bottom dock in portrait, a left rail in landscape, with `aria-orientation` following the layout |
| `current-colour-chip.ts` | the always-visible active-colour button; shows the ink, opens the sheet (M2-11, M2-12) |
| `shade-sheet.ts` | the sheet's open/close lifecycle: `role="dialog"`, Escape, outside-tap, focus return |
| `shade-sheet-content.ts` | builds the tint/shade/grey/recents groups; a tap writes colour, records a recent, closes |
| `tool-settings-bar.ts` | the size slider — displayed as a circle at the tool's exact width, colour, and opacity — plus icon preset buttons for the **active** tool; no opacity slider (M2-14, ADR 0013) |
| `tool-size-preview.ts` | pure sizing rules for that circle: exact `widthPx` diameter, clamped; stored colour and opacity |
| `tool-preset-icon.ts` | the per-preset glyphs — vendored Lucide/Phosphor artwork, normalised to 24×24 and one paint channel (ADR 0020) — as markup (for tests) and as real SVG-namespace elements (for the bar); the glyph is `aria-hidden` and the button's name is the preset name (M2-14) |
| `icons/` | vendored third-party SVG icons with their upstream `LICENSE` files and a provenance README (ADR 0020); not generated, not edited by hand |
| `colour-controls.ts` | mounts chip + tray + sheet and repaints the chip from one subscription |
| `history-bar.ts` | the undo/redo buttons (M5-8, available from M2) |
| `erase-all-button.ts` | the 48 pt "Erase all" button: one tap clears the drawing as one undo entry, disabled when empty; hidden until the triple-tap reveals it (ADR 0011, ADR 0014) |
| `gallery-button.ts` | the always-visible 48 pt Images button in the drawing chrome |
| `gallery-screen.ts`, `gallery-card.ts` | the gallery route's DOM: header, status, card grid, dates, the preview as the open control, New, and the card-local two-step delete |
| `gallery-types.ts` | the gallery's view models and callbacks, shared by screen and cards |
| `install-hint.ts` | the dismissible Add to Home Screen note: iOS-Safari detection, standalone exclusion, and the plain-DOM banner (ADR 0024) |
| `save-error-banner.ts` | the alert that says the drawing is not being stored: `role="alert"`, top-centre, no pointer target, hidden while saves land (ADR 0025) |

All of it is plain DOM rather than Svelte, for the same reason the perf HUD is:
it is static chrome, not reactive scene state, and keeping it out of any framework
is what makes "frameworks may not live in the frame loop" true by construction.
The chrome is a sibling of the canvas container, not a child, so a tap on a
swatch cannot also start a stroke on the canvas underneath.

Two rules decide the shape of the colour flow:

- **Colour is per tool.** `drawing.ts` keeps `ToolSettingsStore.activeTool` in
  step on every tool switch (including the `p`/`e` keyboard path), so the tray,
  chip, and settings bar all edit the colour and size of the tool that will draw
  next, and there is no global "current colour" that could silently change
  another tool.
- **A shade choice is one tap and closes the sheet.** The recents row is recorded
  at the same moment and appears on the next open; it holds only non-palette
  colours, because a recent that duplicates a tray swatch would change nothing
  (plan §7.6 step 3).

The content builders are separate from the lifecycle because they are separate
ideas: "what the sheet shows" is derived data with rules (derived per open, names
carry the base hue, recents only when populated), while "when it is on screen" is
listener and focus management. `shade-sheet.ts` at one point held both and
exceeded AGENTS.md §6's 350-line limit; the split is also what made each half
readable on its own.

### `src/app/` — composition

`main.ts` picks a route: the gallery (`?view=gallery`), `createDrawingApp`
(default), or `createBenchApp` (`?mode=bench`). The two canvas variants share the
camera, the tile cache, the renderer, the HUD, and the single scheduler; they
differ only in what produces tiles.

`zoom-guard.ts` is installed by the composition root before either route mounts.
The canvas already owns its drags with `touch-action: none`, but the chrome is
outside it, so a pinch on the palette used to zoom the page and crop the fixed
layout. The guard cancels two-finger touch moves, Safari's `gesture*` events,
ctrl/⌘+wheel, and ctrl/⌘+`+`/`-`/`0`; the CSS baseline uses `pan-x pan-y` so
single-finger scrolling still works. Unmodified `+`/`-`/`0` remain the canvas's
own zoom. ADR 0023 records the accessibility trade-off.

`index.html` also carries the app's identity: the `<title>` and
`apple-mobile-web-app-title` (`Infina`) and a relative `./manifest.webmanifest`
link — relative because `%BASE_URL%` has no trailing slash and would paste the
base onto the file name. `public/manifest.webmanifest` holds the name, `display: standalone`, and the
`#FFFFFF` paper chrome; `app-identity.test.ts` reads both files rather than
mounting the app, because a name that misses one of them only shows up on a
device. Nothing renames the format or the storage identifiers — `.srfn`, `SRFN`,
the `sarafinity/` OPFS directory, and `sarafinity-default` keep their old spelling
(ADR 0027).

The same baseline in `index.html` declares `user-select: none` on `html, body`.
The chrome mounts beside the shell rather than inside it, so a rule on the canvas
container never reached the palette, the chip, the bars, or the gallery — and a
stylus drag that started on a label selected a fragment of it, raising iOS's
magnifier and callout over the drawing. One document rule covers every route and
every overlay that mounts later; the debug error panel sets `user-select: text`
on itself because copying a failure out is what it is for (ADR 0026).

`drawing.ts` builds the drawing session and exposes the two things the app needs —
a tool router for input and a `DrawingSession` for the frame body. Its rules:

- **One tile cache, shared with the bench.** Drawing and panning obey one memory
  budget and one eviction policy rather than growing a second.
- **The dirty queue is deduplicated and budget-drained.** A stroke crossing four
  tiles at two edits must not quadruple the work, and a frame may spend only
  `RASTER_BUDGET_MS` on it.
- **A commit also invalidates cached ancestors.** While the ideal tile rasterizes
  the compositor falls back to a coarse ancestor, so a stale ancestor is visible
  content, not merely a wasted cache entry.
- **Undo and redo dirty the tiles their object occupied.** The store's dirty rect
  is *discarded before* the mutation and read *after* it: the rect accumulates
  across edits until a frame consumes it, so reading before would invalidate the
  previous edit's tiles and leave the tile that actually changed stale. This was
  a real bug — two undos without an intervening frame re-rasterized the wrong
  region — caught by `drawing-undo-invalidation.test.ts`.
- **An erase is invalidated the same way a commit is**: the removed strokes' bbox
  at the ideal LOD plus its cached ancestors (ADR 0004).
- **A whole-drawing clear flushes the cache, it does not invalidate a rect.**
  "Erase all" removes every object, and their union bbox can cover the world
  bound, so a rect invalidation would enumerate millions of tiles. The clear is
  one history entry of many inverse ops (`UndoStack.pushGroup`); the cache is
  emptied (`TileCache.clear`) and the frame body's pan fill repaints what is
  visible (ADR 0011). The clear's undo/redo is recognised by the entry's op count
  and flushed the same way; a single-stroke undo keeps ADR 0004's rule.
- **The tool's screen-space width becomes a world width here.** `createStyleResolver`
  divides `ToolSettings.widthPx` by the camera zoom when it interns the style
  (ADR 0008). This is the one place with both the settings and the camera; `scene`
  stays zoom-agnostic, and the committed stroke keeps the world width the gesture
  implied.
- **Ids are time-sortable ULIDs, minted without consulting the store.**
  `object-id-factory.ts` mints a 26-character ULID whose prefix is the creation
  millisecond. It needs no store probe because the random tail cannot re-issue a
  loaded id, and two tabs (M4-11 locking is not built) cannot collide either.
  The renderer breaks an equal-`z` tie on the id, so the time prefix is what
  makes two strokes at the same `z` paint in drawing order; within a session the
  factory steps the id forward when the millisecond has not advanced, keeping a
  session's history strictly ordered. A document written by the old counter
  build (`stroke-00000001`) still opens: ids are opaque strings.

The **pan filler** rasterizes visible tiles that are not resident: a revealed tile
has never been drawn, so it is not dirty, it is simply absent. Dirty tiles are
drained first each frame, so a pan never shows stale content in a region that was
just edited. The filler is budgeted at `RASTER_BUDGET_MS` per frame — a cold cache
otherwise rasterizes every visible tile in one frame, measured at 1.2 s for 64
tiles, a 150-frame stall.

`tile-rasterizer.ts` is the bench's rasterizer: it draws the synthetic document
rather than scene objects, working in tile-local coordinates and culling by bbox
first. It exists only for `?mode=bench`.

The frame body (`frame.ts`) enforces the per-frame order: dirty tiles → revealed
tiles → composite → overlay → HUD. Drawing it in any other order lets a stale
tile or a ghost overlay reach the screen.

Degradation ladder (plan §10.5) is not implemented yet; `?renderer=debug` and
`?renderer=none` exist as diagnostic modes.

### Gallery and document selection

`main.ts` checks `?view=gallery` before it mounts the canvas shell. The drawing
route boots `bootDocument`, which resolves the route's `?doc=` id, or the most
recently accessed catalog row, or — on an empty directory — creates the legacy
`default.srfn`. The catalog and the document share one `IoClient`, so recording
the access and opening the file are ordered through the same worker; the access
time is written only after the document attaches, and a caller-supplied client is
left open on teardown.

The gallery route is `app/gallery-app.ts` over `ui/gallery-screen.ts`. The
controller owns the catalog and storage; the screen and its cards own only their
view and armed-delete state and never import `persist` (AGENTS.md §7). Dates are
formatted by `app/gallery-view.ts` with the browser's `Intl.DateTimeFormat`, so
they follow the device locale and time zone; each label is a `<time datetime>`
element carrying the machine-readable instant. Opening a card is a navigation to
`?doc=<id>`; "New image" navigates to `?doc=<ulid>&new=1` rather than writing a
file from the gallery. When a document finishes loading, `app/open-view.ts` fits
the camera to its content bounds before tiles are queued, so an image opens
showing everything it contains rather than a blank origin. Delete removes the
file first and the row second. The
card asks for a second press, then re-asks in a modal `<dialog>`; only that
dialog's **Delete image** button removes anything. While the inline confirmation
is armed, the preview is disabled and only **Delete?** and **Cancel** are shown,
so the image cannot be opened by mistake.

Leaving the drawing for the gallery calls `drawing-persistence.ts`, which waits
for boot, flushes the journal, checks the service's save status (a failed append
resolves `flush()` rather than rejecting), and then renders and stores a preview.
A failed save navigates with `saveFailed=1` so the gallery can say the last
changes may not have reached disk; a failed preview write is swallowed and leaves
the previous preview in place.

The hand-off is failure-safe by contract. It awaits the flush, which joins any
write already in flight and loops until the buffer is empty, and it always
releases the document and catalog handles afterwards — a checkpoint that started
after the flush and then failed is recorded on the save status, not rethrown, so
`releaseFiles` cannot strand the page on an inert canvas. The Images handler is
latched: a second tap while the first hand-off is running is ignored instead of
flushing the same journal and releasing the same files twice. Navigation happens
even if the hand-off itself throws, with the warning flag, because the gallery is
the only exit from the route.

Both routes release their storage handles before navigating. A page that
navigates away keeps its worker alive — and the worker keeps one exclusive OPFS
handle per open file — until the browser tears it down, which on iPad can be
after the next page has started. The drawing flushes, captures the preview, then
closes the document and the catalog (`BootedDocument.releaseFiles`), and repeats
that flush-then-release on `pagehide` in case the page enters the back/forward
cache. The gallery closes `catalog.json` before Open or New image. Without this
the next page's read was refused with `STORAGE_LOCKED` and shown as "This
document is open in another tab" even though it was the app's own previous page
holding the file.

The gallery does not need catalog access to show what exists. If `catalog.json`
is still held by another context, `DocumentCatalog.list` falls back to
discovery: the `.srfn` files are listed with the current time for both dates and
no previews, instead of failing the whole screen. `find` deliberately does not
fall back — an id is not a file name (`sarafinity-default` lives in
`default.srfn`), so guessing could open the wrong image; a locked catalog is
reported instead and the session runs unsaved.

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
| `pen/outline.ts` | variable-width closed outline polygon; pressure, taper, and the calligraphic nib (`widthFactorAt`) as the width laws |
| `presets.ts` | the pen presets (ink, pencil, marker, nib) as data: opacity, blend, pressure floor, and the nib face |
| `pen/stroke.ts` | the pipeline entry point: samples → `PenStroke`, capped at `MAX_STROKE_VERTICES` |
| `hit-test.ts` | exact probe-vs-ink distance test, plus the query rect that feeds it |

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
- **The pipeline's spacing is measured in device pixels, not world units.** Both
  the input-thinning threshold and the resample step scale by
  `worldPerPx = 1 / (zoom × dpr)` at commit. A step fixed at one world unit put
  vertices 16 screen px apart at 16× zoom, so a zoomed-in curve was committed as
  a chain of straight segments. The tool reads the conversion from the camera
  through a callback at commit (`PenToolOptions.worldPerPx`), so one tool
  instance stores each stroke at the zoom it was drawn at; a caller with no
  camera gets the 1:1 baseline.
- **Pressure is smoothed with the same parameterisation as position**
  (`catmullRomChannels`), not independently, or the taper shifts relative to the
  shape. Pressure is never fed through the position spline.
- **The stroke bbox comes from the outline**, so it covers the ink rather than
  the centreline, and it is derived from the float32-rounded geometry so the
  stored points cannot fall outside the stored bbox.
- **A preset can change geometry, and the bbox and the rasterizer must agree.**
  The nib preset makes width depend on the direction of travel
  (`widthFactorAt`: the stroke's normal projected onto the nib face, floored at a
  hairline). Because the outline is rebuilt from the stored centreline at raster
  time, `pen/stroke.ts` (bbox) and `render/stroke-path.ts` (tile fill) both pass
  the preset's `pressureFloor` **and** `nib`, or a calligraphic stroke would be
  measured at one width and painted at another, clipping at a tile seam. The
  nib's width is a pure function of the stored points, so the committed stroke
  rasterizes identically at every LOD, after a reload, and on print.
- **The nib measures a heading, not a chord.** `nibFactorAt` projects the **sum of
  the unit chords over a window of ±8 resampled vertices** (about 16 device
  pixels) onto the nib face, not the single outgoing chord. The centreline is
  resampled to roughly one vertex per device pixel, so a sub-pixel wobble in the
  input — a hand tremor, or the quantisation of a mouse event — swings one chord
  along the nib's thin axis and the next across it. A per-chord law turns that
  into a stroke whose width ripples by more than 2× from vertex to vertex: the
  committed line looks jittery even though every vertex is individually correct.
  Summing unit chords over the window recovers the direction the hand was drawing
  in, while still letting a real turn re-orient the nib over that distance. The
  window is clamped (not shrunk) at the stroke's ends so a quantised pen-lift
  chord cannot decide the width of the cap. `src/scene/pen/nib-width.test.ts`
  pins the ripple bound.
- **Hit testing is a second pass, not a bbox test.** A diagonal stroke's bbox
  holds a large empty triangle, so erasing on a bbox hit would delete ink the
  user never touched. `hitTestStroke` measures the distance from the probe to the
  nearest point of each centreline segment and compares it against
  `eraserRadius + halfWidth`, where the half-width is the pressure-tapered width
  interpolated along the segment. Touching counts as a hit, matching the rect
  rule. The candidate query (`probeQueryRect`) is a superset — the probe disc
  grown by the style table's maximum half-width — because a tighter rect would
  drop strokes the exact test accepts.

### `src/persist/` — documents that survive a reload

The file format is normative in [`docs/FORMAT.md`](FORMAT.md); this is the code
that implements it.

| File | Responsibility |
|---|---|
| `format/byte-reader.ts`, `byte-writer.ts` | bounds-checked little-endian I/O; a bad length never allocates |
| `format/crc32.ts` | the zlib CRC-32 every block carries |
| `format/header.ts`, `footer.ts` | the two fixed 64-byte blocks |
| `format/manifest.ts` | document id, bucket span, style table |
| `format/object-codec.ts`, `object-chunk.ts` | SoA geometry encode/decode, bucket grouping, the summary table |
| `format/journal.ts` | per-record framing with a torn-tail rule |
| `format/container.ts`, `open.ts` | build/parse the whole file; the summary-first open index |
| `format/errors.ts` | typed `FileParseError`/`StorageAccessError` and user-facing messages |
| `journal/journal-buffer.ts` | pending records + LSN assignment + a failed-write restore; an unencodable record is set aside, not thrown |
| `service.ts` | autosave policy: debounce, retry, checkpoint trigger, recovery count, and the `SaveFailure` state the banner reads |
| `snapshot.ts` | the scene↔container bridge (only file that knows both worlds) |
| `style-guard.ts` | "does this op need a checkpoint before it can be journaled?" |
| `document-store.ts` | create / open / append / checkpoint over an `IoClient` |
| `catalog.ts` | validate/serialize/sort the gallery sidecar; pure and bounded |
| `catalog-store.ts` | discover `.srfn` files, merge rows, and stage/verify catalog writes |
| `io/protocol.ts` | validated request/response unions shared by both sides |
| `io/opfs-store.ts` | OPFS range reads and appends, one handle per document |
| `io/handler.ts`, `io.worker.ts` | the worker: validate, dispatch, reply with the id |
| `io/client.ts`, `io/worker-factory.ts` | the main-thread RPC and the real worker |

Load-bearing rules:

- **A flush is one append.** The footer is fixed after the manifest (ADR 0009);
  journal records append to EOF. Nothing before the append point is written, so a
  crash leaves only a torn tail, which the per-record checksum detects. A torn
  tail is *not* an error — the intact prefix replays, and the open path truncates
  the file back to it before the next append.
- **Writes are serialized and a flush waits for them.** `PersistenceService`
  publishes one in-flight promise; `poll` and `flush` join it rather than
  snapshotting a buffer another write already drained. `flush()` then loops until
  the buffer is empty, so an edit recorded while the append was pending is
  included before it resolves. A failed write restores its records and stops the
  loop (a retry would spin on a full disk); the next flush or debounced poll is
  the retry, and the failure stays in the service's save status.
- **A save failure is visible, and it cannot be caused by one bad edit.** The
  service reports `SaveFailure` (`{ code, detail }`) through
  `subscribeSaveFailures`, and the drawing route's banner renders
  `formatSaveError(code)` the moment one arrives; a later write that lands
  reports `undefined` and hides it. A failed boot reports into the same state
  (`app/save-status.ts`), because "nothing is being stored at all" is the worse
  case. `JournalBuffer.take()` frames each record separately and returns the ones
  the codec refuses, so a record this build cannot encode becomes a reported
  `PERSIST_ENCODE_FAILED` — sticky, because that edit is lost — instead of a
  throw that blocks every later edit. Before this, one over-cap stroke left the
  queue permanently unencodable and silently dropped everything drawn after it
  (ADR 0025).
- **The stroke cap is the format's cap.** `scene` may not import `persist`, so
  `MAX_STROKE_VERTICES` and `MAX_STROKE_POINTS` are separate constants; the
  builder caps the resampled path and a persist test asserts the two numbers
  agree, so the builder cannot produce ink the file refuses.
- **The footer offset is derived, not scanned.** It is `64 + frameLength(meta)`,
  so a wrong header pointer is recoverable by arithmetic instead of a backward
  scan that a large journal would defeat.
- **Counts are capped before allocation.** A hostile length field costs one
  comparison; the fuzz suite asserts no input escapes the parser as anything but
  a typed error.
- **Persistence observes the store's one funnel.** `SceneStore.observeEdits`
  reports every accepted mutation (`add`/`remove`/`apply`), so a commit, an
  erase, an undo, and a redo are all journaled by construction — a caller cannot
  forget to journal, and a load (applied before the observer attaches) is never
  journaled as if it were an edit.
- **A load's dirty rect is the caller's to invalidate.** The load applies objects
  through `store.apply`, but the commit path never sees them; the app turns the
  load's accumulated dirty bbox into queued tiles (`invalidateWorld`), or the
  store is full and the screen is blank. This was a real bug the reload e2e
  caught.
- **A document's style table is its style id space.** The manifest stores style
  row `i` as id `i`, and every stroke in the file — checkpointed or journaled —
  names an id in that space. The app therefore *adopts* the loaded table
  (`StyleTable.adopt`) rather than interning its rows into the boot-time table,
  which would shift every id; strokes drawn during the async open are first
  remapped onto it (`snapshot.rebaseStyles`), and the load's ids win when a
  drawn stroke happens to share one. Getting this wrong paints loaded ink in the
  boot-time colour and width, or leaves it invisible when the loaded id has no
  boot-time row.
- **A style row travels only in the manifest.** A journal `add` carries an
  object's `styleId` but not the style itself, so a stroke drawn with a colour
  interned after the checkpoint cannot be journaled without leaving a reference
  the file cannot resolve. `persist/style-guard.ts` detects that op, and the
  autosave path withholds it until a checkpoint has rewritten the manifest from
  the live table; the checkpoint is what makes the edit durable, and the
  withheld op's LSN is still spent so the next record sorts after it. The cost
  is one compaction on the first stroke of each new colour, not one per stroke.
- **Stroke ids are ULIDs, so a load and a new stroke cannot collide.** A session
  starts empty and the document attaches asynchronously, so the first stroke can
  be minted before the load lands. A ULID's random tail makes it unique without
  the session knowing what the document holds, which is what the old counter
  could not promise; `app/object-id-factory.ts` owns the format.
- **The worker holds one store for its life.** A store owns an open OPFS access
  handle and the platform allows one per file; building a store per request left
  the previous handle open and the second request failed `STORAGE_LOCKED`. This
  was the other real bug the e2e run caught. The app also closes the document and
  catalog before navigating (and on `pagehide`), so a page that outlives its
  replacement cannot keep the next page out of those files.
- **Checkpoint is not yet atomic.** `DocumentStore.checkpoint` builds a complete
  temp file, then truncates and rewrites the target. A crash in that final gap
  loses the document; closing it needs an OPFS `move()` in the worker protocol,
  which this build does not have (the TS lib omits `move` and the name-based
  `IoClient` has no rename). It is recorded as a follow-up, not described as
  atomic.
- **Every reply echoes its request id.** The client pairs by id, so a reply
  without one cannot be routed — a defect the protocol round-trip test now pins.
- **Workers never throw across the boundary.** The handler catches everything and
  returns a typed `{ ok: false, code, detail }`; the client turns that into a
  `StorageAccessError`, the same type the OPFS layer throws, so the app has one
  error vocabulary. The client also listens for the worker's `error` and
  `messageerror` events: a worker that crashes mid-request never replies, so
  without those listeners every pending promise — boot, a flush, the gallery
  hand-off — would wait forever. A failed worker rejects what is pending and
  every later request; a synchronous `postMessage` throw fails that request.
- **The files decide which images exist; the catalog decides how they look.**
  `catalog-store.ts` lists `.srfn` files (excluding `catalog.json` and `.tmp`
  staging files) and adopts a file with no row using "now" for both dates. A row
  whose file is gone is hidden. A lost catalog therefore costs dates and
  previews, never access to artwork.
- **Catalog writes are staged and verified.** The new JSON goes to
  `catalog.json.tmp`, is parsed back, then copied over the target and truncated to
  the new length. A crash before the copy leaves the old catalog; a crash during
  the copy is rebuilt by discovery. Read-modify-write sequences are serialized
  within one `DocumentCatalog` because two touches in one frame would otherwise
  share the `.tmp` name and lose an update. Cross-tab writes are still
  last-writer-wins (the M4 locking gap).

## Dependency direction

```
app     → input, perf, render, camera, scene, tools, persist, shared
persist → scene (ops + types), shared
input   → camera, tools (types only), shared
tools   → scene, render (tile math only), camera (types only), shared
render  → camera, perf, scene (types + pen outline), shared
camera  → shared
perf    → shared
scene   → shared
shared  → (nothing)
```

No cycles. Cross-module imports go through each module's `index.ts`.

Two directions are worth naming because they are one step away from a cycle:

- **`input → tools` is a type-and-data import, never a construction.** The router's
  host is an interface whose methods the app supplies, so `input` never creates a
  tool and never reads scene state; the one concrete value it imports is the
  pure `toolForShortcut` table, which is data. Without that split, `tools` calling
  back into `input` would close a cycle.
- **`render → scene` is types plus the pure pen outline.** The rasterizer rebuilds
  a stroke's outline, which is scene's geometry function; it reads scene *data*
  but `scene` never imports `render`. The outline builder is pure, so this is a
  function dependency, not a state one.

## Testing today

- **Unit** (`vite-plus/test`, `node` env, no DOM): 844 tests across camera,
  shared geometry and PRNG, tile keys, LOD, and dirty-tile invalidation, the tile
  cache (including bitmap-close-on-evict and LRU order), the scheduler (driven by
  a fake frame host — no timers), the compositor, the scene rasterizer's call
  pattern and paint state, the overlay projection and eraser cursor, gestures,
  wheel handling, tool routing, tool selection, the pen tool, the exact hit test,
  the eraser, the commit session, undo/redo invalidation, the synthetic
  generator, the whole `scene` module, the palette/shade/recents/settings data,
  and the print-gamut check.
- **Property** (`fast-check`): store/index consistency under arbitrary
  add/remove sequences and arbitrary query rects; outline containment; the
  rasterizer never producing a non-finite coordinate. These guard invariants
  example tests can only sample.
- **Perf**: `spatial-index.perf.test.ts` bulk-loads 100k objects and asserts the
  viewport query median. Measured 48.9 ms load, 0.011 ms query p50 (plan §6.3
  budget is 0.3 ms).
- **Type-level**: `types.types.test.ts`. Note that `expectTypeOf` is a runtime
  no-op under `vp test`; the guard that actually bites is a `@ts-expect-error`
  checked by `vp check`.
- **e2e** (Playwright, Chromium): boot and canvas sizing, HUD toggle, drag and
  ctrl+wheel without console errors, the idle-loop assertions, and — for
  drawing — that a drag leaves ink, that ctrl+z removes it, that a second
  pointer voiding the stroke leaves none, and that the eraser removes ink, is
  undoable, and shows its cursor only while selected. The palette is asserted end
  to end: eighteen named swatches, one-tap selection, and a Sun stroke that
  rasterizes to Sun's hex. The ink assertion compares against the paper colour
  rather than a brightness threshold, so it stays correct on the white document.
  The settings path is asserted end to end too (`settings.spec.ts`): the chip
  opens a sheet derived from the active hue, a shade tap paints the exact
  composited colour (20% Ocean over white is checked against the computed
  `(213, 226, 239)`), the recents row appears only after a shade and restores it,
  Escape and an outside tap dismiss, size changes the painted stroke, the size
  circle matches both a 30 px and a 1 px setting, there is no opacity slider and
  a preset's 0.4 opacity shows in the circle, a triple-tap reveals the HUD,
  "Erase all", and the error panel together (a thrown error is asserted to appear
  in the panel and Clear empties it), and per-tool settings survive a reload with
  the active tool restored.
- **Fuzz** (fast-check + exhaustive): the container parser is fed every
  truncation offset, single-bit flips, and absurd length fields, and must never
  escape as anything but a `FileParseError`. The codec also has a round-trip
  property test and a protocol round-trip test that pins the request/response
  envelopes both sides share.
- **Persistence e2e** (Playwright, real Chromium + OPFS + worker): a committed
  stroke survives a reload, an undo survives a reload, and a fresh origin starts
  clean with no console errors. This is the layer that caught the two wiring
  defects (the missing reply id and the per-request handle) the unit tests could
  not see. The gallery spec draws, double-taps Images in one turn, and asserts a
  single hand-off lands on the gallery with the preview stored — the regression
  guard for an inert Images button and a lost journal.
- **Golden raster (M2-13):** `render/palette-golden.test.ts` drives the
  production paint path (`buildTileDrawPlan` → `paintPlan`) through a recording
  surface and pins the exact `fillStyle`, `globalAlpha`, and composite operation
  a palette stroke reaches canvas state with — the Ocean stroke M2-13 names, plus
  opacity and the marker/pencil presets. It is a *state* golden, not a PNG: no
  canvas exists in the `node` suite. A committed pixel raster needs Chromium and
  the golden-image harness, which still does not exist; the pixel promise is
  currently covered by the Playwright colour assertions instead.
- **Print gamut (M2-13):** `tool-settings/print-gamut.test.ts` asserts every
  palette colour and every derived shade inside a CIELAB chroma bound (ADR 0010),
  and that neon sRGB colours fail it. This is the
  "print-safe subset" check the plan asks for without a colour-management
  dependency.
- **No canvas raster harness exists yet.** The rasterizer is asserted through its
  call pattern (state per run, one fill per stroke), its draw plan, and the
  state golden above; committed pixel goldens start with M2-10's pen presets.

## Glossary

| Term | Meaning |
|---|---|
| **World units** | Document space; 1 unit ≈ 1 pt at 100% zoom. |
| **`widthPx`** | A tool's width setting, in CSS pixels — the on-screen thickness the user wants. Converted to world units at commit zoom (ADR 0008). |
| **`worldPerPx`** | World units covered by one device pixel at commit, `1 / (zoom × dpr)`. Sets the pen pipeline's thinning and resample spacing, so a stroke stores about one vertex per rendered pixel at any zoom. |
| **LOD** | Level of detail; a power-of-two tile resolution level. |
| **Tile** | 512×512 device-pixel cached render of a world-aligned region. |
| **Dirty bbox** | World rect invalidated by an edit; source of tile invalidation. |
| **Bucket** | Fixed world cell grouping objects for storage and lazy loading. |
| **SoA** | Struct of arrays; geometry as parallel `Float32Array`s. |
| **LSN** | Log sequence number; monotonic id for journal records. |
| **Checkpoint** | Compacted rewrite of the document that truncates the journal. |
| **Catalog** | The `catalog.json` sidecar: image dates and previews. Not part of `.srfn`, and rebuildable from the files. |
| **Preview** | The 320×240 (at 2×) whole-drawing bitmap shown on a gallery card. |
| **ULID** | 26-character time-sortable id used for document and stroke identity. |
| **R1 / R2** | Reference iPads: M1/M2 Pro at 120 Hz; M1 Air at 60 Hz. |
| **Golden test** | Pixel/PDF comparison against a reviewed reference artifact. |
| **dpr** | Device pixel ratio. |
| **Outline** | The closed polygon traced from a stroke's centreline and width; what `fill()` paints. |
| **Inverse op** | The op that undoes another; `SceneStore.apply` returns it. |
| **Overscan** | Whole tile rings rendered beyond the viewport so panning reveals no blanks. |
| **Probe** | The eraser's world-space disc: a centre and a radius. |
| **Hit test** | The exact pass after a bbox query: distance from a probe to a stroke's centreline vs. its tapered half-width. |
