# Documentation index

| Document | What it covers | Status |
|---|---|---|
| [ARCHITECTURE.md](ARCHITECTURE.md) | What the code does today: modules, data flow, dependency direction, glossary. | current (M2 drawing + M4 persistence) |
| [RENDERING.md](RENDERING.md) | Tile/LOD pipeline, cache, compositing, raster budget, scene rasterization, invalidation, overlay, and what is not built yet. | current (M2) |
| [FORMAT.md](FORMAT.md) | **Normative** `.srfn` byte layout: header, footer, manifest, bucket chunks, journal framing, checksums, versioning. | current (M4, format v2) |
| [TOOLING.md](TOOLING.md) | Verified commands for this checkout, toolchain versions, devcontainer, known gaps. | current (M0-1) |
| [spikes.md](spikes.md) | M0 device-spike harnesses, why the recorded results are invalid, and what must be re-run. | **failed — M0-9 open** |
| [adr/](adr/) | One decision per file; immutable once accepted. ADR 0010 records the print-gamut check; ADR 0011 the bulk-clear cache flush; ADR 0012 deep zoom and origin-relative geometry; ADR 0013 opacity following the preset; ADR 0014 the destructive action behind the triple-tap; ADR 0012 the OpenCode devcontainer CLI. | current |
| [../README.md](../README.md) | What the app is, quickstart, and the performance HUD (URL param and triple-tap). | current |
| [../.devcontainer/README.md](../.devcontainer/README.md) | Devcontainer usage, OpenCode setup, and host connection instructions. | current (M1) |
| [../AGENTS.md](../AGENTS.md) | Engineering rules for anyone changing this repo. | normative |
| [../IMPLEMENTATION_PLAN.md](../IMPLEMENTATION_PLAN.md) | Product scope, budgets, milestones. | normative |

Planned, not yet written: `PERFORMANCE.md` (needs real device numbers),
`TESTING.md`, `DEVICES.md`, `DESIGN.md`.
