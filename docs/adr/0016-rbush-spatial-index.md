# 0016 — rbush for the in-memory spatial index, fast-check for property tests

- Status: accepted
- Date: 2026-11-29
- Milestone: M2

## Context

Plan §6.3 requires two independent indexes over scene objects: an **R-tree** for
viewport and tile queries, and a separate fixed-cell **bucket directory** that
mirrors the storage chunk grid. The bucket directory answers "which chunks do I
load"; the R-tree answers "which objects are on screen". M2 needs the R-tree.

Writing one is roughly 400 lines of non-obvious code (node splitting,
bulk-loading, pruning) whose bugs are silent: a broken split does not throw, it
returns the wrong objects for *some* query rectangles, and a tile renders without
the stroke that should be in it. That failure mode would be found on a device
rather than in a test, which is the opposite of the testing strategy in
AGENTS.md §8.

Plan §3 and Appendix A name `rbush`; plan §12.1 names `fast-check` for property
tests. Neither was in `package.json`, so AGENTS.md §12/§17 made adding them a
human decision. That decision was taken: add both. The facts below were
established by installing and reading the packages, not from upstream docs.

| Fact | Value |
|---|---|
| `rbush` version / license | 4.0.1 / MIT (allowlisted, AGENTS.md §12) |
| Runtime dependencies | 1 (`quickselect`, ISC — also allowlisted) |
| ESM shape | `"type": "module"`, `exports: "./index.js"`; tree-shakeable, no CJS interop |
| Types | `@types/rbush` 4.0.0, dev-only |
| `fast-check` version / license | 4.5.0 / MIT, dev-only, zero bundle cost |

## Decision

1. **`rbush@4.0.1` is the in-memory spatial index**, wrapped by
   `src/scene/index/spatial-index.ts`. Nothing outside that file imports `rbush`,
   so the dependency is one file wide and replaceable.
2. **The wrapper validates bboxes on insertion.** A `NaN` bound inserted into an
   R-tree makes node bboxes non-finite and silently breaks pruning for every
   later query; an inverted rect is never returned by any query, so the object is
   present but invisible. Both are rejected with a `RangeError` at the boundary.
   A zero-area rect is *valid* — a hairline stroke is drawable.
3. **The bucket directory stays a separate structure.** Per plan §6.3 the two
   answer different questions and must not be merged; M4 builds the bucket
   directory over the storage chunk grid.
4. **`fast-check@4.5.0` is the property-test generator** for invariants that
   tables cannot enumerate: codec round-trip (M4), pen-outline containment and
   self-inversion (M2-6), and journal replay idempotency (M4).

## Consequences

**Easier:** viewport queries are correct from the first commit; the 100k-object
budget in plan §6.3 is met with a large margin. Bulk load is available for
document open (plan §6.3).

**Harder:** one more runtime dependency to audit quarterly; a lockfile entry that
must stay pinned. Types live in `@types/rbush`, so a major bump of either can
disagree.

**Forbidden:** importing `rbush` outside `src/scene/index/spatial-index.ts`;
merging the R-tree with the bucket directory; indexing an unvalidated bbox.

**Measured** (Node 26 / dev container, not a device; the device pass is M1-10):

```
bulk load 100k objects        48.9 ms
viewport query, 184 hits      p50 0.011 ms   p95 0.022 ms   (budget 0.3 ms)
```

These are the numbers the `spatial-index.perf.test.ts` guard is calibrated
against. They are not a substitute for an on-device measurement.

## Alternatives considered

| Alternative | Why it lost |
|---|---|
| Hand-written R-tree in `src/scene/index/` | ~400 LOC of silent-failure risk; correctness would be debugged on device. No dependency saving worth that. |
| Uniform grid only | Degrades badly for objects that straddle many cells, which is the normal case for long strokes crossing a 4096-unit bucket. Fine for the *bucket directory*, not for object queries. |
| Linear scan over all objects | Already what M2-1 shipped as a placeholder; O(n) per tile per frame fails the budget at 100k objects. |
| `flatbush` | Static-only index: bulk load once, no incremental insert/remove after build. The scene is edited continuously. |
| Seeded generators instead of `fast-check` | No shrinking, so a failing case reports a large ugly counterexample instead of a minimal one. §12.1 asks for fast-check by name. |

## Revisit trigger

- Profiling shows `rbush` in the top frame of the pan/zoom profile (plan §3
  already anticipates this: "benchmark both only if rbush shows up in profiles").
- A device measurement shows insert/remove churn from heavy erasing is a frame
  cost that needs a different structure.
