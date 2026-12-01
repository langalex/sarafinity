/**
 * Keeping the manifest's style table ahead of the journal (plan §9.4, M4-3).
 *
 * A journal record is a scene op, and an `add` op carries its stroke's
 * `styleId` but **not** the style row itself. Style rows live only in the
 * checkpoint's manifest. A stroke drawn with a colour the pen had not used at
 * checkpoint time therefore journals an id the file's manifest cannot resolve,
 * and the next open either paints it with whatever row happens to sit at that
 * index (wrong colour and width) or finds no row at all (invisible ink).
 *
 * The file format has no journal record for styles, and adding one is a format
 * change. The mechanism the format *does* have is the checkpoint: it rewrites
 * the manifest from the live table. So the autosave path checkpoints **before**
 * appending an op that would reference an unmanifested row, then appends. The
 * resulting file is always self-consistent, and the cost is one compaction on
 * the first stroke of each new colour rather than one per stroke.
 *
 * This module is the policy: given the live table and the manifest's row count,
 * should the pending append be preceded by a checkpoint? It owns no I/O and no
 * store, so it is testable without either.
 */

import type { SceneOp, StyleTable } from '../scene/index.ts';

/**
 * True when an op references a style row the checkpoint's manifest lacks.
 *
 * Only `add` can: a `remove` names an object id that the checkpoint already
 * knows about. A style id at or below the manifest count resolves; above it does
 * not.
 *
 * @param op - The op about to be appended.
 * @param manifestStyleCount - Rows in the checkpoint's manifest.
 * @returns True when appending this op needs a checkpoint first.
 */
export function needsStyleCheckpoint(op: SceneOp, manifestStyleCount: number): boolean {
  if (op.kind !== 'add') {
    return false;
  }
  return op.object.styleId > manifestStyleCount;
}

/**
 * The manifest row count a checkpoint of `styles` would write.
 *
 * The snapshot writes the table's rows in order (`containerInputFromScene`), so
 * the row count and the live table's size are the same number. Exposed as a
 * function rather than inlined because the two must not drift: this is the value
 * {@link needsStyleCheckpoint} compares against after the checkpoint completes.
 *
 * @param styles - The document's style table.
 * @returns The number of rows the manifest will hold.
 */
export function manifestStyleCountOf(styles: StyleTable): number {
  return styles.size();
}
