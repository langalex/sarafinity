# 0022 — The in-progress stroke previews the committed outline

- Status: accepted
- Date: 2026-12-06
- Milestone: M2

## Context

The overlay canvas draws the stroke being drawn, so the user sees ink before the
pen lifts. `overlay-stroke.ts` drew it as a polyline: one `stroke()` with a single
`lineWidth`, a round cap, and a round join. The comment justified it as a
deliberate simplification — "the outline's smoothing and pressure taper are the
committed stroke's appearance, and previewing something slightly different … is
more jarring than previewing something simpler."

That trade-off was defensible when every preset had a round nib and a constant
width. It stopped being defensible when width became a function of the stroke:

- **The nib (ADR 0019) changes width by direction.** A stroke drawn up/right is
  ~10% of base width; the same length drawn up/left is full width. The polyline
  preview has no direction term, so both previewed as identical full-width bars
  and the distinction appeared only after release. Reported by the user as "the
  different widths should also be visible while drawing".
- **Pressure tapers width per point.** A stylus stroke previewed at its base
  width and visibly thinned at pen-up — the exact "previewing something different
  is jarring" outcome the old comment wanted to avoid, caused by simplifying.

The preview was therefore *less* faithful precisely where fidelity matters most:
the shape the user is actively judging.

## Decision

**The preview is built by the same assembly the tile rasterizer uses.** A new
module, `render/outline-stroke.ts`, wraps the tool's live samples as a stroke view
and calls the shared `outlineOptionsFor` (`render/stroke-path.ts`, now exported)
with `buildOutline`, then fills the result with the nonzero rule — the same
polygon, the same winding rule, the same pressure floor, and the same nib face the
committed stroke gets.

Sharing `outlineOptionsFor` rather than re-deriving the options is the load-bearing
part. It owns the **coordinate frame**: stored positions are offsets from the
stroke's origin (ADR 0012), and the direction noise floor is magnitude-relative,
so an outline built from absolute world coordinates flattens a deep-zoom stroke.
A preview that rebuilt the options itself would drift from the rasterizer the
first time either side changed.

The preview is still **not resampled or smoothed**: those steps exist to give the
committed geometry uniform vertex spacing, and doing them per frame would lag the
pointer by the smoothing window. The centreline is drawn as sampled; the width
laws, which are what the user is watching, are exact.

The tool also exposes `previewPressures()`, maintained in parallel with
`previewPoints()` as it collects samples, so the overlay never walks the sample
list per frame (AGENTS.md §10 forbids per-point allocation in a frame).

## Consequences

- A nib stroke previews thin up/right and thick up/left *while being drawn*, and a
  pressure stroke previews at its real pressure width. Both are covered by unit
  tests on the overlay output and by an e2e test that reads the **overlay canvas
  before pen-up**; that e2e test was verified to fail (≈40 px both ways) against
  the old constant-width preview.
- Cost: one flat polygon plus two `Float32Array`s per frame while a stroke is in
  progress, bounded by the stroke's own length. The overlay still touches no scene
  tiles, no spatial index, and no persistence.
- `OverlayStrokeOptions` and `PreviewOutlineOptions` take the preview's inputs as
  one object: the calls need four values and AGENTS.md §6 caps parameters at four.
- The preview does not preview the commit's bbox-derived culling, so a stroke that
  leaves the viewport shows as far as the samples go, which is the same as before.

## Alternatives considered

- **Keep the polyline but set `lineWidth` from the current direction each frame.**
  Rejected: one width for the whole stroke cannot show a stroke that turns, which
  is exactly when the nib's effect is most legible.
- **Smooth and resample the preview path too.** Rejected: the committed smoothing
  window would delay the ink behind the pointer, which reads as latency, not
  fidelity.
- **Render the preview into a tile and composite it.** Rejected: it puts per-frame
  work into the tile pipeline that plan §4.2 invariant 3 exists to keep out.
- **Leave the preview simple and only fix the committed stroke.** Rejected: it was
  the reported defect; the committed width was already correct.

## Revisit trigger

- If the per-frame outline allocation shows up in the overlay's budget on R1 while
  a very long stroke is drawn, cache the built polygon and extend it incrementally
  as samples arrive.
- If the preview ever needs to differ from the commit for a deliberate reason
  (e.g. a wet-ink effect), that is a new ADR, not a quiet divergence in this path.
