# Tooling

Exact, **verified** commands for this checkout. Every command below was run in
this repository while scaffolding M0-1; nothing here is transcribed from
upstream documentation. Re-verify with `vp --help` before relying on a flag that
is not listed.

## The Vite+ CLI

`vp` is **not** a standalone npm package. `npm install vp` installs a redirect
stub ("Redirect to https://viteplus.dev"). The real package is **`vite-plus`**,
which ships the `vp`, `vpr`, and `vpx` binaries and bundles the rest of the
toolchain as direct dependencies — you do not install Vite, Vitest, Oxlint, or
Oxfmt separately.

```bash
npm install --save-exact --save-dev vite-plus@1.8.0
npx vp --version   # → vp v1.8.0
```

### Toolchain versions (from `vp toolchain`)

| Tool | Version | Role |
|---|---|---|
| `vite-plus` | 1.8.0 | the `vp` CLI |
| `vite` | 8.3.8 (bundled by `@voidzero-dev/vite-plus-core` 8.3.8001) | dev server, build |
| `rolldown` | 1.2.19 | production bundler |
| `vitest` | 5.1.1 | unit, property, type tests |
| `oxlint` | 1.94.0 | lint |
| `oxfmt` | 0.79.0 | format |
| `tsrs` | 7.1.0-beta.tsrs4 | type checking inside `vp check` |

Node requirement: `^22.18.0 || ^24.11.0 || >=26.0.0`. This checkout was verified
on Node 26.13.1 / npm 12.2.3.

## Configuration lives in one file

All configuration is in the root `vite.config.ts`, in Vite+ blocks:
`lint`, `fmt`, `test`, `check`, plus ordinary `plugins`. **Do not add**
`vitest.config.ts`, `.oxlintrc.json`, or `.oxfmtrc.json` — Vite+ disables nested
lint/format configs, so those files would be silently ignored and misleading.

## Commands

All scripts are defined in `package.json`; run them with `npm run <name>` or call
`vp` directly.

| Task | Command | Notes |
|---|---|---|
| Dev server | `vp dev --port 5173` | `--port` verified. |
| Production build | `vp build` | Rolldown. Output in `dist/`. |
| Preview build | `vp preview` | |
| Unit tests | `vp test run` | `vp test` also runs once; `vp test watch` for watch mode. |
| Test with coverage | `vp test run --coverage` | **Not wired yet** — see "Known gaps". |
| Format + lint + typecheck | `vp check` | One command, all three. |
| Autofix format and safe lint | `vp check --fix` | |
| Lint only | `vp lint [paths]` | Oxlint. |
| Format only | `vp fmt [paths]` | Oxfmt. |
| Typecheck only | `vp check --no-fmt --no-lint` | Requires `lint.options.typeAware` and `typeCheck`. |
| Rename a file safely | `npx vp exec ...` | Runs a binary from `node_modules/.bin`. |

`vp check` stops before lint and typecheck if formatting fails. Use
`--continue-on-error` to report everything in one pass.

`vp check` flags go **before** file paths. Arguments after the first path are
forwarded to the format and lint tools instead.

## Importing Vitest

Vitest APIs come from `vite-plus/test`, not from `vitest`:

```ts
import { describe, expect, it } from 'vite-plus/test';
```

## Single source of truth for formatting

Do not run a globally installed linter or formatter against this repository. One
formatter, one config, no churn. Run `vp check --fix` and commit the result.

## Bundled dependency decisions (M0-1)

These are mandated by the plan (§3, §13 M0-1) rather than chosen here, so they
carry no ADR:

| Package | Version | Why |
|---|---|---|
| `svelte` | 5.59.2 | plan §3: chrome only, never scene state. |
| `@sveltejs/vite-plugin-svelte` | 7.3.2 | Svelte compile for Vite 8. |
| `@playwright/test` | 1.65.1 | plan §12.1 integration, golden, a11y. |
| `@types/node` | 26.6.11 | `playwright.config.ts` reads `process.env`; type-only, zero bundle cost. |

`@types/node` was added with explicit approval (AGENTS.md §17). Note that
`exactOptionalPropertyTypes` is enabled, so an optional config property cannot be
set to `undefined` explicitly — Playwright's `workers` uses a conditional spread
instead of `workers: undefined`.

Adding anything beyond this list requires an ADR (AGENTS.md §12).

## Known gaps (M0-1)

These are deliberate omissions, not oversights:

- **Coverage gates (AGENTS.md §8.3) are not configured.** The Vitest v8 provider
  ships as `@vitest/coverage-v8`, a separate package that `vite-plus` does not
  bundle. Adding it needs an ADR under AGENTS.md §12/§17. Until then
  `vp test run --coverage` fails with `ERR_MODULE_NOT_FOUND`.
- **Dependency-cycle check and `knip` unused-code check** (§7, §11) are not
  wired; both are separate tooling decisions.
- **Bundle-budget assertion** is not automated. The current build is ~1 KB gzip
  against a 200 KB budget, so there is nothing to enforce yet; the gate lands
  when the renderer does.

## CI (M0-1)

`.github/workflows/ci.yml` has three jobs:

| Job | Steps |
|---|---|
| `check` | `npx vp check` (format + lint + typecheck) |
| `unit` | `npx vp test run` |
| `e2e` | `npx vp build`, then `npx playwright test` with a cached browser download |

Runner is `ubuntu-latest`, Node 26, `npm ci`. The Playwright report is uploaded
as an artifact on failure. Golden-image and a11y suites are not present yet —
they arrive with the renderer in M1/M2.
