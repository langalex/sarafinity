# AGENTS.md — engineering rules for this repository

This file is the contract for anyone (human or AI agent) writing code in this repo. It is **normative**: MUST / SHOULD / MAY are used deliberately. If a rule here conflicts with `IMPLEMENTATION_PLAN.md`, the plan wins on *product* decisions and this file wins on *engineering practice* — and you must open an ADR to resolve the conflict rather than silently picking one.

**Read in this order before your first change:**

1. `IMPLEMENTATION_PLAN.md` — product scope, architecture, budgets, milestones. Especially §2 (performance contract), §4.2 (ten invariants), §7.6 (color UX), and §14.2 ("Decided").
2. `docs/ARCHITECTURE.md` — the living description of what the code actually does today.
3. `docs/adr/` — every decision that was not obvious.
4. `docs/FORMAT.md` — normative byte-level file format (once M4 starts).
5. `docs/TOOLING.md` — exact commands for this checkout.

If those documents disagree with the code, **the docs are wrong and fixing them is part of your task.** Stale documentation is a defect, not debt.

---

## 1. The ten non-negotiables

These are enforced in review and, where possible, in CI. A PR that violates one is rejected regardless of how good the feature is.

| # | Rule | Why |
|---|---|---|
| 1 | **Test first.** Every production change starts with a failing test that you then make pass. Bug fixes start with a regression test that reproduces the bug. | TDD is the quality mechanism, not a suggestion. |
| 2 | **No `any`.** No implicit `any`, no `as unknown as T`, no `@ts-ignore`. Boundary data is `unknown` and narrowed by a validator. | Types are the cheapest test suite we have. |
| 3 | **Modules and functions stay inside the size limits (§6).** | Small units are testable, reviewable, and cheap to replace. |
| 4 | **Respect dependency direction (§7).** No cycles, no deep imports across module boundaries. | Keeps rendering independent of UI and persistence independent of rendering. |
| 5 | **The frame budget is a correctness requirement.** No allocation in hot loops, no work in input handlers, one rAF loop (plan §4.2). | A drawing app that stutters is broken even if the feature works. |
| 6 | **Determinism.** No `Math.random()` in render/logic paths, no `Date.now()` outside an injected clock, no locale-dependent formatting in rendering. | Same document must render identically on every device and after reload. |
| 7 | **Everything file-format related is fuzzed and checksummed.** Never trust input. | A corrupt file must never crash the app or lose data. |
| 8 | **Docs ship with the change.** Behavior, format, boundaries, or perf changes require the matching doc update in the same PR. | Undocumented architecture is unmaintainable architecture. |
| 9 | **No new dependency without an ADR** and a bundle-size check (§13). | Every dependency is a permanent tax. |
| 10 | **Respect the plan's decided items.** No sync, no canvas rotation, no third-party import, fixed palette philosophy, M1-iPad-first budgets. Do not build "hooks" for them. | Scope discipline is the main risk mitigation (plan §14, R8). |

---

## 2. Workflow

### 2.1 Picking up work

- Work from the milestone task list in `IMPLEMENTATION_PLAN.md` §13. Reference the task ID (`M2-6`) in your branch, commits, and PR.
- **Definition of ready** before you start: the task has an exit criterion, the affected modules are named, and any open product question is resolved (§14.1 of the plan). If not, ask — do not invent product behavior.

### 2.2 The TDD loop (mandatory)

```
1. Write the smallest failing test that expresses the next behavior.
2. Confirm it fails for the right reason (not a typo, not a missing import).
3. Write the minimum code to pass it.
4. Refactor with the test as a safety net (split files as limits are approached).
5. Repeat. Then add the edge-case and error-path tests.
```

Rules that follow from this:

- A PR whose production diff has no accompanying test diff is rejected, unless the change is docs/tooling-only.
- **Golden-image tests come first for rendering work.** Before implementing a brush, add the golden image you expect. Rendering correctness is defined by output, not by line coverage.
- Do not write a large feature and backfill tests. If you did, expect the PR to be sent back.
- Test names describe behavior: `rejects a tile key with a negative lod`, not `test tile key 2`.
- **No committed `.only`**, no skipped tests without an issue link, no `expect` inside loops without a message.
- **Spikes** (M0) are the one exception: they live in `spikes/`, are allowed to be untested and ugly, and MUST either be deleted or promoted into `src/` with tests before the milestone closes.

