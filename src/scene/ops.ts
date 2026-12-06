/**
 * Scene operations as data (plan §6.2, §6.5; M2-1).
 *
 * Every mutation is an op value, never a method that reaches into the store.
 * That is what makes undo a *data* problem rather than a "remember to write the
 * inverse by hand at each call site" problem: `SceneStore.apply` returns the
 * inverse op, so the undo stack stores exactly what it needs to reverse the
 * change and nothing else.
 *
 * Ops reference whole objects rather than field diffs. Objects are immutable
 * (AGENTS.md §3), so an "add" inverse can hold the exact object reference and
 * undo restores identity, not a copy. Plan §6.5 explicitly allows this: it says
 * to keep a strong geometry reference until the undo entry is trimmed rather
 * than clone large geometry.
 */

import type { ObjectId, SceneObject } from './types.ts';

/** Inserts an object. Fails if the id is already present. */
export interface AddObjectOp {
  readonly kind: 'add';
  readonly object: SceneObject;
}

/** Removes an object by id. Yields its current value as the inverse payload. */
export interface RemoveObjectOp {
  readonly kind: 'remove';
  readonly id: ObjectId;
}

/** Every mutation the scene understands today. */
export type SceneOp = AddObjectOp | RemoveObjectOp;

/**
 * Bytes an op retains for the undo budget (plan §6.5).
 *
 * Only geometry counts: an add inverse keeps a strong reference to a stroke that
 * already exists in the scene, so it adds no memory at all. A remove inverse is
 * what can hold geometry alive after the stroke left the scene, and that is the
 * cost the 32 MB budget is guarding.
 *
 * @param op - The inverse op held by the undo stack.
 * @returns Approximate retained bytes.
 */
export function retainedBytes(op: SceneOp): number {
  if (op.kind !== 'add') {
    return 0;
  }
  const { geometry } = op.object;
  // The origin is two f64 numbers, negligible next to the arrays but counted so
  // the budget matches what is actually retained (ADR 0012).
  return (
    geometry.xs.byteLength + geometry.ys.byteLength + (geometry.pressure?.byteLength ?? 0) + 16
  );
}
