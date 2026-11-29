/**
 * Type-level tests for the scene's public shapes (AGENTS.md §3, §8.1).
 *
 * These assert what the compiler refuses, which no runtime test can. A branded
 * id that silently widened to `string` would erase the only protection against
 * passing a layer where an object belongs.
 *
 * **`expectTypeOf` is a no-op at runtime.** `vp test` strips types, so a
 * `describe` full of these assertions passes even when it should fail — this was
 * verified, not assumed. The tests therefore carry a `@ts-expect-error` on the
 * line whose *absence* is the defect; `vp check` (typecheck) turns that into a
 * failing build when the type system starts accepting what it must reject.
 * Runtime tests cannot cover this, which is why the guard lives in the
 * typechecker and `vp test` reports the case as vacuously green.
 */

import { describe, expect, it } from 'vite-plus/test';
import type { ObjectId } from './types.ts';
import type { SceneOp } from './ops.ts';

/** Compile-time assertion: assigning `From` to `To` must fail. */
type IsRejected<From, To> = From extends To ? never : true;

describe('branded ids', () => {
  // `ObjectId` carries a `unique symbol` brand, so a plain `string` lacks it.
  const plainStringIsObjectId: IsRejected<string, ObjectId> = true;
  // The brand is not erased in the other direction: an ObjectId is a string.
  const objectIdIsString: ObjectId extends string ? true : never = true;

  it('compiles its compile-time assertions', () => {
    expect(plainStringIsObjectId && objectIdIsString).toBe(true);
  });
});

describe('SceneOp', () => {
  it('discriminates add from remove by kind', () => {
    const add = (op: Extract<SceneOp, { kind: 'add' }>): string => op.object.id;
    const remove = (op: Extract<SceneOp, { kind: 'remove' }>): string => op.id;
    expect(typeof add === 'function' && typeof remove === 'function').toBe(true);
  });
});

// @ts-expect-error -- a bare string must not be assignable to ObjectId. Verify
// with `vp check --no-fmt --no-lint`: if the error disappears, this directive
// itself fails as unused, so erase the brand here and the build goes red.
const escalated: ObjectId = 'not-branded';
void escalated;