### 2.3 Branches, commits, PRs

- Branches: `m2-6-pen-outline`, `fix/tile-seam-at-120hz`, `docs/adr-0007-async-worker-raster`.
- **Conventional Commits**, with a module scope: `feat(render): add ancestor fallback for missing tiles`, `fix(persist): recover journal when footer CRC fails`, `test(scene): cover undo bound eviction`.
- Commit messages carry no AI attribution trailers (`Co-Authored-By`, `Generated with`, session links); the author is the human who committed the work.
- Keep commits reviewable: one logical change, tests included. Do not reformat unrelated files.
- PR description MUST contain: what/why, the milestone task ID, **test evidence** (names of the tests that prove it), a note on which docs were updated, and — for anything touching `render/`, `persist/`, or `input/` — **before/after perf numbers on R1** (plan §15).
- Never force-push a branch under review without saying so. Never commit secrets, `.env` files, or device credentials.

### 2.4 Definition of done (every task)

- [ ] Failing test existed first; it now passes; edge cases and error paths covered.
- [ ] Types are strict, no `any`, public API has TSDoc.
- [ ] Size limits respected (§6); new files placed per the module map (plan §4.1).
- [ ] Dependency-direction check passes; no new cycle.
- [ ] Lint + format clean via the project toolchain — **not** by hand-editing output.
- [ ] Coverage gates pass (§8.3); golden images added/updated intentionally.
- [ ] Budgets in plan §2.1 still met on R1 (and R2 if the change can hit the 60 Hz floor).
- [ ] Docs updated (§9): architecture, format, ADR, perf results — whichever apply.
- [ ] Accessibility: keyboard reachable, 48 pt targets, no color-only signaling (for UI work).
- [ ] No TODO without `// TODO(owner, #issue, YYYY-MM): reason`.
- [ ] No commented-out code, no dead exports, no debug `console.log` (use the logger).

---

## 3. TypeScript rules

- `strict: true` plus `noUncheckedIndexedAccess`, `exactOptionalPropertyTypes`, `noImplicitOverride`, `noFallthroughCasesInSwitch`, `noUnusedLocals`, `noUnusedParameters`, `useUnknownInCatchVariables`. Do not weaken these in a leaf `tsconfig`.
- **No `any`.** For genuinely dynamic data use `unknown` + a narrowing validator. For "this is hard to type" use a generic or a discriminated union — that is usually the real fix.
- `as` casts are allowed only for (a) narrowing after a documented runtime check, or (b) typed-array views (`Float32Array` over an `ArrayBuffer`). Every other cast needs a comment explaining the invariant.
- `@ts-expect-error` is allowed only with a reason and an issue reference. `@ts-ignore` is banned.
- Non-null assertions (`!`) are banned except immediately after a length/existence guard in the same statement scope; prefer an explicit throw with a message.
- **Discriminated unions over boolean flags** for object kinds, tools, and worker messages. Exhaustiveness is enforced with a `never` check in the default branch.
- **Result types for expected failure.** File parsing, decode, import, storage access return `Result<T, FileError>` — do not throw for user-recoverable conditions. Throw only for programmer errors.
- **Branded types** for IDs and coordinates where confusion is possible (`WorldPoint`, `ScreenPoint`, `TileKey`, `ObjectId`). This catches the most common geometry bug class at compile time.
- **Immutability by default:** `readonly` on model interfaces, `ReadonlyArray`, `as const` for tables. Mutation happens only inside `SceneStore` through ops.
- Prefer `type` for data, `interface` for extensible contracts. No `enum`; use `as const` objects + union types.
- Public functions in `src/*/index.ts` get TSDoc with `@param`, `@returns`, and `@throws` when applicable. Internal helpers do not need ceremony.
- Type-level tests for public API shapes live next to the module in `*.types.test.ts` (Vitest `expectTypeOf`).

---

## 4. Error handling, logging, telemetry

