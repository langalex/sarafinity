/**
 * The bridge between the live scene and the file format (plan §9.2, M4-3).
 *
 * `scene` deliberately knows nothing about persistence (AGENTS.md §7), so the
 * conversion lives here: a `SceneStore` plus its `StyleTable` become a
 * {@link ContainerInput}, and a parsed container becomes a fresh store and style
 * table. This is the only file that has to know both worlds.
 *
 * Two rules it enforces at the seam:
 *
 * - **A style reference must resolve.** A stroke whose `styleId` has no row
 *   would paint as "missing style" and be invisible after reload; the snapshot
 *   refuses rather than writing a document that renders blank.
 * - **Replay is idempotent per LSN.** Records at or below the checkpoint LSN are
 *   skipped, so replaying a journal twice, or replaying a range that overlaps a
 *   checkpoint, cannot duplicate an edit (plan §9.4).
 *
 * Loaded objects are applied through `store.apply` rather than `add`, and the
 * returned inverses are discarded: a load is not an undoable user edit, and the
 * undo stack starts empty. The store's revision still advances, which is what
 * marks the tiles dirty for the first paint.
 *
 * A stroke's `styleId` is only meaningful against the table it was written
 * with. The app adopts the document's table (`StyleTable.adopt`) before
 * applying its strokes, and {@link rebaseStyles} moves a stroke drawn during
 * the async open onto that table.
 */

import { SceneStore, StyleTable, type SceneObject, type StyleSpec } from '../scene/index.ts';
import type { ContainerInput } from './format/container.ts';
import type { ParsedContainer } from './format/container.ts';
import type { JournalRecord } from './format/journal.ts';

/** The scene pieces a snapshot needs. */
export interface SceneSnapshotSource {
  /** The document's stable id, for the manifest. */
  readonly documentId: string;
  readonly store: SceneStore;
  readonly styles: StyleTable;
  /** The LSN the checkpoint reflects; 0 for a fresh document. */
  readonly checkpointLsn: number;
}

/**
 * Builds a container input from the live scene.
 *
 * @param source - The document id, store, style table, and checkpoint LSN.
 * @returns A snapshot ready for `buildContainer`.
 * @throws Error when a stroke references an uninterned style.
 */
export function containerInputFromScene(source: SceneSnapshotSource): ContainerInput {
  const objects: SceneObject[] = [];
  // The store has no enumeration API; query the whole world. The index is
  // already what the renderer queries per tile, so this is the same code path
  // the save must agree with, and there is no second source of truth.
  for (const object of source.store.queryVisible(EVERYWHERE)) {
    requireStyle(source.styles, object.styleId);
    objects.push(object);
  }
  const styles: StyleSpec[] = [];
  for (let id = 1; id <= source.styles.size(); id += 1) {
    const spec = source.styles.get(id);
    if (spec !== undefined) {
      styles.push(spec);
    }
  }
  return {
    documentId: source.documentId,
    styles,
    objects,
    checkpointLsn: source.checkpointLsn,
  };
}

/** A world rect covering the document's bounded coordinate space (plan A5). */
const EVERYWHERE = {
  minXWorld: -1_000_000,
  minYWorld: -1_000_000,
  maxXWorld: 1_000_000,
  maxYWorld: 1_000_000,
} as const;

/** Throws unless the style id has a row. */
function requireStyle(styles: StyleTable, styleId: number): void {
  if (styles.get(styleId) === undefined) {
    throw new Error(`snapshot: stroke references style ${String(styleId)}, missing from the table`);
  }
}

/** What a load produced. */
export interface LoadedScene {
  readonly store: SceneStore;
  readonly styles: StyleTable;
  /** Highest applied journal LSN; the journal buffer resumes after it. */
  readonly lastAppliedLsn: number;
  /** Number of journal records applied on top of the checkpoint. */
  readonly replayedRecords: number;
}

/**
 * Rebuilds a scene from a parsed container.
 *
 * @param parsed - The container returned by `parseContainer`.
 * @returns A store and style table with the checkpoint and journal applied.
 * @throws Error when a checkpoint object references a style the manifest omits.
 */
export function loadSceneFromContainer(parsed: ParsedContainer): LoadedScene {
  const styles = new StyleTable();
  for (let index = 0; index < parsed.styles.length; index += 1) {
    const spec = parsed.styles[index];
    if (spec !== undefined) {
      // Manifest order is the style id order: `define` enforces the dense ids
      // the writer produced, so a reordered manifest fails here rather than
      // silently renumbering colours.
      styles.define(index + 1, spec);
    }
  }
  const store = new SceneStore();
  for (const object of parsed.objects) {
    requireStyle(styles, object.styleId);
    store.apply({ kind: 'add', object });
  }
  let lastAppliedLsn = parsed.checkpointLsn;
  let replayedRecords = 0;
  for (const record of parsed.records) {
    if (record.sequence <= parsed.checkpointLsn) {
      continue;
    }
    applyJournalRecord(store, record);
    lastAppliedLsn = Math.max(lastAppliedLsn, record.sequence);
    replayedRecords += 1;
  }
  // A load is not a user edit: discard the dirty rect the batch of adds produced.
  store.takeDirty();
  return { store, styles, lastAppliedLsn, replayedRecords };
}

/**
 * Applies one journal record.
 *
 * A remove of an id that is already gone is a no-op, matching `SceneStore.apply`;
 * a replay that crosses its own inverse therefore converges rather than
 * throwing.
 */
function applyJournalRecord(store: SceneStore, record: JournalRecord): void {
  store.apply(record.op);
}

/**
 * Expresses a stroke in another table's id space.
 *
 * Used for a stroke the user drew **during** the async open. That stroke was
 * interned in the boot-time table; then the document's table replaced it, and
 * the stroke's `styleId` now indexes a different table — the wrong colour and
 * width, or no row at all. Interns the stroke's own row into the target table,
 * which is value-deduplicated, so the common case costs one `Map` lookup.
 *
 * @param target - The table the scene will resolve the stroke through.
 * @param object - The stroke to re-express.
 * @param source - The table the stroke's `styleId` currently indexes.
 * @returns The stroke, with a `styleId` valid in `target`.
 * @throws Error when the source table has no row for the stroke, which means
 *   the caller passed the wrong table and must not be papered over.
 */
export function rebaseStyles(
  target: StyleTable,
  object: SceneObject,
  source: StyleTable,
): SceneObject {
  // Exhaustive by construction: every kind the scene holds today is a pen, and
  // a new kind lands here with a compile error rather than a silent skip.
  if (object.kind !== 'pen') {
    return object;
  }
  const spec = source.get(object.styleId);
  if (spec === undefined) {
    throw new Error(
      `snapshot: stroke ${String(object.id)} references style ${String(object.styleId)}, missing from its table`,
    );
  }
  return { ...object, styleId: target.intern(spec) };
}
