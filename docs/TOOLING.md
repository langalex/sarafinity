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

| Tool        | Version                                                    | Role                            |
| ----------- | ---------------------------------------------------------- | ------------------------------- |
| `vite-plus` | 1.8.0                                                      | the `vp` CLI                    |
| `vite`      | 8.3.8 (bundled by `@voidzero-dev/vite-plus-core` 8.3.8001) | dev server, build               |
| `rolldown`  | 1.2.19                                                     | production bundler              |
| `vitest`    | 5.1.1                                                      | unit, property, type tests      |
| `oxlint`    | 1.94.0                                                     | lint                            |
| `oxfmt`     | 0.79.0                                                     | format                          |
| `tsrs`      | 7.1.0-beta.tsrs4                                           | type checking inside `vp check` |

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

| Task                         | Command                       | Notes                                                     |
| ---------------------------- | ----------------------------- | --------------------------------------------------------- |
| Dev server                   | `vp dev --port 5173`          | `--port` verified.                                        |
| Production build             | `vp build`                    | Rolldown. Output in `dist/`.                              |
| Preview build                | `vp preview`                  |                                                           |
| Unit tests                   | `vp test run`                 | `vp test` also runs once; `vp test watch` for watch mode. |
| Test with coverage           | `vp test run --coverage`      | **Not wired yet** — see "Known gaps".                     |
| Format + lint + typecheck    | `vp check`                    | One command, all three.                                   |
| Autofix format and safe lint | `vp check --fix`              |                                                           |
| Lint only                    | `vp lint [paths]`             | Oxlint.                                                   |
| Format only                  | `vp fmt [paths]`              | Oxfmt.                                                    |
| Typecheck only               | `vp check --no-fmt --no-lint` | Requires `lint.options.typeAware` and `typeCheck`.        |
| Rename a file safely         | `npx vp exec ...`             | Runs a binary from `node_modules/.bin`.                   |

`vp check` stops before lint and typecheck if formatting fails. Use
`--continue-on-error` to report everything in one pass.

`vp check` flags go **before** file paths. Arguments after the first path are
forwarded to the format and lint tools instead.

## Importing Vitest

Vitest APIs come from `vite-plus/test`, not from `vitest`:

```ts
import { describe, expect, it } from "vite-plus/test";
```

## Single source of truth for formatting

Do not run a globally installed linter or formatter against this repository. One
formatter, one config, no churn. Run `vp check --fix` and commit the result.

## Git hooks

`.githooks/pre-commit` runs `vp check --fix` on the files staged for the commit,
re-stages anything the fixer changed, and aborts the commit if `vp check` still
reports an error (for example a type error it cannot fix). Only staged files are
checked, so the hook stays fast; CI runs the full-project `npx vp check`.

The hook is enabled by `core.hooksPath`, which `npm install` sets through the
`prepare` script. The devcontainer also runs `npm run hooks:install` as its
`postCreateCommand`, so a container whose `node_modules` already existed still
picks up the hook. If `prepare` did not run (for example a pre-existing
checkout), enable it once with:

```bash
npm run hooks:install   # git config core.hooksPath .githooks
```

Bypass the hook for a deliberate work-in-progress commit with
`git commit --no-verify`. The hook is skipped automatically while a merge,
rebase, cherry-pick, or revert is in progress, because auto-fixing would rewrite
a staged result that is still being resolved.

One tradeoff: the hook re-stages a whole file after fixing it, so any unstaged
hunks in that file become staged. Commit partial work with `--no-verify` when
that matters.

## Bundled dependency decisions (M0-1)

These are mandated by the plan (§3, §13 M0-1) rather than chosen here, so they
carry no ADR:

| Package                        | Version | Why                                                                                           |
| ------------------------------ | ------- | --------------------------------------------------------------------------------------------- |
| `svelte`                       | 5.59.2  | plan §3: chrome only, never scene state.                                                      |
| `@sveltejs/vite-plugin-svelte` | 7.3.2   | Svelte compile for Vite 8.                                                                    |
| `@playwright/test`             | 1.65.1  | plan §12.1 integration, golden, a11y.                                                         |
| `@types/node`                  | 26.6.11 | `playwright.config.ts` reads `process.env`; type-only, zero bundle cost.                      |
| `rbush`                        | 4.0.1   | Plan §6.3 spatial index. Runtime dep, MIT, one transitive (`quickselect`, ISC). See ADR 0016. |
| `@types/rbush`                 | 4.0.0   | Types for the above; dev-only.                                                                |
| `fast-check`                   | 4.5.0   | Plan §12.1 property tests. Dev-only, zero bundle cost. See ADR 0016.                          |

`rbush`, `@types/rbush`, and `fast-check` were added with explicit approval
(AGENTS.md §12/§17) and recorded in ADR 0016.