- Every error a user can hit maps to a **typed error code** (`STORAGE_QUOTA_EXCEEDED`, `FILE_CORRUPT_INDEX`, `UNSUPPORTED_VERSION`) and a user-facing message with a next action. No raw exception text in the UI.
- Workers never throw across the boundary: catch, wrap into a typed `{ ok: false, code, detail }` message, and let the main thread decide. Unhandled rejections in a worker are a bug.
- `console.*` is banned in `src/`; use the injected `Logger` interface (debug/info/warn/error with structured fields). This keeps logs greppable and makes tests quiet.
- Telemetry is **opt-in only**, never contains document content, filenames, or PII, and must be cheap enough to run inside a frame (batch, flush on idle).
- Never swallow an error silently. `catch {}` is banned; at minimum log with context or convert to a Result.

---

## 5. Naming and file conventions

| Kind | Convention | Example |
|---|---|---|
| Module folder | `kebab-case`, singular responsibility | `src/persist/journal/` |
| File | `kebab-case.ts`, suffix by role | `tile-cache.ts`, `journal-replay.test.ts` |
| Test file | co-located, `*.test.ts` | `src/render/lod.test.ts` |
| Golden test | `*.golden.test.ts` + fixtures | `src/tools/pen.golden.test.ts` |
| Type/test-only | `*.types.test.ts` | `src/scene/ops.types.test.ts` |
| Worker | `*.worker.ts` | `io.worker.ts` |
| Svelte component | `PascalCase.svelte` | `ColorTray.svelte` |
| Constants table | `*.table.ts` | `palette.table.ts` |
| ADR | `NNNN-kebab-title.md` | `0007-raster-on-main-thread.md` |

- Units are explicit in identifiers: `widthPx`, `spacingWorld`, `budgetMs`, `bytesPerTile`. Never a bare `width`/`size` in geometry code.
- Booleans read as predicates: `isDirty`, `hasPressure`, `canUndo`.
- No abbreviations except domain-standard ones (`dpr`, `lod`, `bbox`, `aabb`, `SoA`, `LSN`). Define new ones in `docs/ARCHITECTURE.md` glossary.
- One default export per module at most; prefer named exports. Barrel `index.ts` files define the public surface of a module folder and are the only legal import path for other modules.

---

## 6. Size limits (enforced)

These are hard limits, checked in CI. They are the main defense against the "one giant renderer file" failure mode.

| Unit | Target | Hard limit | Notes |
|---|---|---|---|
| Production module (`src/**/*.ts`, excluding tests) | 200 LOC | **350 LOC** | Split by responsibility, not by line count. |
| Single function / method | 30 LOC | **50 LOC** | Extract pure helpers; they are easier to test. |
| Svelte component | 120 LOC | **200 LOC** | Move logic into a `*.ts` module; components render. |
| Test file | 300 LOC | **600 LOC** | Split by behavior group, not by source file. |
| Parameters per function | 3 | **4** | Beyond 3, take a single options object. |
| Cyclomatic complexity | 8 | **12** | Replace branching with a lookup table or handler map. |
| Nesting depth | 3 | **4** | Early returns. |
| Exported symbols per module | 8 | **15** | A big public surface is a design smell. |
| `import` statements per file | 12 | **20** | Suggests the module does too much. |
| Lines changed per PR | 300 | **600** | Excluding generated files and tests; split large PRs. |

**Enforcement:** configured in the shared lint config (`max-lines`, `max-lines-per-function`, `complexity`, `max-params`, `max-depth`, `max-statements`) and verified by `npm run check:size`. Where the linter cannot express a rule (export count, import count), a script in `scripts/` does.

**Exceptions:** a file may exceed the hard limit only with a `// size-exception: <reason>` comment on line 1 and explicit reviewer approval. Maximum one exception per PR. "It's easier this way" is not a reason; "generated from the schema" or "a flat lookup table of 40 brush presets" is.

---

## 7. Module boundaries and dependency direction

The module map is in `IMPLEMENTATION_PLAN.md` §4.1. The allowed dependency directions are:

```
app        → ui, tools, scene, render, persist, perf
ui         → scene (read-only), tools (commands), camera (read-only)
tools      → scene, input, render/types, camera
input      → camera (commands), tools (dispatch)
render     → scene (read-only), camera, perf
persist    → scene (ops), workers
workers    → persist/format, scene (types only)
scene      → (leaf; may import only shared util + types)
camera     → shared util + types
shared/    → nothing from the modules above
```

Rules:

