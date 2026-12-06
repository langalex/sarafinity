# 0015 — Install the OpenCode CLI in the devcontainer

- Status: superseded by 0017
- Date: 2026-12-06
- Milestone: M0

## Context

[0003 — Install the Claude Code CLI](0003-devcontainer-claude-code.md) made
`claude` the agent CLI inside the container. The project is moving to
**OpenCode** as its agent harness, so the container needs an `opencode` binary
on `PATH` for the same reasons: a person or agent inside the container must not
round-trip to the host, and Paseo's `opencode` provider launches the binary
from the daemon's `PATH`.

The facts below were established by installing the package into a throwaway npm
prefix, not by reading upstream documentation. npm on this image is 12.2.3.

- The npm package is **`opencode-ai`** (MIT, `bin: opencode`). There is no
  `opencode` package on npm (404) — the name is `opencode-ai`.
- It has a **version-matched `postinstall`** that copies the platform binary
  (`opencode-linux-x64` and friends) over the `bin/opencode.exe` placeholder.
- **npm 12 blocks that postinstall by default.** The install prints only a
  warning and **exits 0**, and the leftover placeholder later exits 1 with
  `opencode-ai's postinstall script was not run.` — a container that looks
  healthy with a dead tool. Verified on npm 12.2.3.
- The flag `--allow-scripts=opencode-ai` fixes it. It is a no-op on npm
  10.9.11 and 11.20.0, which run the script regardless; verified that all three
  versions produce a working `opencode --version` reporting `1.19.6`.
- The global install is **about 412 MB** on linux-x64 (two platform packages
  are present).
- OpenCode reads **`AGENTS.md`** automatically from the workspace upward; this
  repository's normative instructions therefore need no per-tool copy.
  `CLAUDE.md` is only a fallback where no `AGENTS.md` exists.
- Credentials live in **`~/.local/share/opencode/auth.json`**
  (`opencode auth login`), and project configuration is `opencode.json` at the
  repository root (or `.opencode/opencode.json`). A _known_ config key with the
  wrong type fails startup; unknown top-level keys are ignored, so a typo in a
  key name is silent and must be caught in review.

Paseo's provider integration expects the binary on the daemon's `PATH`
(`/usr/local/share/npm-global/bin` in this image, where global installs land)
and reports it through `paseo provider diagnostic opencode`.

## Decision

1. Add `.devcontainer/setup-opencode.sh`, run from `onCreateCommand` in place of
   `setup-claude.sh`. It installs a **pinned** `opencode-ai@1.19.6` globally
   with `sudo npm install --global --allow-scripts=opencode-ai`, then asserts
   that `opencode --version` reports the pinned version and exits non-zero if it
   does not. The assertion converts a blocked postinstall from a silent success
   into a container-creation failure.
2. **Remove** `setup-claude.sh` and the committed `.claude/settings.json`
   (plus its `.gitignore` entry). Claude Code is no longer part of this
   repository's toolchain, and a per-tool attribution override is dead config
   once the tool is gone; AGENTS.md §2.3 applies to every agent regardless of
   harness.
3. Commit a root **`opencode.json`** with `formatter: false`,
   `share: "disabled"`, and `autoupdate: false`: `vp fmt` stays the only
   formatter (AGENTS.md §11), a session can never upload its transcript, and
   the pinned binary is not nudged toward an unpinned upgrade. The schema in
   1.19.6 also lists `update`, but the binary drops that key — verified with
   `opencode debug config`, which echoes `autoupdate` and not `update`.
4. Keep `AGENTS.md` as the single instruction file; OpenCode discovers it
   without configuration.

## Consequences

**Easier:** one `devcontainer up` yields a working `opencode` on `PATH`, and
Paseo's `opencode` provider becomes available in the container. Credentials and
configuration live in the container's home directory, so agents do not touch
host state. The instruction file is the one the repository already treats as
normative.

**Harder:** the version is pinned in a shell script and must be bumped
deliberately, the same as `@getpaseo/cli`. A bump needs a container rebuild
(`devcontainer up --rebuild`), because `onCreateCommand` runs only on creation.
OpenCode ignores unknown configuration keys, so a misspelled key in
`opencode.json` silently does nothing.

**Forbidden:** installing without `--allow-scripts` (silently broken on npm
12); trusting `npm install`'s exit code as proof the binary exists; adding a
second agent CLI alongside OpenCode; enabling OpenCode's formatter or session
sharing.

**Cost:** roughly 412 MB in the container's global modules. It is image-side,
not in the app bundle, so AGENTS.md §13 budgets are unaffected.

## Alternatives considered

| Alternative                                                 | Why it lost                                                                                                                                                      |
| ----------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Keep both Claude Code and OpenCode                          | Two ~400 MB global installs, two instruction paths, and dead per-tool config for a harness the project no longer uses.                                           |
| Official OpenCode install script (`curl … \| bash`)         | Unpinned and not reproducible from `onCreateCommand`; it also bypasses the npm prefix this image already manages with `sudo`.                                    |
| `opencode-ai` as a devDependency                            | It is an agent harness, not a project dependency; `npm ci` would fetch a 206 MB binary for every developer and CI run with no build benefit.                     |
| Keep `.claude/settings.json` for stray Claude Code sessions | Dead configuration once the tool is unsupported here; the no-attribution rule is in AGENTS.md and belongs to the human workflow, not one vendor's settings file. |
| `formatter: true` so OpenCode formats like `vp fmt`         | Two formatters with different config would churn files; AGENTS.md §11 mandates one formatter.                                                                    |
| Unpinned `@latest`                                          | Different agents would run different binaries, and a container created yesterday would not reproduce today's behavior.                                           |

## Revisit trigger

- `opencode-ai` stops relying on `postinstall` to place the platform binary.
- The devcontainer image starts shipping OpenCode, making the install
  redundant.
- Paseo's OpenCode integration raises its minimum supported version.
- npm ships a release that runs the postinstall by default again (the flag
  becomes dead weight, though harmless).