`@types/node` was added with explicit approval (AGENTS.md §17). Note that
`exactOptionalPropertyTypes` is enabled, so an optional config property cannot be
set to `undefined` explicitly — Playwright's `workers` uses a conditional spread
instead of `workers: undefined`.

Adding anything beyond this list requires an ADR (AGENTS.md §12).

## Devcontainer

`.devcontainer/` provides Node 26, two global CLIs, and a Playwright-ready
browser, installed by `onCreateCommand` and pinned in their setup scripts:

| Tool                | Package                            | Version | Script                |
| ------------------- | ---------------------------------- | ------- | --------------------- |
| Paseo daemon        | `@getpaseo/cli`                    | 0.18.1  | `setup-paseo.sh`      |
| OpenCode            | `@opencode/cli`                    | 2.4.5   | `setup-opencode.sh`   |
| Playwright Chromium | `@playwright/test` (devDependency) | 1.65.1  | `setup-playwright.sh` |

`opencode` is on `PATH` inside the container after creation. Create it once with
`devcontainer up --workspace-folder .`, then run `opencode auth login` to
connect a provider — credentials stay in the container's
`~/.local/share/opencode/auth.json`. Paseo's `opencode` provider launches the
same binary from the daemon's `PATH`; `paseo provider diagnostic opencode`
shows what it resolved.

Two container ports are published to host loopback by `runArgs` in
`devcontainer.json`: the Paseo daemon at `127.0.0.1:6768` (container `6767`) and
the app's dev server at `127.0.0.1:5175` (container `5175`). Run the dev server
on the published port from inside the container:

```bash
vp dev --port 5175 --strictPort    # → http://localhost:5175 on the host
```

`--strictPort` is deliberate: without it Vite moves to the next free port when
5175 is taken, and the publish then points at nothing. Host registration for the
daemon and the full port story: `.devcontainer/README.md`.

`setup-playwright.sh` installs Chromium **and** the system libraries it links
against. The browser download alone is not enough — the Node image lacks
`libnspr4`, `libnss3`, `libgbm` and others, so Chromium exits with 127 and every
e2e test fails in milliseconds before its body runs. The script runs `npm ci`
when `node_modules` is absent, refreshes the apt index, then runs
`playwright install --with-deps chromium`.

## OpenCode settings in this repo

The committed `opencode.json` at the repository root is team configuration for
OpenCode in this checkout:

```json
{
  "$schema": "https://opencode.ai/config.json",
  "formatter": false,
  "share": "disabled",
  "autoupdate": false,
  "model": "tensorx/deepseek/deepseek-v4.1-flash-1017",
  "policies": [
    { "action": "provider.use", "resource": "*", "effect": "deny" },
    { "action": "provider.use", "resource": "tensorx", "effect": "allow" }
  ],
  "providers": {
    "tensorx": {
      "package": "aisdk:@ai-sdk/openai-compatible",
      "name": "TensorX",
      "settings": {
        "baseURL": "https://api.tensorx.ai/v1",
        "apiKey": "{file:~/.opencode/tensorx.key}"
      },
      "models": {
        "z-ai/glm-5.3": {
          "name": "GLM 5.3",
          "variants": [
            { "id": "default", "settings": {} },
            { "id": "low", "settings": { "reasoningEffort": "low" } },
            { "id": "high", "settings": { "reasoningEffort": "high" } },
            { "id": "max", "settings": { "reasoningEffort": "max" } }
          ]
        },
        "z-ai/glm-5.3-flash": {
          "name": "GLM 5.3 Flash",
          "variants": [
            { "id": "default", "settings": {} },
            { "id": "low", "settings": { "reasoningEffort": "low" } },
            { "id": "high", "settings": { "reasoningEffort": "high" } },
            { "id": "max", "settings": { "reasoningEffort": "max" } }
          ]
        },
        "deepseek/deepseek-v4.1-flash-1017": {
          "name": "DeepSeek V4.1 Flash",
          "variants": [
            { "id": "default", "settings": {} },
            { "id": "low", "settings": { "reasoningEffort": "low" } },
            { "id": "high", "settings": { "reasoningEffort": "high" } },
            { "id": "max", "settings": { "reasoningEffort": "max" } }
          ]
        },
        "moonshotai/kimi-k3.1-pro": {
          "name": "Kimi K3.1 Pro",
          "variants": [
            { "id": "default", "settings": {} },
            { "id": "low", "settings": { "reasoningEffort": "low" } },
            { "id": "high", "settings": { "reasoningEffort": "high" } },
            { "id": "max", "settings": { "reasoningEffort": "max" } }
          ]
        },
        "qwen/qwen3.8-2.4t-a95b": {
          "name": "Qwen 3.8 2.4T",
          "variants": [
            { "id": "default", "settings": {} },
            { "id": "low", "settings": { "reasoningEffort": "low" } },
            { "id": "high", "settings": { "reasoningEffort": "high" } },
            { "id": "max", "settings": { "reasoningEffort": "max" } }
          ]
        },
        "deepseek/deepseek-v4-flash-0731": { "disabled": true },
        "deepseek/deepseek-v4-pro-0813": { "disabled": true },
        "deepseek/deepseek-v4.1-flash": { "disabled": true },
        "minimax/minimax-m3": { "disabled": true },
        "moonshotai/kimi-k2.7-code": { "disabled": true },
        "moonshotai/kimi-k3": { "disabled": true },
        "qwen/qwen3.8-27b": { "disabled": true },
        "qwen/qwen3.8-flash-next": { "disabled": true },
        "z-ai/glm-5.2": { "disabled": true }
      }
    }
  }
}
```

