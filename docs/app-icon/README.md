# Home Screen icon candidates

Five options for the icon M5-11 ships. Each one is a 1024×1024 SVG master; the
PNG beside it is a raster of the same artwork for preview.

![The five candidates, masked and unmasked, at 220, 110, and 56 points](preview.png)

## What the icon has to survive

- **A 60 pt Home Screen tile, and 40 pt in Settings and Spotlight.** Detail that
  is not a filled mass disappears at those sizes, so every candidate is one or
  two flat shapes with no hairline strokes.
- **The iOS mask.** iOS rounds the square itself with a corner radius of about
  22% of the side, so nothing that matters sits in a corner. Marks that run off
  the frame leave through an edge, never through a corner, and the artwork is
  opaque — an alpha channel would be flattened onto black.
- **One idea at a glance.** The app is a drawing surface with no edges. The
  candidates split along which half of that they lead with: the mark, the
  endlessness, or the pen.

Colours are the app's own: paper `#FFFFFF`, ink `#1A1A1A`, ink blue `#25406B`
(`src/tool-settings/palette.ts`).

## The five

### A — Endless stroke

![A](a-endless-stroke.png)

One tapered ink stroke crossing the tile corner to corner, entering at one edge
and leaving at the other. It reads as a pen mark at any size, and the fact that
it does not stop inside the frame is the whole message: the drawing outlasts the
window you see it through. The most literal candidate, and the calmest one on a
Home Screen full of colourful tiles.

### B — Lemniscate

![B](b-lemniscate.png)

The mark is the name. *Infina* is infinite with the tell of the child's name kept
on the end (ADR 0027), and a drawn ∞ says both "endless" and "someone drew this"
in one gesture. Strongest silhouette of the five and the easiest to recognise
later at 40 pt, because it is a shape people already know how to read.

### C — Nib

![C](c-nib.png)

A calligraphic nib with its slit and vent hole, laying down a stroke that leaves
the tile at the right edge. This is the only candidate that shows the tool rather
than the result, and it matches the nib on the pen-preset button
(`src/ui/tool-preset-icon.ts`), so the icon and the app's own controls agree. It is
also the busiest of the five: at 40 pt the nib reads as a small mass and the
detail is gone.

### D — Dotted canvas

![D](d-dotted-canvas.png)

Ink blue field, a dot grid that runs off all four edges, and one paper-white
stroke across it. The grid is the infinite surface — a pattern that visibly
continues past the frame — and the stroke is the drawing on it. The only
candidate in colour, which is what makes it pop among a Home Screen of light
tiles, and the only one whose "infinite" is spatial rather than symbolic.

### E — Sheets

![E](e-sheets.png)

Three drawings stacked, each one behind and above the last, the front one
blank. It says what the gallery says: there are always more drawings, and each
one starts on an empty sheet (ADR 0018). It is the least about the canvas and
the most about the app as a collection — the safe choice, and the one that looks
least like every other drawing app.

## Choosing

| | Reads at 40 pt | Says "drawing" | Says "infinite" | Survives a light Home Screen |
|---|---|---|---|---|
| A endless stroke | yes | yes | partly, via the bleed | yes |
| B lemniscate | yes | partly | yes | yes |
| C nib | partly | yes | via the stroke leaving | yes |
| D dotted canvas | yes | via the stroke | yes | no — it is the dark tile |
| E sheets | yes | no | no — it says "many" | yes |

B is the recommendation if the name should be the icon, A if the act of drawing
should be. D is the pick if the tile has to stand out in a grid.

## Shipping the winner (M5-11)

The chosen SVG becomes four PNGs — 1024, 512, 192, and 180 — because iOS wants
`apple-touch-icon` and the manifest wants a power-of-two set. Then
`index.html` gains `<link rel="apple-touch-icon" href="./icons/apple-touch-icon.png">`
with the same relative `href` the manifest link uses, `manifest.webmanifest`
gains its `icons` array with `purpose: "any"` (a `maskable` variant needs the
artwork padded into the safe circle, which A and D deliberately ignore), and an
ADR records why the mark is the mark.

The two that do not ship stay in this folder: they are the reason the one that
does is defensible.
