# 0004 — Invalidate dirty tiles at the commit-time LOD plus cached ancestors, lazily elsewhere

- Status: accepted (amended by ADR 0012: tile addresses are exact structs, not
  packed numbers; the invalidation rule itself is unchanged)
- Date: 2026-11-29
- Milestone: M2

## Context

An edit produces a dirty world bbox (plan §4.2 invariant 4). That bbox can be
rasterized at every LOD the tile cache might hold — ten levels from lod 0 to lod
9 — and a stroke is *visible* at all of them, because the compositor falls back
to a coarser cached tile when the ideal one is missing.

So "which tiles does an edit invalidate?" has three candidate answers:

1. **Every LOD.** Correct in the sense that every cached tile containing the
   stroke is now stale. But a stroke in the middle of a zoomed-in edit touches
   one tile at lod 6 and thousands of ancestor tiles at coarse LODs — most of
   which nobody will look at before they are evicted. Eagerly re-rasterizing them
   turns one stroke into a stutter.
2. **Only the ideal LOD for the camera at commit time.** Cheap and correct for
   the frame the user is looking at, but silently wrong the moment the compositor
   falls back: the cached ancestor is still the *old* content, so the stroke
   appears at low resolution in the wrong place — or not at all — until the ideal
   tile lands.
3. **The ideal LOD plus its cached ancestors, lazily for the rest.** The tile the
   user is looking at is re-rasterized eagerly; the coarse ancestors that may be
   composited as a fallback meanwhile are invalidated too; coarser levels are
   **not** eagerly re-rasterized, because they will be regenerated on demand when
   a zoom reaches them.

The failure mode of option 1 is cadence (a stutter on every stroke). The failure
mode of option 2 is visual (stale fallback content). The plan's M2-8 note already
leans toward option 3 — "do not eagerly re-raster the whole cache; stale caches
are lazily regenerated on demand" — but the note leaves *which* LODs are eager
open.

## Decision

**Option 3.** `ToolSession.end` reports the tiles a commit dirties at the
camera's ideal LOD at commit time; `src/app/drawing.ts` queues those plus the
ancestors of the stroke's bbox at every coarser level. Ancestors are queued
because the compositor's fallback path (`compositor.ts`, invariant 8) draws them
while the ideal tile renders, so a stale ancestor is visible content. No finer
LOD is invalidated: a finer tile of the same region could not have been resident
(the camera is at this LOD) and will be rasterized from the current scene when a
zoom reveals it.

The dirty queue is deduplicated by packed tile address, so a stroke crossing four
tiles at two edits costs four rasterizations, not eight. It is budgeted at
`RASTER_BUDGET_MS` per frame (plan §5.4) and drained before the pan fill, so
edited ink always wins over a newly revealed tile.

## Consequences

**Easier:** a commit costs one tile's rasterization per ideal tile plus one per
cached ancestor — bounded and proportional to what is on screen, not to the LOD
pyramid. The fallback path never shows pre-edit content at any level the user can
currently see.

**Harder:** a zoom to a LOD that was not invalidated must rasterize from the
scene rather than from the cache; that is the lazy path and it is correct, but it
means the first frame after a big zoom is a raster frame, not a cache hit. That
is already true of any LOD change and is what the 4 ms budget and the
ancestor-fallback composite exist to hide.

**Forbidden:** invalidating the whole cache on one edit; skipping ancestor
invalidation "because it is just a fallback"; and draining the dirty queue after
the pan fill, which would let a revealed tile overwrite freshly edited content.

## Alternatives considered

| Alternative | Why it lost |
|---|---|
| Every LOD eagerly | One stroke at high zoom touches thousands of coarse tiles; the eager re-raster is the stutter plan §5.4 exists to prevent. |
| Ideal LOD only | The compositor's fallback draws a stale ancestor while the ideal tile renders — visible wrong content, worse than a stutter. |
| Ideal LOD + ancestors, all eagerly at every LOD | Same cost problem as option 1 for the ancestors; the lazily-regenerated coarse tile is correct and cheap. |
| Revision-keyed whole-cache invalidation | Throws away every tile on every stroke; defeats the byte-budgeted LRU entirely. |

## Revisit trigger

- A device measurement shows a commit frame over the 20 ms M2-7 budget even with
  the budget cap, which would mean the ancestor queue is too wide.
- Users report soft or misplaced ink at a coarse LOD during a zoom, which would
  mean a lazily-regenerated tile is being drawn from stale data — the opposite
  direction, and a bug rather than a policy.
- Centre-out priority (plan §5.6) becomes measurable: the queue is FIFO today and
  would gain priority ordering here.
