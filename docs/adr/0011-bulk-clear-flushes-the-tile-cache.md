# 0011 — A whole-drawing clear flushes the tile cache instead of invalidating a rect

- Status: accepted
- Date: 2026-12-02
- Milestone: M2

## Context

ADR 0004 answers "which tiles does an edit invalidate?" for the edit shapes the
app had at the time: a stroke commit, an eraser removal, and the undo/redo of a
single op. All three have a bounded dirty bbox, so the rule — re-rasterize the
tiles at the edit's ideal LOD and the cached ancestors a fallback may composite —
is cheap.

"Erase all" is a new shape. It removes every object in the scene, and the union
of their bboxes can span the document's bounded world space (a million world
units in each direction). Feeding that union to `DirtyTileQueue.pushRect` is
not merely wasteful; at lod 0 it enumerates on the order of millions of tiles,
which is a freeze, not a stutter, and most of them are outside the viewport and
will never be looked at.

The clear is also **one user action** and therefore one undo entry, so the
history stack must be able to apply a group's inverse. Undoing that group has the
same unbounded-rect problem: the group's dirty rect is the union again.

The frame body already has a path that rebuilds visible tiles from the scene: the
**pan fill** rasters every visible tile that is not resident. A cleared cache is
exactly "nothing is resident", so the frame body will repaint what is on screen
without any rect being queued at all.

## Decision

**A bulk edit flushes the cache and drops the queue.** `TileCache.clear()` empties
every resident tile (and the pinned set), `DirtyTileQueue.clear()` drops queued
work derived from rects that no longer describe the screen, and the frame body's
pan fill re-rasterizes the visible tiles from the now-empty scene. Coarser and
finer LODs regenerate lazily as the camera reaches them, matching ADR 0004's
"lazily elsewhere" rule.

The history stack records a bulk edit as **one entry holding many inverse ops**
(`UndoStack.pushGroup`), applied newest-first on undo and in application order on
redo, which keeps undo and redo symmetric. The invalidation path recognises a
bulk entry by its op count (`undoOpCount`/`redoOpCount` > 1) and flushes the cache
for it; a single-op entry keeps ADR 0004's rect rule.

This is a deliberate trade: a clear re-rasterizes every visible tile even where
the screen did not change (it did change — the whole drawing went away), and it
discards cached off-screen tiles that a rect invalidation might have kept. Both
are acceptable for an action the user takes rarely and expects to be global.

## Consequences

- A clear is O(visible tiles), not O(tiles the union rect covers); it cannot
  enumerate millions of tiles.
- The tile cache is empty after a clear, so the first frame repaints from the
  scene. That first frame is the one that pays; later frames are normal.
- `DirtyTileQueue` gains a `clear()` and `TileCache` a `clear()` — both allocation-
  free and callable from the edit path.
- A caller with no cache (a headless or unit session) supplies no
  `invalidateAllTiles`; the session then leaves tile invalidation to it, and a
  group that somehow reaches the rect path still works, just potentially wide.
- The queue's `onInvalidate` sink (`cache.dropFinerThan`) is not called for a
  flush: the cache is already empty, so there is nothing finer to drop.

## Alternatives considered

- **Queue the union rect anyway.** Correct but unbounded: at coarse LODs it
  enumerates millions of tiles and stalls the frame. This was the failure the
  ADR exists to prevent.
- **Cap the rect to the viewport.** Re-rasterizes only what is on screen now, but
  leaves stale off-screen tiles that a later pan composites. The camera would
  show pre-clear ink again after panning.
- **One undo entry per removed stroke.** Simpler history, but a single undo would
  restore only one stroke — the opposite of what "Erase all" promises. Plan §6.5
  treats an action as one entry.
- **Keep the group entry as one op with a synthetic "clear" op.** New op kind in
  the scene model, a new journal record, and a codec change; the inverse-ops group
  reuses the existing representation and needs no format change.

## Revisit trigger

A measurement showing the clear's visible-tile repaint exceeds the frame budget
on R1, or a document large enough that the first post-clear frame is visibly
slow. At that point the cache could retain off-screen tiles and flush only the
viewport, at the cost of staleness after a pan.
