# M0 — Device spike results

**Status: FAILED — the recorded numbers are measurement artifacts, not device
data. M0-9 is open and M1 proceeded on an assumption, not on evidence.**

The "add measurements" commit (`e0b0e13`) filled this table on 2026-11-29. Those
values were later checked against the harness source and by running the pages,
and they do not measure what the table claims:

| Spike | Recorded | What it actually measures |
|---|---|---|
| M0-3 composite | p50/p95 17 ms | **rAF cadence, not composite cost.** The metric is `timestampMs - lastTimestamp`. Running the page with 4 tiles and with 20 tiles both report 16.70 ms; only at 64 tiles does a frame drop. It cannot distinguish any workload. |
| M0-2 raster | 17 ms (over budget) | **A single pathological tile.** `buildStroke` confines all strokes to `areaPx = 512`, so "2000 strokes + 200 texts" is one 512² fill. Measured scaling: 100 strokes → 1.10 ms, 500 → 5.30 ms, 2000 → 16.62 ms. Linear in object count confirms a single-tile fill. Real tiles draw only intersecting objects. |
| M0-6 pencil | 17 ms; pressure 0.5 | **`0.5` is the fallback for `pressure <= 0`** (`spikes/pencil/main.ts`), i.e. "no pressure was reported". Only `pointerdown` is counted, so ~1 coalesced event/frame is expected and the metric cannot support a latency claim. |
| M0-4 OPFS | "unavailable" | **The guard checks the wrong global.** `typeof FileSystemSyncAccessHandle` is tested on the main thread (`spikes/opfs/main.ts`), but the handle only exists in a worker, which then throws. |
| every R2 row | — | Never populated. |

The tell is that "17 ms" appears in every row: that is one 60 Hz frame period,
not a measurement.

## What this means for M1

M1 was built **on the assumption that the plan §2.1 budgets hold**. Concretely,
we assume a 512² tile of realistic density rasterizes within 4 ms on R1, and that
Canvas2D can composite a screenful of tiles inside 8.3 ms. Neither is measured.

Consequences to carry forward:

- M1's exit criterion ("≤8.3 ms p95 pan/zoom with 10k objects") **cannot be
  claimed** until the harnesses are fixed and re-run on hardware.
- Do not open the plan §5.7 WebGL escape hatch on the strength of the old
  numbers — they would have justified it for the wrong reason.
- Do not treat M0-9 as passed. It is an open risk, tracked here.

## Fixes needed before a re-run

1. **Composite:** time `performance.now()` around the `drawImage` loop; the loop's
   own elapsed time is the composite cost. Report it separately from frame time.
2. **Raster:** parameterise the document area so the spike reports both a
   per-tile cost at realistic density and an explicitly-labelled worst case.
   State the object count per tile in the output.
3. **Pencil:** omit the pressure row when no sample reported pressure > 0; count
   coalesced samples across the whole stroke, not just `pointerdown`.
4. **OPFS:** move the `FileSystemSyncAccessHandle` check into the worker that
   uses it, and report the typed worker error rather than a main-thread guess.

Then re-run on both R1 and R2 via `npm run spikes:https` and replace the table.

## How to run

```bash
./scripts/gen-dev-cert.sh      # once: self-signed cert for the LAN address
npm run spikes:https           # serves https://<lan-ip>:5174
```

Then open **`https://<lan-ip>:5174/spikes/`** on the iPad — not `localhost`.
OPFS, Web Share and the memory spike need a secure context, and a LAN address
over plain HTTP is not one. Safari will warn about the self-signed certificate;
accept it once for this address.

Each page has a **“Copy results as CSV”** button. Paste the row into the table
below with the device column filled in.

Every page takes URL parameters so a run is reproducible from the address bar —
the seed is shown in the results, and the same seed regenerates identical
geometry on the other device. That is what makes an R1/R2 comparison valid.

## Results

Reference devices (plan §2.1): **R1** = M1/M2 iPad Pro, 120 Hz; **R2** = M1 iPad
Air, 60 Hz.