- **No cycles.** Enforced by a dependency-graph check in CI (`dependency-cruiser` or equivalent). A cycle is a design error, not a lint nit.
- **Render must never import UI or persistence internals.** It reads scene state and emits nothing but pixels/telemetry.
- **Persistence must never import rendering.** It deals in vectors and bytes, not tiles.
- **UI must never own scene state.** Svelte stores mirror a small, read-only projection; the scene lives in `SceneStore`. Frameworks may not live in the frame loop.
- **`shared/` is for pure, dependency-free primitives only** (math, Result, invariants, PRNG, typed-array helpers). If it needs a module, it belongs in that module.
- Cross-module imports go through the module's `index.ts`. Deep imports (`../../persist/journal/internal/...`) are banned by lint.
- Type-only imports use `import type`, enforced by lint. This matters for worker bundles and tree-shaking.
- Worker communication is defined in `src/workers/protocol.ts` as discriminated unions with **runtime validators**. Both sides import the same types; a contract test asserts that every message variant round-trips.

---

## 8. Testing strategy

### 8.1 Layers (mirrors plan §12.1)

| Layer | Tool | Required for |
|---|---|---|
| Unit | Vitest | all pure logic: camera math, LOD selection, tile keys, simplification, ops/undo, codec, journal replay, geometry |
| Property-based | Vitest + `fast-check` | geometry invariants (bbox contains all points, outline never self-inverts at sane widths), codec round-trip, journal replay idempotency |
| Type-level | `expectTypeOf` | public API shapes, branded-type misuse rejection |
| Golden image | Playwright + Chromium, perceptual diff | any change to rasterization, brushes, text, tile compositing, seams |
| Golden PDF | PDF rasterized at fixed DPI (e.g. `mutool`/`pdfium`) | print output, font embedding, page layout |
| Fuzz | Vitest + a mutating harness | the file parser (truncation, bit flips, bogus lengths, absurd counts) |
| Integration / e2e | Playwright | open → draw → undo → reload → state restored; import/export; multi-tab lock |
| Accessibility | `axe-core` in Playwright | UI routes and the color tray |
| Perf | Playwright + synthetic docs; nightly on device | budgets in plan §2.1 |

### 8.2 Test-writing rules

- Tests are **deterministic**: seeded PRNG, fake clock, no network, no `setTimeout` sleeps (use fake timers or awaited conditions).
- Tests assert **behavior**, not implementation details. Do not test private helpers through the public API if the helper is not behaviorally meaningful.
- One behavioral assertion per test where practical; a failing test must point at one broken behavior.
- Table-driven tests for math and codec cases; property tests for invariants; golden tests for pixels.
- **Golden images:** adding or updating a golden is a deliberate act. It requires a visual diff in the PR and a one-line justification. `--update-snapshots` in a PR without reviewing each image is a defect. Keep the golden set small (20–40 images) and stable.
- **Perceptual tolerance:** goldens compare with a small per-pixel threshold and a max-differing-pixels budget so cross-machine AA differences do not cause false failures. Never widen tolerance to hide a real regression; state the numeric change in the PR.
- **Flaky tests:** quarantine within 24 hours with an issue link; fix or delete. Playwright retries are for infrastructure only and must be labeled; retries must never mask a race.
- Test names must not use "should". `returns the ancestor tile when the ideal LOD is missing`.

### 8.3 Coverage gates

- **100% branch coverage** for: `src/camera/`, `src/scene/ops*`, `src/render/lod*`, `src/render/tile-key*`, `src/persist/format/**` (codec only), `src/shared/**`.
- **≥ 90% lines / ≥ 85% branches** for `src/**` overall.
- **Excluded from coverage** (covered by golden/e2e/perf instead, and must not be gamed): `src/ui/**`, `src/app/**`, `*.worker.ts` bootstrap, generated tables.
- Coverage is a floor, not a goal. Do not write assertion-free tests to raise numbers; reviewers reject coverage theater.
- Mutation testing (Stryker) runs on the 100%-branch modules quarterly; surviving mutants become tests.

---

## 9. Documentation obligations

Documentation is part of the product. An agent changing behavior without updating the matching doc is not done.

### 9.1 The doc set

