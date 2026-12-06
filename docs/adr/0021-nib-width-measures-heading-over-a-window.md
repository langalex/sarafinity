# 0021 — The nib measures a heading over a window, not a single chord

- Status: accepted
- Date: 2026-12-06
- Milestone: M2

## Context

ADR 0019 introduced the calligraphic nib preset: `widthFactorAt(dirX, dirY, nib)`
projects a direction onto the nib face and returns the projection as the width
fraction. The outline builder (`nibFactorAt` in `pen/outline.ts`) called it with
the **outgoing chord** from each vertex.

That is correct in theory and visibly wrong in the product. The centreline is
resampled to roughly one vertex per device pixel, so each chord is short enough
that sub-pixel noise dominates its heading: a one-pixel wobble on a stroke drawn
along the nib's thin axis turns a chord by about 1.4°, and the nib's response to
heading is steep near the thin axis. Measured on a nominally straight up/right
stroke at width 40, the per-chord law ripples between 4.0 and 9.1 world units from
vertex to vertex — a 2.3× width swing over a line the user drew as a hairline.

The user-visible symptom, reported against a running build, was exactly that: the
width changed with direction, but the committed stroke looked "janky". The earlier
e2e test compared *total inked area* between two directions, which cannot tell a
uniformly wide line from a ragged one, so it passed throughout.

## Decision

**Feed `widthFactorAt` the sum of the unit chords over a window, not one chord.**
`nibFactorAt` sums the unit chords over ±`NIB_SMOOTH_STEPS` (8) resampled vertices
on each side of the vertex — about 16 device pixels — and projects that sum.
Summing unit vectors rather than raw chords means a genuine turn still re-orients
the nib across the window instead of merely shortening the summed vector.

The window is **clamped, not shrunk**, at the stroke's ends. A shrunk window would
reduce the final vertex to a single chord, and the last chord is usually the
quantised pen-lift; letting it decide the width would title the cap differently
from the body it caps. A degenerate window (every chord below the float32 noise
floor) stays at full width rather than deriving a ratio from rounding noise.

`widthFactorAt` itself is unchanged. The change is in how the outline builder
samples the curve, so the bbox and the tile rasterizer pick it up together and the
commit-time bbox remains a superset of the painted ink.

## Consequences

- The ripple is gone: the same wobbly up/right stroke now holds the thin floor
  (4.0 world units) at every vertex, and a quarter-turn still sweeps the width
  smoothly across ~35 vertices, so turns look calligraphic rather than snapped.
- `src/scene/pen/nib-width.test.ts` pins the behaviour: it measures the true
  per-vertex width from the two rims and requires both a bounded ripple and a thin
  line to stay at the floor. Both tests fail on the per-chord law, so this is a
  real regression test rather than a restatement of the code.
- The e2e check in `tests/e2e/presets.spec.ts` now measures width **perpendicular**
  to the stroke at two points along it, instead of counting inked area, so a
  ragged line cannot pass it again.
- Cost: each vertex sums 16 chords instead of 1, once per stroke build and once
  per tile rebuild. The build is not in the input path — it runs on pointer-up and
  behind the tile rasterizer's time budget — and the loop is a flat array read
  with no allocation, so the AGENTS.md §10 allocation rule holds.
- A very short flick of under ~16 device pixels averages over its whole length, so
  it takes the width of its overall heading rather than a law that changes within
  the flick. That is the intended behaviour for a dab-like stroke.

## Alternatives considered

- **Keep the per-chord law and increase the resampling step so chords are longer.**
  Rejected: it couples visual smoothness to sampling density, which also governs
  the spline's fidelity and the outline's vertex count, and it still leaves a fast
  flick (few, long samples) with noisy headings.
- **Low-pass the position curve harder before measuring.** Rejected: it moves the
  centreline itself, so the painted stroke no longer passes through the points the
  user drew and hit testing drifts from the ink.
- **Measure curvature and widen at corners only.** Rejected: it is a different
  effect (ink pooling) than the spec's direction-dependent width, and would need
  its own tuning and tests.
- **Average the per-chord *factor* rather than the direction.** Rejected: the
  factor is floored and direction-sensitive, so averaging the factors smooths
  across the floor itself — a near-thin region drifts towards the thick side and
  the thin/thick contrast the preset exists for washes out. Averaging direction
  keeps the extrema.

## Revisit trigger

- If `NIB_SMOOTH_STEPS` of 8 makes a tight real-world corner (a sharp 90° turn
  inside ~16 px) feel rounded-off rather than angular, lower the window and add a
  test with that turn shape.
- If a future preset needs sub-vertex width variation by design (a bristle-like
  brush), that belongs in a brush model, not in this law.