`formatter: false` keeps `vp fmt` as the only formatter (AGENTS.md §11);
OpenCode would otherwise format files with its own formatter after edits.
`share: "disabled"` makes it impossible to upload a session transcript.
`autoupdate: false` stops update checks against the pinned binary; OpenCode 2
normalises it to `update: "disable"`, which is what `opencode debug config`
echoes back. Unrecognised keys are dropped without an error, so verify a new
setting with `opencode debug config` rather than assuming it took effect.

The file uses OpenCode 2's native `providers` shape. The v1 `provider` shape
still parses, but v2 ignores its `whitelist` and `blacklist` filters, so the
whole models.dev catalogue of the `tensorx` provider stays selectable. A v2
`providers` entry also overrides the normalised v1 entry wholesale, so the two
shapes cannot be mixed. This is the migration ADR 0017 anticipated; see
[ADR 0017](adr/0017-opencode-v2-in-devcontainer.md).

Two settings keep the model picker to the five custom models:

- `policies` denies use of every provider and then allows `tensorx`, which
  removes OpenCode's built-in `opencode/*` models from the picker. Policies are
  ordered and the first matching rule wins, so the deny must stay first. (The
  v1 `enabled_providers` key normalises to these same two rules but is
  deprecated.)
- `disabled: true` removes a model from selection. The nine disabled entries are
  every non-deprecated model in the models.dev `tensorx` catalogue that is not
  one of the five selectable models. OpenCode merges that catalogue into the
  provider, so disabling each extra model is the only way to keep the picker to
  the custom set. When models.dev adds a model, add a `disabled` entry or it
  reappears; when a custom model is added to the catalogue, remove its entry.

Verified on 2.4.5: `opencode models` lists exactly the five models above, and
`opencode run -m 'tensorx/z-ai/glm-5.3-flash#low' 'Reply with exactly: OK'`
returns `OK`.

### TensorX provider

The `providers.tensorx` block declares TensorX as a custom **OpenAI-compatible**
provider: `package: "aisdk:@ai-sdk/openai-compatible"` speaks the Chat
Completions protocol at `https://api.tensorx.ai/v1`. `models` keys are the
OpenCode model IDs, so a model is referenced as `tensorx/<model-id>` (for
example `tensorx/deepseek/deepseek-v4.1-flash-1017`), and `model` sets the
default. TensorX documents this block in its OpenCode guide; the model IDs here
match the account's catalogue — confirm with `GET /v1/models` before changing
one.

The API key is **never committed**. `apiKey` reads `~/.opencode/tensorx.key`
through OpenCode's `{file:…}` substitution, so the secret lives outside git and
does not depend on any process environment. Create it once, mode 0600:

```bash
mkdir -p ~/.opencode && printf '%s' 'tx-...' > ~/.opencode/tensorx.key
chmod 600 ~/.opencode/tensorx.key
```

Verified on 1.19.6 and 2.4.5: `{file:~/…}` resolves, while `.env` files are
**not** loaded, so `{env:…}` resolves to an empty string when the variable is
unset. Paseo's
built-in `opencode` provider launches this binary with this configuration, so it
discovers the `tensorx/*` models with no separate Paseo provider entry. (Agent
providers are declared under `agents.providers` in `~/.paseo/config.json`, not
in the project `paseo.json` — that file only holds `worktree`, `scripts`, and
`metadataGeneration`.)

Each model declares a `variants` array of `{ id, settings }` entries. Paseo maps
them to the model's thinking options, so `default`, `low`, `high`, and `max`
appear in the picker and are sent as the OpenCode model variant. Verified
against the live endpoint:
`reasoning_effort` switches DeepSeek's reasoning on (it is off by default), and
GLM's depth scales with it (15 → 123 reasoning tokens from `low` to `max`); GLM,
Kimi, and Qwen reason by default and only change depth. Reasoning text arrives
in `reasoning_content`, which is the field OpenCode reads without extra
`compatibility` configuration.