| File | Contents | Update when |
|---|---|---|
| `README.md` | what it is, quickstart, supported devices | product surface changes |
| `docs/ARCHITECTURE.md` | living architecture: modules, data flow, boundaries, glossary | any module boundary, data-flow, or ownership change |
| `docs/RENDERING.md` | tile/LOD pipeline, invalidation, degradation ladder | raster/composite/LOD behavior changes |
| `docs/FORMAT.md` | **normative** byte layout, chunk types, CRC, versioning, migration rules | any format change (plus a version bump and migration test) |
| `docs/PERFORMANCE.md` | budgets, measurement method, device matrix, results history | every milestone and every perf-affecting PR |
| `docs/TESTING.md` | how to run each test layer, golden update policy, fixture generation | test infrastructure changes |
| `docs/TOOLING.md` | exact commands for Vite+, CI, and local setup | toolchain changes |
| `docs/DEVICES.md` | R1/R2 specs, known Safari quirks, manual checklist | new device findings |
| `docs/DESIGN.md` | gestures, tool behavior, palette rules (§7.6), UX decisions | UX behavior changes |
| `docs/adr/NNNN-*.md` | one decision each, immutable once accepted | any non-obvious decision |
| `docs/README.md` | index of the above with one-line descriptions | adding/removing a doc |

### 9.2 ADR rules

- Write an ADR **when the decision was not obvious** — choosing a data structure, a threading model, a serialization format, a third-party dependency, a public API shape, or a deliberate performance/quality trade-off.
- One decision per ADR. Template:

  ```markdown
  # NNNN — Title

  - Status: proposed | accepted | superseded by NNNN
  - Date: YYYY-MM-DD
  - Milestone: M2

  ## Context
  What forces are at play? What did we try or reject?
  ## Decision
  The choice, stated in one paragraph.
  ## Consequences
  What gets easier, what gets harder, what is now forbidden.
  ## Alternatives considered
  Each with the reason it lost.
  ## Revisit trigger
  The measurement or event that would reopen this.
  ```

- **Accepted ADRs are immutable.** To change a decision, write a new ADR that supersedes it and update the old one's `Status` line only. Never rewrite history.
- ADR numbers are sequential and never reused.

### 9.3 Documentation hygiene

- TSDoc on every exported symbol in a module's `index.ts`.
- Architecture docs describe **the code as it is**, not as it was planned. If you rename a module, the doc changes in the same PR.
- No dead links, no "TODO: document this". If it is worth building, it is worth one paragraph.
- Docs are reviewed like code: a reviewer must be able to follow the described flow in the actual source.
- Keep `docs/ARCHITECTURE.md` under ~400 lines. If it grows beyond that, split into topic docs and index them.

---

## 10. Performance rules (non-negotiable in review)

Derived from plan §4.2 and §10.4. Reviewers check these explicitly.

- **No rendering in input handlers.** Handlers append samples or update camera targets; drawing happens in the single rAF callback.
- **Exactly one rAF loop.** No nested rAF, no `setTimeout` animation, no library animation loop, no CSS transition that changes canvas geometry.
- **Committed geometry is never redrawn during pan/zoom.** Only cached tiles composite.
- **Every edit produces a dirty world bbox**; only intersecting tiles are invalidated and rasterization is queued with a time budget.
- **No synchronous I/O, decode, or parsing on the main thread.** Workers only; transferables for large buffers.
- **No allocation in hot loops.** Reuse vectors, arrays, tile keys, and draw lists. Profile allocations, not only time.
- **Cull before drawing.** Query the spatial index per tile/viewport; simplify geometry to the LOD tolerance.
- **Missing tiles never block:** composite the nearest ancestor LOD; never show a blank frame.
- **Idle means no frames.** rAF stops when nothing is dirty.
- Banned in the tile path: `shadowBlur`, `filter`, per-object `ctx.save/restore` in loops, string building per frame, `getImageData` in the frame loop, `Math.random`, and any DOM read (`offsetWidth`, `getBoundingClientRect`) during rendering.
- Every optimization PR states the measurement that motivated it and the measurement that proves it worked. "Feels faster" is not evidence.
- New features must declare their per-frame cost and get a HUD counter or a perf test.

**Budgets to protect** (plan §2.1): p95 ≤ 8 ms on R1 (120 Hz), ≤ 12 ms on R2; tile raster ≤ 4 ms/frame on R1; input-to-ink ≤ 2 frames; crisp within 250 ms of a zoom settling; open 100 MB < 750 ms and 500 MB < 1.5 s on R1; memory ≤ 400 MB for a 500 MB document.

