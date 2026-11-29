# Architecture

**This document describes the code as it exists today.** It covers M0-1 (the
scaffold) only. Modules listed in the plan's map (§4.1) but not described here do
not exist yet. If this doc and the source disagree, the doc is wrong.

## Status: M0 — spike and validate

The repository contains the toolchain, two pure modules with tests, and a boot
page that measures the display refresh rate. There is no renderer, no canvas, no
scene model, and no persistence. Those arrive in M1 (canvas) and M2 (scene).

## What runs today

```
index.html
  └─ src/app/main.ts        composition root: mounts the shell, samples rAF
       └─ src/perf/         refresh-rate detection + frame budget
```

`src/app/main.ts` is a thin bootstrap. It renders a heading and a live
"measured refresh rate" readout, then stops. It is the only file allowed to
import across module boundaries freely — nothing may import `app` (AGENTS.md §7).

## Modules

### `src/camera/` — pure transforms

`transform.ts` holds `CameraState`, `worldToScreen`, `screenToWorld`, and
`clampZoom`. Two properties are load-bearing:

- **No rotation term.** The transform is translate + uniform scale only (plan
  A10). There is no place in the type for an angle to hide.
- **`dpr` does not appear in the projection.** `worldToScreen` returns CSS
  pixels; device-pixel density is applied once at composite time. This is why the
  highlighted test — a 1-unit line near `(1e6, 1e6)` at 256× stays 256 px wide —
  passes without any special-casing (plan §5.1).

Zoom is clamped to `[0.02, 256]` per plan A5. A non-finite zoom returns `1`
rather than propagating `NaN`, because a `NaN` camera matrix blanks the canvas
silently.

### `src/perf/` — instrumentation

`refresh-rate.ts` implements plan §2.2: measure the display cadence, never
hard-code 16.6 ms. `detectRefreshRate` takes rAF timestamps, uses the **median**
positive delta so one dropped frame or long task cannot skew the estimate, and
snaps to a canonical rate (24/30/48/60/90/120/144/240) within 10% tolerance. A
60 Hz panel measured at 59.7 Hz reports 60, so budgets and telemetry stay stable
across runs. Measurements outside 20–240 Hz are treated as stalls and return
`undefined`.

`frameBudgetMs(hz)` returns `1000 / hz`: 8.33 ms at 120 Hz, 16.67 ms at 60 Hz.

This module imports nothing. `src/app/main.ts` samples 30 frames at boot and
writes the result into the DOM.

## Dependency direction

```
app    → perf, camera
camera → (leaf)
perf   → (leaf)
```

The plan's full graph (AGENTS.md §7) applies once the modules exist. No cycles;
cross-module imports go through each module's `index.ts`.

## Glossary

| Term | Meaning |
|---|---|
| **World units** | Document space; 1 unit ≈ 1 pt at 100% zoom. |
| **LOD** | Level of detail; a power-of-two tile resolution level. |
| **Tile** | 512×512 device-pixel cached render of a world-aligned region. |
| **Dirty bbox** | World rect invalidated by an edit; source of tile invalidation. |
| **Bucket** | Fixed world cell grouping objects for storage and lazy loading. |
| **SoA** | Struct of arrays; geometry as parallel `Float32Array`s. |
| **LSN** | Log sequence number; monotonic id for journal records. |
| **Checkpoint** | Compacted rewrite of the document that truncates the journal. |
| **R1 / R2** | Reference iPads: M1/M2 Pro at 120 Hz; M1 Air at 60 Hz. |
| **Golden test** | Pixel/PDF comparison against a reviewed reference artifact. |
| **dpr** | Device pixel ratio. |

## Testing today

- **Unit** (`vite-plus/test`): `src/camera/transform.test.ts`,
  `src/perf/refresh-rate.test.ts` — 21 tests, `node` environment, no DOM.
- **e2e** (Playwright, Chromium): `tests/e2e/smoke.spec.ts` — the shell renders,
  the refresh readout resolves to a number, and boot logs no console errors.

No golden-image, fuzz, or perf harness exists yet. See `docs/TOOLING.md` for the
commands and the list of deliberate gaps.