OpenCode forwards each variant's `reasoningEffort` as `reasoning_effort` in the
chat-completions body. On 1.19.6 select one with
`opencode run --variant max …`; the `model#variant` form is an OpenCode 2
feature. Paseo selects it with `paseo run --thinking max …`.

OpenCode reads `AGENTS.md` from the workspace automatically, so the engineering
rules need no per-tool copy. Credentials are per-user and untracked, under
`~/.local/share/opencode/auth.json`.

Upgrading a tool means editing the pinned version and recreating the container
(`onCreateCommand` runs once per container); for OpenCode a `setup-opencode.sh`
run inside an existing container is enough to upgrade in place. Playwright's
version is `@playwright/test` in `package.json`, not a pin in the script.

Both devcontainer decisions have ADRs: [0002](adr/0002-devcontainer-paseo.md) for
the daemon and [0017](adr/0017-opencode-v2-in-devcontainer.md) for OpenCode (it
records why v2 is a different npm package and why the install needs
`--allow-scripts` on npm 12). ADR
[0003](adr/0003-devcontainer-claude-code.md) is superseded by 0015 and kept for
history. Host-side daemon registration and the port mapping are in
`.devcontainer/README.md`.

## M0 device spikes

The M0-2…M0-8 harnesses live in `spikes/` and are served separately from the app.

```bash
npm run spikes          # http://localhost:5174/spikes/ — desktop only
npm run spikes:https    # generates a cert, serves https://<lan-ip>:5174
```

`spikes:https` is required for the OPFS, import and print spikes: OPFS and Web
Share need a **secure context**, and a LAN address over plain HTTP is not one.
HTTPS is opt-in via `SPIKES_HTTPS=1` rather than automatic when a cert exists,
because an unconditional HTTPS server breaks Playwright's `http://` health check.

The certificate is generated by `scripts/gen-dev-cert.sh` into `.cert/` and is
gitignored. It is a local development artifact, never distributable.

Spikes are **excluded from lint and typecheck** (`lint.ignorePatterns` in
`vite.config.ts`) because they are throwaway code, but they are **type-checked
separately** so a typo cannot waste a trip to the iPad:

```bash
tsrs --noEmit -p spikes/tsconfig.json   # included in `npm run check`
```

`spikes/tsconfig.json` adds `spikes/lib/platform.d.ts`, which declares the few
platform members missing from TypeScript's DOM lib (`createSyncAccessHandle`).
Production code must not rely on those declarations.

Per-spike usage and what each measures: `docs/spikes.md`.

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

| Job     | Steps                                                                     |
| ------- | ------------------------------------------------------------------------- |
| `check` | `npx vp check` (format + lint + typecheck)                                |
| `unit`  | `npx vp test run`                                                         |
| `e2e`   | `npx vp build`, then `npx playwright test` with a cached browser download |

Runner is `ubuntu-latest`, Node 26, `npm ci`. The Playwright report is uploaded
as an artifact on failure. Golden-image and a11y suites are not present yet —
they arrive with the renderer in M1/M2.

## Deployment — GitHub Pages

`.github/workflows/deploy-pages.yml` publishes the app shell to GitHub Pages on
every push to `main`, plus manual `workflow_dispatch`. Plan §11.6: static
hosting, no server logic.

It runs `npm run check` and `npx vp test run` before building, so a red `main`
never reaches the live site — the deploy job does not depend on `ci.yml`.

**One-time repository setup** (not scriptable from here): Settings → Pages →
Build and deployment → Source: **GitHub Actions**. `actions/configure-pages`
fails when Pages is not already enabled, because enabling it needs a credential
other than `GITHUB_TOKEN` (`enablement` input) and this repo holds no such
secret. The job therefore fails loudly on the first run rather than silently
deploying nothing.

Pages on a **private** repository requires a paid plan. If the site 404s after a
green run, check the plan before debugging the workflow.

The site's base path is read from `actions/configure-pages` (`/sarafinity` for a
project site when the repo is named `sarafinity`, empty for a user site) and
passed to Vite as `--base`, so absolute asset URLs are correct in either case.
Verified locally by serving the build under `/sarafinity/` in Chromium: no
failed requests, no console errors.

### App-only builds

`vp build` emits the M0 spike harnesses alongside the app (see
`build.rollupOptions.input` in `vite.config.ts`). The Pages deploy sets
`APP_ONLY_BUILD=1`, which leaves them out of the Rollup input entirely — so the
spike chunks are absent from `dist/assets/` too, not merely their HTML pages
deleted afterwards. Local production builds are unaffected and still emit them.

```bash
APP_ONLY_BUILD=1 npm run build -- --base /sarafinity   # app shell only
npm run build                                          # app + spike harnesses
```

Remove the variable and the `buildInputs()` branch when `spikes/` is deleted at
M0 close (plan §13, M0-9).
