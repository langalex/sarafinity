# 0012 — Deep zoom: origin-relative geometry and the 16384× ceiling

- Status: accepted
- Date: 2026-12-06
- Milestone: M2 (raised ceiling and precision model; affects M3/M4 storage)

## Context

Plan A5 fixed the zoom range at 0.02×–256× and the world bound at ±1e6. Users
asked for more zoom. Two independent walls sat behind the 256× constant, and
only one of them was the constant itself.

1. **The LOD pyramid topped out at lod 9.** `idealLod = clamp(floor(log2(zoom ×
   dpr)), MIN_LOD, 9)`. Raising the zoom cap without raising `MAX_LOD` only
   upscales tiles; the image stays blurry however far the camera zooms.

2. **Geometry precision is absolute, not relative.** Stroke positions were
   stored as `Float32Array` world coordinates. The float32 quantum is
   `|x| · 2⁻²³`, so it grows with distance from the origin:

   | zoom (dpr 2) | ideal lod | float32 quantum at x = 1e6 | half-pixel radius |
   |---|---|---|---|
   | 256× | 9 | 32 device px | ±8,192 world units |
   | 1,024× | 11 | 128 device px | ±2,048 |
   | 16,384× | 15 | 2,048 device px | ±128 |

   Tile-local rasterization subtracts the tile origin, but the bits are already
   lost on commit. Measured with the real `buildPenStroke`, a ten-device-pixel
   stroke at (1e6, 1e6) and 16,384× commits with **one distinct x** — it
   collapses to a dot. The overlay hides the defect during the gesture because
   it projects f64 input samples; the stroke only breaks on pen-up and on reload.

3. **The tile key could not address the pyramid.** Keys were packed
   `(lod, i, j)` into one safe integer: two 20-bit indices plus a 4-bit lod.
   That is exact only because `MAX_LOD` was 9. At lod 15 a tile spans 1/64 world
   unit, so world 1e6 is tile 64,000,000 on an axis; two such indices plus a lod
   need 61 bits, and 53 is the exact-integer limit. A packed key would alias
   distinct tiles onto one bitmap and paint the wrong content.

## Decision

Adopt **origin-relative geometry**, raise the zoom ceiling to **16384×**, and
**migrate the file format to v2**.

- **Storage.** A stroke's `xs`/`ys` are float32 offsets from an f64
  `geometry.origin`, the exact midpoint of the stroke's centreline bounds. The
  offsets are the size of the stroke itself rather than of the document, so the
  stored precision is independent of where the ink sits.
- **Compute.** Thinning, resampling, and smoothing run in absolute world
  coordinates in float64. The outline is then built from the **rebased** offsets,
  not from absolute coordinates: the outlineer's direction noise floor is
  magnitude-relative, and at world 1e6 it classifies every chord of a deep-zoom
  stroke as rounding noise, flattening the ink by a measured ~4 device pixels.
  The resulting polygon is translated by `origin − tileOrigin` in float64, and
  the stored bbox is fitted to that same world-space polygon.
- **Addressing.** `TileKey` stays `{i, j, lod}` with unbounded exact indices.
  The cache and the dirty queue key by the three fields in a `TileIndex`
  (nested maps), not by a packed number. Pins take a `TileKey`.
- **Ceiling.** `MAX_ZOOM = 16384` (2¹⁴). `MAX_LOD = 15` covers `zoom × dpr` up
  to 2¹⁵ (16384 at dpr 2), and 16384× at dpr 3 lands on the ceil. The floor and
  `MIN_LOD` are unchanged.
- **Tap threshold.** The pen tool's "tap, not a stroke" test is screen-space
  (0.5 device px) like the rest of the pipeline; a world-fixed 0.5-unit
  threshold would reject a deliberate line at 16384×.
- **Format v2.** The object record gains two f64 origin fields before
  `pointCount`, and its bbox widens from four f32 values to four f64 values (an
  f32 bbox at world 1e6 rounds inward by up to 0.03 units — a thousand device
  pixels at the ceiling — and would cull ink). v1 files remain readable: a v1
  record decodes with origin `(0, 0)`, which reproduces its absolute coordinates
  exactly. The next checkpoint rewrites the file as v2, and the open path
  checkpoints a v1 file immediately so no v2 journal record is ever appended
  under a v1 header. The header and footer both carry the version and must
  agree; a version above this build is `UNSUPPORTED_VERSION`, a version below
  the readable floor is `FILE_BAD_VERSION`.

### Why 16384 and not 10000

16384 is 2¹⁴. The wheel's zoom step is one octave, so a power-of-two ceiling is
exactly reachable from any starting octave, and `MAX_LOD = 15` covers it at
dpr 2 with room for dpr 3. A round decimal ceiling buys nothing and leaves the
top of the range a fraction of an LOD off.

### Why not truly infinite

With origin-relative offsets, the residual limit is the f64 camera centre: at
world ±1e6 its quantum is about `1e-10`, which stays below a device pixel until
the zoom passes roughly 2×10⁹×. Beyond that nothing a human can draw is
distinguishable, and a floating-origin chunked coordinate system would touch
every module for no visible product benefit. 16384× is the ceiling this build
promises; the precision model will carry it to the order of 10⁹× before the
question needs reopening.

## Consequences

- **Easier.** A stroke at any world position and any zoom keeps sub-pixel
  precision. The cache can address the pyramid exactly. The zoom range is one
  constant and one LOD constant that move together.
- **Harder.** Every geometry consumer must add the origin before using a
  coordinate in world space; the compiler cannot catch a missed addition.
  Anything that reasons about *direction* must also run on local
  coordinates, because several thresholds (the outlineer's noise floor, the pen
  tool's tap test) are magnitude-relative. A file written by this build cannot be
  read by the previous build (`UNSUPPORTED_VERSION`); that is the intended
  behaviour and the user-facing message says to update the app.
- **Forbidden.** Packed numeric tile keys, and clamping a tile index. Both
  alias distinct tiles; an out-of-range index is refused rather than folded.

## Alternatives considered

- **Raise the constant only.** Cheap, but the stored geometry still collapses at
  ~1000× far from the origin; "you can zoom but cannot draw" is not the feature.
- **Switch geometry to `Float64Array`.** Eight bytes per coordinate — double the
  file and memory for every stroke — and it does not fix the tile key, whose
  depth problem is independent of the coordinate type.
- **Floating-origin / chunked world coordinates.** The correct answer for
  unlimited zoom, but it touches camera, scene, render, persistence, and the
  spatial index, and its visible benefit over this ADR starts beyond 10⁹×.
- **Store a per-tile origin instead of per-stroke.** Tile-local rasterization
  already does this for the path, but commit-time quantisation happens before any
  tile exists; the stroke needs its origin to survive the save.

## Revisit trigger

- A user demonstrates a document where 16384× is not enough.
- A precision test shows a visible error below 16384× at world ±1e6.
- The f64 camera centre's quantum reaches a device pixel before the documented
  ceiling on a shipped device.