---

## 11. Tooling — Vite+ and CI

This repo uses the **Vite+ toolchain** (Vite for dev/build, Vitest for tests, Oxlint for linting, Oxfmt for formatting, Rolldown-based production builds, driven by the unified `vp` CLI).

- Exact package names, flags, and scripts are authoritative only in `package.json` and `docs/TOOLING.md`. Verify with `vp --help` when you scaffold (M0-1) and record what you find — do not guess commands in a PR.
- **Never run a separate/global linter or formatter** against this repo. One source of truth; mixed formatters produce churn.
- Formatting is not a review topic. Run the formatter; do not hand-align code; do not reformat files you did not otherwise touch.
- Lint suppressions (`// oxlint-disable-next-line <rule>`) require a reason on the same line and are capped at 3 per file. Config-level rule disabling requires an ADR.
- Pre-commit (fast): format check on staged files, lint staged files, typecheck (incremental).
- CI (blocking): typecheck → lint → format check → unit + property + type tests → coverage gates → size check → dependency-cycle check → unused-code check (`knip`) → build → Playwright e2e + golden + a11y → bundle budget → license allowlist.
- Nightly/on-device: perf benchmarks on R1/R2 with results appended to `docs/PERFORMANCE.md`.
- **CI must be green to merge.** Do not disable a check to land a feature; fix the check or open an ADR to change it.
- Build/test artifacts are never committed. Fixtures are generated by scripts in `bench/` and `scripts/` with a recorded seed.

### 11.1 Package scripts (expected shape)

```
dev          start the app with HMR
build        production build (Rolldown via Vite)
preview      serve the production build
test         unit + property + type tests (Vitest)
test:watch   Vitest in watch mode (your default while working)
test:e2e     Playwright integration + golden + a11y
test:fuzz    fuzz harness with a time/iteration budget
test:perf    perf scenarios against a generated document
check        typecheck + lint + format check + size + deps + knip
bench        generate synthetic documents and run scenarios
```

Any command you add must be documented in `docs/TOOLING.md` and scripted (no undocumented one-off invocations).

---

## 12. Dependencies

- Adding a dependency requires: an ADR (why, alternatives, size), a bundle-size measurement, a license check, and confirmation it works in **Safari on iPadOS** (the primary platform).
- Prefer small, focused, tree-shakeable packages. No dependency that pulls in a framework we do not use.
- Pin exact versions in lockfile; do not add a dependency for something the platform already provides (e.g. a debounce util).
- Dev dependencies are fine if they improve correctness (fuzzing, mutation testing, a11y).
- Audit quarterly: remove unused dependencies (`knip`), check for unmaintained packages, review advisories.
- Licensing allowlist: MIT, ISC, BSD-2/3, Apache-2.0, OFL (fonts). Everything else needs explicit human approval.

---

## 13. Bundle budgets

| Bundle | Budget (gzip) |
|---|---|
| Initial main JS (app shell + UI) | ≤ 200 KB |
| Renderer module (lazy) | ≤ 150 KB |
| Each worker bundle | ≤ 100 KB |
| Fonts (all bundled faces, total) | ≤ 400 KB (woff2, subset to used ranges) |
| WASM (only if an ADR approves it) | ≤ 500 KB, loaded lazily |
| Total initial payload | ≤ 600 KB |

Exceeding a budget fails CI unless the PR includes an ADR-level justification and a plan to reduce it. The app must remain usable on a slow network; it is a PWA that must cold-start offline after first install.

---

## 14. Security and privacy

- No `eval`, `new Function`, `innerHTML` with untrusted data, or dynamic script loading. CSP is restrictive; adding a source requires an ADR.
- Treat every imported file as hostile: fuzz the parser, validate lengths before allocating, cap counts, verify checksums, and fail closed with a typed error.
- The app is local-first with **no accounts and no sync** (decided). Do not add network calls without an ADR and explicit user consent.
- Telemetry is opt-in, aggregated, and free of document content, filenames, and identifiers.
- Do not log user content. Do not persist anything outside the document store and tool settings.
- Report a security concern to the maintainer instead of opening a public issue with exploit details.

