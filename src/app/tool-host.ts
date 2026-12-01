/**
 * The gesture→tool dispatch the input router drives (plan M2-4…M2-9; M2-14).
 *
 * Input's `ToolInputRouter` arbitrates *which pointer* owns a gesture (pen over
 * touch, palm rejection, coalescing). This host decides what that gesture *does*
 * with the active tool, so the eraser shares the router's arbitration rather
 * than growing a parallel input path. Splitting it out of `drawing.ts` keeps the
 * composition file inside AGENTS.md §6's size limit and gives this dispatch its
 * own place to state its one interesting rule: **queue, then wake; never draw
 * inside the handler** (plan §4.2 invariant 1).
 */

import { idealLod } from '../render/index.ts';
import type { CameraState } from '../camera/index.ts';
import type { CommitResult, PenSample, ToolKind, ToolSession, WorldPoint } from '../tools/index.ts';
import type { EraserTool } from '../tools/index.ts';
import type { ToolHost } from '../input/index.ts';
import type { DirtyTileQueue } from './dirty-tile-queue.ts';

/** What the host needs to dispatch a gesture. */
export interface ToolHostDeps {
  readonly session: ToolSession;
  readonly eraser: EraserTool;
  readonly toolState: { current: ToolKind };
  readonly toWorld: (xPx: number, yPx: number, pressure: number | undefined) => PenSample;
  readonly requestFrame: () => void;
  readonly queue: DirtyTileQueue;
  readonly camera: () => CameraState;
}

/**
 * Queues a commit's tiles: the ideal LOD, then the ancestors a fallback may draw.
 *
 * Split out of {@link createToolHost} for the AGENTS.md §6 function limit, and
 * because the two queue calls are one rule worth naming: a cached ancestor is
 * visible content while the ideal tile renders, so it must be invalidated in the
 * same step. `pushRect` (rather than `pushAll` of the precomputed tiles) is what
 * lets the queue tell its owner to drop resident finer tiles of the same region
 * (ADR 0011).
 *
 * @param queue - The dirty-tile queue.
 * @param camera - Reads the zoom that selects the commit-time ideal LOD.
 * @param result - What the tool session committed.
 */
function queueCommit(queue: DirtyTileQueue, camera: () => CameraState, result: CommitResult): void {
  const lod = idealLod(camera());
  // Only the ideal LOD is queued eagerly; coarser LODs are regenerated lazily
  // when the camera reaches them (plan M2-8 note).
  queue.pushRect(result.dirtyWorld, lod);
  queue.pushAncestors(result.dirtyWorld, lod);
}

/**
 * Builds the tool host the router drives.
 *
 * The host switches on the active tool, so the router's arbitration (which
 * pointer draws, palm rejection, coalescing) is shared and only the *effect* of
 * a gesture differs. That keeps the eraser from needing its own input path.
 *
 * Commit is the interesting case: it enqueues the reported tiles and asks for a
 * frame, so the ink appears in tiles on the next frame rather than synchronously
 * inside the input handler. The eraser's tile queueing lives in its `onErase`
 * callback for the same reason.
 *
 * @param deps - The two tools, the active selection, the tile queue, and the wake.
 * @returns The `ToolHost` the input router calls.
 */
export function createToolHost(deps: ToolHostDeps): ToolHost {
  const { session, eraser, toolState, toWorld, requestFrame, queue, camera } = deps;
  /** The world point the current erase gesture last reported. */
  let erasePoint: WorldPoint | null = null;

  const erase = (sample: PenSample): void => {
    erasePoint = { xWorld: sample.xWorld, yWorld: sample.yWorld };
    eraser.eraseAt(erasePoint);
  };

  const endErase = (sample: PenSample): void => {
    erasePoint = null;
    // `begin` already handled the pointer-down position, and re-erasing is a
    // no-op; this covers a tap or a short drag whose last sample is new.
    eraser.eraseAt({ xWorld: sample.xWorld, yWorld: sample.yWorld });
    requestFrame();
  };

  return {
    toWorld,
    begin: (sample) => {
      if (toolState.current === 'eraser') {
        erase(sample);
        return;
      }
      session.begin(sample);
    },
    update: (samples) => {
      if (toolState.current === 'eraser') {
        // Every coalesced sample is one erase probe: a fast drag must not skip
        // over a stroke between frames, so the batch is applied in full rather
        // than only at its last position.
        for (const sample of samples) {
          erase(sample);
        }
        return;
      }
      session.update(samples);
    },
    end: (sample) => {
      if (toolState.current === 'eraser') {
        endErase(sample);
        return;
      }
      const result = session.end(sample);
      if (result.stroke !== undefined) {
        queueCommit(queue, camera, result);
      }
      requestFrame();
    },
    cancel: () => {
      erasePoint = null;
      session.cancel();
    },
    isDrawing: () => (toolState.current === 'eraser' ? erasePoint !== null : session.isDrawing()),
    requestFrame,
  };
}
