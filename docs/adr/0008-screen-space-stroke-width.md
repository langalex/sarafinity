# 0008 — Stroke width is a screen-space size, converted at commit time

- Status: accepted
- Date: 2026-11-30
- Milestone: M2

## Context

The tool's width setting was stored in **world units** (`widthWorld`) and used
directly as the stroke's base width. Because the camera is a plain
translate-and-scale, a 3-unit stroke drawn at 100% zoom rendered 3 CSS px thick
and the *same* stroke rendered 12 CSS px thick at 4× zoom. A user who zoomed in
and drew found the pen laid down a line four times thicker than the one they had
just been drawing, and thinner when zoomed out — the size control stopped meaning
"sizes" and started meaning "sizes, scaled by wherever the camera happens to be".

"Width" has to answer one question: what does the user see under the pen? The
natural answer — a size control sets the on-screen thickness — is what every
drawing app's size slider means. But the document is stored in world space and
tiles are world-aligned, so the stored geometry cannot depend on the live camera
zoom without breaking the tile cache (the same world region would need different
ink at different zooms) and plan M3's requirement that a stroke look identical
after pan, zoom, and reload.

Two readings of "the stroke should get smaller when zoomed in" were on the table:

1. **Screen size at draw time.** The size setting means on-screen thickness. A
   stroke drawn at 4× zoom stores ¼ of the width in world units, so it looks the
   same thickness as one drawn at 1×; once committed it scales with zoom like ink
   on paper.
2. **Same screen size always.** Every stroke keeps its on-screen thickness at any
   zoom, including ink drawn before a zoom. This requires re-rasterizing tiles on
   every zoom change (the tessellation depends on zoom), which abandons the
   world-aligned tile cache and conflicts with plan M3's reload/zoom identity
   requirement.

## Decision

The width setting is **screen-space**: `ToolSettings.widthPx`, in CSS pixels.
The app converts it to world units at commit time, `widthWorld = widthPx / zoom`,
at the one seam that has both the settings and the camera
(`src/app/drawing.ts`'s style resolver). The `scene` module continues to know
only world widths; it never imports the camera.

Reading (1) is adopted. A stroke's committed appearance is fixed when it is
drawn and then moves and scales with the document. Reading (2) is rejected for
the cache and determinism reasons above.

Implementation notes that make this safe:

- The style (and therefore the width) is resolved **once per gesture**, at
  `begin`. The committed stroke's width is whatever the zoom was at pointer-down.
- `ToolSession.activeStyle()` does **not** re-resolve while a stroke is in
  flight. The tile draw path calls it every frame for the overlay, and
  re-resolving would produce a different style id on a zoom — and `setStyleId`
  cancels the stroke in flight. Without this rule a pinch mid-stroke would
  silently erase the line under the pen. The overlay keeps drawing the
  gesture's own style, so it previews exactly what will be committed.
- The persisted settings schema moves to v2 (`widthPx`). A v1 blob's
  `widthWorld` is read as the new width unchanged — a world unit was one CSS
  pixel at 100% zoom — so no user's setting is lost. The storage key keeps its
  `.v1` suffix: it is a namespace, and renaming it would strand existing settings
  instead of migrating them.

## Consequences

**Easier:** the size control means what a user expects at every zoom; a stroke
drawn while exploring a detail looks the same as one drawn from the overview.
The world-space model, the tile cache, and determinism are untouched — the
division happens once, at the gesture boundary.

**Harder:** the width a stroke actually gets now depends on a camera state at
draw time, so "the stroke I configured" is no longer a number the document holds
by itself; it is `widthPx / zoom-at-commit`. Reproducing a document's ink from
`localStorage` settings alone no longer predicts stroke thickness — it was never
supposed to, since the document stores resolved styles.

**Forbidden:** reading the live zoom at raster or composite time to adjust a
committed stroke's width. That is reading (2) by the back door and would make
tiles zoom-dependent.

## Alternatives considered

| Alternative | Why it lost |
|---|---|
| Keep `widthWorld` and explain the zoom scaling | It is the reported bug: the pen gets thicker as you zoom in, which is not what a size control promises. |
| Store `widthPx` on the stroke and multiply by zoom at raster time | Equivalent to reading (2): rasterization would depend on the current zoom, forcing tile invalidation on every zoom and breaking world-aligned caching. |
| Convert in `tool-settings` by importing the camera | Breaks the dependency rule (`tool-settings` is app settings, not camera-aware) and would make the settings module untestable without a camera. |
| New storage key + no migration | Strands every existing user's settings on the first launch after the change. Reading the old field costs four lines. |

## Revisit trigger

If users report that a stroke drawn zoomed-in looks *too thin* at 100% (i.e. they
expected the world-space behaviour after all), or a future "lock size to
document" per-tool option is requested. Either reopens this ADR rather than
silently changing the conversion.
