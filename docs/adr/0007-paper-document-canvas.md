# 0007 — Paint the document on a paper-white canvas

- Status: accepted
- Date: 2026-11-30
- Milestone: M2

## Context

Plan §7.6 fixes the default ink at Black `#1A1A1A` and says "a kid can draw
without touching anything but the canvas". Appendix C calls White `#FFFFFF` the
"opaque 'paper' colour for covering", which only means anything if the page
underneath is paper.

The drawing app nevertheless cleared every tile, the composite surface, and the
diagnostic renderers to `#14141a` — a carry-over from the M1 bench's dark
backdrop. Black ink on that canvas is about 1.02:1, perceptually invisible, so a
fresh launch looked like a static dark image: a stroke committed but nothing
appeared, and there was no colour tray yet to choose a brighter ink.

The tests recorded the problem rather than catching it. The e2e ink count
compared pixels against `#14141a` and a comment noted that the default ink was
"only six levels above the background".

## Decision

The document surface is paper white. One exported constant,
`render/scene-rasterizer.ts`'s `CANVAS_BACKGROUND` (`#FFFFFF`), is read by the
per-tile fill, the composite clear, the `NullRenderer`/`DebugTileRenderer`
backgrounds, `TileRenderer.renderEmpty`, the bench rasterizer, and the shell's
boot colour — so a tile that has not rasterized yet can never show as a different
colour from its neighbours.

The app chrome stays dark. The colour tray keeps
`TRAY_BACKGROUND_HEX = #14141a` (ADR 0005), the tray is a floating panel over the
page, and the eraser cursor's idle and active rings were darkened so they read on
paper.

## Consequences

**Easier:** the decided default black ink is visible immediately, so "draw
without touching anything" is true. The e2e ink assertions now compare against a
surface on which ink actually contrasts, and the palette's White swatch keeps its
"paper" meaning.

**Harder:** chrome and page now differ in colour, so anything that assumed
"tray == canvas colour" must read each value deliberately. ADR 0005's tray
measurements are unchanged because the tray did not move.

**Forbidden:** reintroducing a dark document background without superseding this
ADR; introducing a second background constant that can drift from
`CANVAS_BACKGROUND`.

## Alternatives considered

| Alternative | Why it lost |
|---|---|
| Keep the dark canvas and default the pen to White | Contradicts plan §7.6 ("Default color on first launch is black") and Appendix C, where Black is documented as the default ink. |
| Default the pen to a bright palette colour on dark | Same plan conflict, and it silently changes the first-launch colour a child sees. |
| Leave the background and rely on the new tray | The first gesture still produces invisible ink; the child must discover the tray before anything works. |

## Revisit trigger

- A device-lab or user report that the white page is too bright for the intended
  use, which would reopen the canvas colour together with a dark-mode plan.
- A golden-image test showing the shell's boot colour or a missing-tile gap
  differing from the tile fill.