| Spike | Metric | Budget | R1 | R2 | Notes |
|---|---|---|---|---|---|
| M0-2 raster | p50 / p95 raster ms, 2k strokes + 200 text | ≤ 4 ms (R1), ≤ 6 ms (R2) | — | — | |
| M0-2 raster | per-stroke cost | — | — | — | |
| M0-3 composite | detected refresh rate | 120 / 60 Hz | — | — | must match device |
| M0-3 composite | p50 / p95 frame ms, 20 tiles | ≤ 8.3 / 16.6 ms | — | — | |
| M0-3 composite | dropped frames | 0 | — | — | |
| M0-4 OPFS | append throughput | — | — | — | MB/s |
| M0-4 OPFS | random 64 KB read p50 / p95 | governs §9.3 open budget | — | — | |
| M0-4 OPFS | `storage.persist()` result | `true` | — | — | |
| M0-5 import | 200 MB File → OPFS throughput | — | — | — | |
| M0-5 import | peak heap during import | — | — | — | Chromium only |
| M0-5 export | share-sheet works for large file | yes | — | — | risk R9 |
| M0-6 pencil | input-to-ink mean / p95 | ≤ 2 frames | — | — | |
| M0-6 pencil | coalesced events per frame | higher is better | — | — | |
| M0-6 pencil | pressure range reported | 0–1 | — | — | |
| M0-7 memory | tab dies at | > 400 MB working set | — | — | expect a crash |
| M0-7 memory | failure mode | — | — | — | clean error vs hard kill |
| M0-8 print | share sheet → AirPrint works | yes | — | — | risk R15 |
| M0-8 print | `window.print()` usable | — | — | — | suspected no |
| M0-8 print | output is vector-crisp | yes | — | — | |

## What each spike actually measures

| # | Page | Measures |
|---|---|---|
| M0-2 | `spikes/raster/` | Fills N variable-width stroke **outlines** (not rectangles) plus M `fillText` blocks into a 512² tile. Includes a `getImageData` fence so the GPU cannot defer the work. |
| M0-3 | `spikes/composite/` | Composites N resident `ImageBitmap` tiles while panning; reports frame p50/p95 and the refresh rate detected by the real `src/perf` module. |
| M0-4 | `spikes/opfs/` | Worker `FileSystemSyncAccessHandle` append throughput and random `read({at})` latency. Sync handles are worker-only on Safari, so it runs in `spikes/worker/opfs-probe.worker.ts`. |
| M0-5 | `spikes/import/` | Streams a chosen `File` into OPFS in slices (never whole-file in memory); times it; tests the share sheet for export. |
| M0-6 | `spikes/pencil/` | Input-to-ink from `pointerdown` to the first frame that draws, using the coalesced-events-in-rAF discipline M2 will adopt. Reports after 5 s of drawing. |
| M0-7 | `spikes/memory/` | Allocates 512² `ImageBitmap`s until the tab dies, recording progress to `localStorage` before each step so the ceiling survives the crash. |
| M0-8 | `spikes/print/` | Generates a small **vector** A4 PDF (paths + text, no raster) and tests share sheet → AirPrint versus `window.print()`. |

## Known limitations of these harnesses

- **M0-2 excludes the spatial-index query.** It measures raster cost only; the
  rbush query is M1's to measure. Treat the number as a floor, not the full
  per-tile cost.
- **M0-3 is not the real scheduler.** It uses a local rAF loop, not the M1
  single-rAF scheduler with `RequestFrame()` wake discipline. It measures blit
  cost, not scheduling correctness.
- **M0-8 uses standard-14 Helvetica, not an embedded font subset.** That is
  enough to prove text reaches the PDF renderer as text rather than pixels, but
  M5 must embed real subsets (plan §9.9).
- **The PDF writer in `spikes/lib/pdf.ts` is a probe, not a library.** It is
  covered by unit tests in `src/perf/pdf-probe.test.ts` (header, xref offsets,
  stream length, escaping, vector-vs-raster), because a malformed PDF would make
  the M0-8 result meaningless.
- **Spikes are excluded from the app bundle** but are built by `vp build` so they
  can be served. Delete `spikes/` when M0 closes (AGENTS.md §2.2).

## Plan changes needed

_To be filled in after the runs._ If a budget in plan §2.1 is unreachable on R1
or R2, record it here and open an ADR — the plan says degrade quality, never
frame rate.
