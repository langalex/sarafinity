/**
 * Public surface of the `shared` module (plan §4.1).
 *
 * Pure, dependency-free primitives (AGENTS.md §7). Nothing here may import from
 * another module folder.
 */

export {
  EMPTY_WORLD_RECT,
  expandWorldRect,
  isEmptyWorldRect,
  worldRectFromCorners,
  worldRectIntersects,
  worldRectUnion,
  type WorldRect,
} from './geometry.ts';
export { seededRandom, type Rng } from './prng.ts';
export {
  err,
  isErr,
  isOk,
  mapResult,
  ok,
  unwrapOr,
  type Err,
  type Ok,
  type Result,
} from './result.ts';
