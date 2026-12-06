# 0019 — A calligraphic nib preset, and icon buttons for the presets

- Status: accepted; the width law's sampling is refined by ADR 0021, and the live preview draws this outline via ADR 0023
- Date: 2026-12-06
- Milestone: M2

## Context

Plan §7.1 ships three pen presets (**ink**, **pencil**, **marker**) and describes
them as *appearance, not geometry*: they differ only in paint and in how lightly a
light touch may taper (`scene/presets.ts`). A user asked for a fourth pen whose
**stroke shape depends on the direction it is drawn**: thin when drawn up/right,
medium straight up, thickest up/left — a calligraphic, broad-nib pen.

That is not paint: the width law has a term the three round-nib presets do not,
`f(angle of travel)`. Three questions had to be answered, and each had a tempting
wrong answer:

1. **Is this a new `ToolKind` or a preset?** A new tool kind would duplicate the
   pen pipeline, the eraser, the settings, and the overlay for a pen that is
   otherwise identical. The product vocabulary is "pens" (`plan §7.1 "Variants"`),
   so it is a preset.
2. **Where does the width law live?** The preset table must stay data; the
   geometry belongs with the other width laws (`widthAt`, the taper) in
   `pen/outline.ts`.
3. **How do the preset buttons change from words to icons** without losing the
   accessible name, the selected state, or the 48 pt target (§15)?

The user also asked for the preset **buttons to show icons rather than names**.

## Decision

**The nib is a fourth preset, and its width is geometry the outline builder
applies.** `PenPreset` gains an optional `nib: NibSpec` — a unit direction along
the nib's thin axis. `widthFactorAt(dirX, dirY, nib)` in `pen/outline.ts` is the
new width law: the stroke's **normal** projected onto that axis, which is `0`
along the thin axis and `1` across it (the projection *is* the fraction of base
width, because the axis is unit length). The nib face is `(√½, −√½)` — the screen's
up/right diagonal — so the plan's three directions come out strictly ordered with
no clamps reached: up/right ≈ 0 (hairline floor), up ≈ 0.71, up/left ≈ 1.0.

**Both the bbox and the rasterizer pass the nib.** The stroke outline is rebuilt
from stored points at raster time, so `pen/stroke.ts` (which measures the bbox)
and `render/stroke-path.ts` (which fills the tile) must pass the preset's `nib`
and `pressureFloor` identically. Because the width is a pure function of the stored
centreline, a nib stroke rasterizes the same at every LOD, after reload, and in
print — no per-LOD change is needed.

**Format version 3.** A nib style needs no new field, but its preset id needs the
byte tag `3`. An older reader would reject that as `FILE_BAD_FIELD` mid-manifest,
so the version moves with it: v3 files refuse to open on a v2 build with
`UNSUPPORTED_VERSION`, and this build reads v1–v3 (v2 and v3 share the record
layout).

**Preset buttons show a glyph, not a word.** `ui/tool-preset-icon.ts` holds one
vendored glyph per preset (Lucide for ink/pencil/marker, Phosphor for the nib —
ADR 0020; sources and licences in `ui/icons/`), built as real SVG-namespace
elements with `createElementNS` (a markup table shadows it for the no-DOM unit
tests). The button keeps the preset's **name** as its `aria-label` and `title`;
the SVG is `aria-hidden` with no `<title>`; selection stays `aria-pressed`; the
button stays a 48 pt target. The element is created in the SVG namespace rather
than parsed from markup with `DOMParser`: an XML-parsed `svg` imported back into
the HTML document keeps no namespace, lays out at 0×0, and silently renders
nothing — which is exactly how the icons first shipped invisible while the DOM
assertions passed. The e2e check now asserts the glyph paints (namespace,
non-zero box, a real stroke or fill), not just that an `<svg>` exists.

## Consequences

- Easier: adding a shaped pen is now a data change plus one width law, not a new
  tool kind. The icon set is one table; a new preset is a compile error in the
  exhaustive glyph record until its icon exists (the completeness test enforces
  this).
- Harder: `buildOutline` carries one more optional argument, and every future
  caller that *measures* a stroke must also pass it or risk a bbox/raster
  disagreement (documented in `docs/ARCHITECTURE.md`). The nib can now only
  *narrow* a stroke — its base width is the maximum — so a "double-width"
  calligraphic pen is not expressible.
- Forbidden: a nib, or any geometry-changing preset, must not be added without
  both the bbox path and the tile fill passing its preset data; and an icon-only
  button may not drop its accessible name.
- Hit testing reads half-width from pressure only, so it under-estimates a nib
  stroke's extent — which is safe (a narrow miss erases slightly less, never
  more); the candidate query bound (`maxWidthWorld`) is still a superset.

## Alternatives considered

- **A new `ToolKind`.** Rejected: duplicates the whole pen path for a pen that
  differs only in width law, and would fragment colour/size settings (§7.6 keeps
  colour per *tool*; a fourth tool would get a fourth colour the tray must
  juggle for no product reason).
- **Clamp `min(1, 2·projection)`.** Rejected: at the natural 45° face a vertical
  stroke and an up/left stroke both saturate at 1, erasing the "medium" line the
  tool is specified by. Dropping the `2·` and the clamp makes the projection
  itself the fraction, which orders all three.
- **Store the nib as an angle and use `sin`/`cos` per vertex.** Rejected: a
  trigonometric call per vertex runs inside the tile raster budget and in the
  overview overlay; a stored direction is two multiplies.
- **Tile the nib by compositing a rotated brush stamp.** Rejected: it cannot
  reproduce a varying-width outline without seams across a tile boundary, and the
  plan's outline-fill path already gives a seam-free result (§7.1).
- **Unicode glyphs for the preset icons (✒ ✎ ▬).** Rejected: the four marks must
  look like their stroke (raking underscores for the nib, a soft second pass for
  the pencil), and a font glyph renders differently on iOS, Android, and desktop.
- **Icon plus label on the buttons.** Rejected as the default: the bar already has
  the size row; a label per preset widens it on an iPad. The name is preserved for
  assistive tech and hover instead.

## Revisit trigger

- If users cannot tell the four glyphs apart in the kid test, add the label back
  beside the icon (the accessible name already exists, so this is CSS/DOM only).
- If the nib's thin/thick contrast (≈ 0.1 : 1.0 with the hairline floor) reads as
  too subtle or too extreme on device, the face angle or the floor are the knobs,
  not the law.
- If a future preset needs to *widen* past the base width, the nib's
  normalize-to-1 rule is what to reopen.
