# 0003 — Install the Claude Code CLI in the devcontainer

- Status: superseded by [0015](0015-devcontainer-opencode.md)
- Date: 2026-11-29
- Milestone: M0

## Context

[ADR 0002](0002-devcontainer-paseo.md) added the Paseo daemon to the container
so agents on the host can drive work in the checkout. That covers agent
traffic, but a person or agent working *inside* the container still needs a
Claude Code binary: running the host's client against container files means
either a bind-mount of a 400 MB host install or a per-session export.

Three facts about the package were established by installing it, not by reading
docs. npm on this image is 12.2.3, which changed the default:

- **npm 12 blocks lifecycle scripts** for packages absent from the new
  `allowScripts` allowlist. `@anthropic-ai/claude-code` needs its `postinstall`
  (`node install.cjs`) to copy the platform binary from
  `@anthropic-ai/claude-code-linux-<arch>` over the `bin/claude.exe` placeholder.
- When the script is blocked, **`npm install` still exits 0** and prints only a
  warning. The placeholder stays a text stub, and every later `claude`
  invocation fails with `claude native binary not installed` — the container
  looks healthy and the tool is dead. Verified on npm 12.2.3.
- The flag `--allow-scripts=@anthropic-ai/claude-code` fixes it. It is a no-op
  on npm 10.9.11 and 11.20.0, which run the script regardless; verified that all
  three versions produce a working `claude --version`.

npm's global prefix in this image (`/usr/local/share/npm-global`) is
root-owned, as in `setup-paseo.sh`.

## Decision

Add `.devcontainer/setup-claude.sh`, run from `onCreateCommand` after
`setup-paseo.sh`. It installs a **pinned** `@anthropic-ai/claude-code@2.1.332`
globally with `sudo npm install --global --allow-scripts=@anthropic-ai/claude-code`,
then asserts that `claude --version` reports the pinned version and exits
non-zero if it does not.

The assertion is the point: it converts a blocked postinstall from a silent
success into a container-creation failure.

## Consequences

**Easier:** one `devcontainer up` yields a working `claude` on `PATH` inside the
container, at a version every agent here shares. Credentials and config live in
the container's `~/.claude`, so agents do not touch host state.

**Harder:** the version is pinned in a shell script and must be bumped
deliberately, the same as `@getpaseo/cli`. A bump needs a container rebuild
(`devcontainer up --rebuild`), because `onCreateCommand` runs only on creation.

**Forbidden:** installing without `--allow-scripts` (silently broken on npm 12);
trusting `npm install`'s exit code as proof the binary exists.

**Cost:** roughly 400 MB in the container's global modules. It is image-side,
not in the app bundle, so AGENTS.md §13 budgets are unaffected.

## Alternatives considered

| Alternative | Why it lost |
|---|---|
| Bake it into a custom Dockerfile | Slower rebuilds for one global package; ADR 0002 rejected the same trade-off for Paseo. |
| `npm install -g` in `postStartCommand` | Re-runs a network install on every container start; `onCreateCommand` is the once-per-container hook. |
| Bind-mount the host's `claude` binary | Host installs are per-platform (macOS arm64 vs container linux-x64) and 400 MB; mounting it couples container health to host state. |
| `npm config set allow-scripts` globally | Persists a policy change into `~/.npmrc` that also silently authorizes scripts for any future package; the per-command flag is explicit and scoped. |
| `--ignore-scripts` plus a manual binary copy | Reimplements `install.cjs`, including its platform matrix and its handling of a missing native package. |
| Unpinned `@latest` | Different agents would run different binaries, and a container created yesterday would not reproduce today's failure. |

## Revisit trigger

- npm ships a release that runs the postinstall by default again (the flag
  becomes dead weight, though harmless).
- `@anthropic-ai/claude-code` stops relying on `postinstall` to place the native
  binary.
- The container image starts shipping Claude Code, making the install redundant.