---

## 15. Accessibility

- Every interactive element is a real button/input with a name; no `<div onclick>`.
- Minimum touch target **48×48 pt**; visible focus ring; keyboard path for every action.
- Never convey state by color alone (plan §7.6: selected swatch = ring **plus** checkmark).
- Respect `prefers-reduced-motion`; no essential information in animation.
- `axe-core` runs in CI on UI routes; a new violation is a failing test.

---

## 16. Forbidden patterns (quick list)

| Forbidden | Use instead |
|---|---|
| `any`, `@ts-ignore`, `as unknown as T` | `unknown` + validator, generics, branded types |
| `catch {}` / swallowed errors | typed `Result`, logged error with context |
| `console.log` in `src/` | injected `Logger` |
| `Math.random()` in render/model paths | seeded PRNG stored on the object |
| `Date.now()` in logic | injected `Clock` |
| `setTimeout`-driven animation | the single rAF loop |
| Rendering inside pointer handlers | update state; draw in rAF |
| Deep cross-module imports | module `index.ts` public API |
| Framework reactivity owning scene state | `SceneStore` + read-only projections |
| `getBoundingClientRect`/layout reads in the frame loop | measure outside the loop, cache |
| `shadowBlur`, `filter`, `globalAlpha` per object in tiles | batch state, composite per layer/tile |
| Backfilling tests after a feature | TDD (§2.2) |
| `--update-snapshots` without reviewing the diff | explicit golden review |
| Commented-out code, dead exports, unused deps | delete it; git remembers |
| `TODO` without owner/issue/date | `// TODO(owner, #123, 2025-11): ...` |
| Disabling a CI check to land | fix it or change the rule via ADR |

---

## 17. When to stop and ask a human

Ask before doing any of the following. Do not guess and do not "just try it".

1. Adding or removing a dependency.
2. Changing a public module API or a module boundary.
3. Changing the file format, its version, or its migration rules.
4. Changing a performance budget or accepting a regression.
5. Changing the palette values, gesture behavior, or tool UX described in the plan.
6. Anything touching the "Decided" list in plan §14.2 (sync, rotation, third-party import, device tiers).
7. Deleting or substantially rewriting an architecture doc or an accepted ADR.
8. Adding a feature that is not in the current milestone (log it; do not build it).
9. Anything that touches user data migration or recovery.

When you ask, state: the decision, the options, your recommendation, and what it costs. Then stop and wait.

---

## 18. Reviewer checklist

A reviewer (human or agent) verifies, in this order:

1. Does a test exist that failed before this change? Does it express the behavior, not the implementation?
2. Types: any `any`, casts, non-null assertions, weakened config?
3. Size limits and module boundaries respected; no cycles; public surface small.
4. Hot-path rules honored (no allocations, no work in handlers, one rAF, culling, no banned canvas APIs).
5. Errors: typed, user-actionable, nothing swallowed; worker boundary validated.
6. Determinism: seeded PRNG, injected clock, no locale dependence.
7. Docs updated; ADR written if the decision was non-obvious; `FORMAT.md` updated for format changes.
8. Perf evidence attached for `render/`, `persist/`, `input/` changes; budgets still met.
9. Golden images reviewed individually, not bulk-accepted.
10. Diff is minimal and focused; no unrelated reformatting; commit messages follow convention.

If any item fails, request changes. "It works" is not a review outcome.

---

## 19. Glossary

Maintained in `docs/ARCHITECTURE.md`. Short version for this file:

- **World units** — document coordinate space (1 unit ≈ 1 pt at 100%).
- **LOD** — level of detail; a power-of-two tile resolution level.
- **Tile** — 512×512 device-pixel cached render of a world-aligned region.
- **Dirty bbox** — world-space rectangle invalidated by an edit; source of tile invalidation.
- **Bucket** — fixed world cell grouping objects for storage and lazy loading.
- **SoA** — struct of arrays; geometry stored as parallel `Float32Array`s.
- **LSN** — log sequence number; monotonic id for journal records.
- **Checkpoint** — compacted rewrite of the document that truncates the journal.
- **R1 / R2** — reference iPads: M1/M2 Pro at 120 Hz; M1 Air at 60 Hz.
- **Golden test** — pixel/PDF comparison against a reviewed reference artifact.
