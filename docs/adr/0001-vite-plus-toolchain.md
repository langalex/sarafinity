# 0001 — Use the `vite-plus` package as the single toolchain entry point

- Status: accepted
- Date: 2026-11-29
- Milestone: M0

## Context

AGENTS.md §11 mandates the Vite+ toolchain ("driven by the unified `vp` CLI")
but also requires that package names and flags be **verified**, not guessed.
Verification surfaced a trap:

- `npm install vp` installs a 1.0.3 redirect stub whose only purpose is to point
  at `viteplus.dev`. It ships no CLI.
- The actual package is **`vite-plus`** (1.8.0), which provides the `vp`, `vpr`,
  and `vpx` binaries.
- `vite-plus` declares Vite, Vitest, Oxlint, Oxfmt, Rolldown, and tsrs as direct
  dependencies, with exact pins. Installing it pulls the whole toolchain at
  versions the vendor tested together.
- Node engine requirement is `^22.18.0 || ^24.11.0 || >=26.0.0`.

The alternative was to install each tool separately (`vite`, `vitest`, `oxlint`,
`oxfmt`) and lose the unified `vp check`, which runs format + lint + typecheck in
one pass.

## Decision

Install `vite-plus` as the **only** toolchain dev dependency and drive everything
through `vp`. Configuration lives in a single root `vite.config.ts` using the
`lint`, `fmt`, `test`, and `check` blocks. Do not add `vitest.config.ts`,
`.oxlintrc.json`, or `.oxfmtrc.json` — Vite+ disables nested lint/format configs,
so such files would be silently ignored.

Vitest APIs are imported from `vite-plus/test`, not `vitest`.

## Consequences

**Easier:** one dependency to pin, one command for all static checks, guaranteed
version compatibility, no config-file sprawl.

**Harder:** the toolchain versions are the vendor's, not ours — we cannot bump
Vitest alone. `vite-plus` pins exact versions internally (`oxlint =1.94.0`,
`oxfmt =0.79.0`), so an override is unsupported.

**Forbidden:** adding a second, differently-configured formatter or linter;
committing `vitest.config.ts` or standalone Oxlint/Oxfmt configs.

**Gap this created:** the v8 coverage provider is **not** bundled. Coverage gates
(AGENTS.md §8.3) are therefore unimplemented and need their own dependency ADR.

## Alternatives considered

| Alternative | Why it lost |
|---|---|
| Install `vite` + `vitest` + `oxlint` + `oxfmt` separately | Loses `vp check`; four version pins to reconcile by hand. |
| `npm install vp` (the obvious reading of "the `vp` CLI") | It is a redirect stub with no binary. |
| Keep Vitest's own config file | Vite+ ignores nested configs; a file that appears to configure things but does not is worse than no file. |

## Revisit trigger

- `vite-plus` stops bundling a tool we depend on and cannot be worked around.
- We need a Vitest/Oxlint version the bundled pin forbids.
- A toolchain switch is proposed for another reason (then supersede this ADR).
