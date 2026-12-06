# 0017 — Install OpenCode v2 in the devcontainer

- Status: accepted
- Date: 2026-12-06
- Milestone: M0

## Context

[0015 — Install the OpenCode CLI in the devcontainer](0015-devcontainer-opencode.md)
pinned `opencode-ai@1.19.6`. That is the **OpenCode 1** line, and npm's `latest`
tag still points at it: `opencode-ai` has no 2.x release at all, so a version
bump there is impossible.

OpenCode 2 is published as a different package, **`@opencode/cli`**. It keeps
the v1 install shape: the main package ships a `bin/opencode.exe` placeholder, a
`postinstall` copies the platform binary over it, and the platform packages
(`@opencode/cli-linux-x64`, …) are `optionalDependencies`.

Paseo 0.18.1 drives OpenCode through the `@opencode-ai/sdk/v2` client and
supports both lines; its provider page documents `npm install -g opencode-ai`
(v1) and requires **v2 ≥ 2.0.10** when v2 is used. OpenCode 2 is the current
line, so the pin should track it rather than the end of the v1 line.

Facts established on 2026-12-06 with npm 11.20.0 in this image, by installing
into a throwaway global prefix:

- `opencode-ai` dist-tags: `latest` is `1.19.6`; no version matches `^2`.
  `@opencode/cli` is at `2.4.5` and is MIT-licensed.
- `npm install --global --allow-scripts=@opencode/cli @opencode/cli@2.4.5`
  installs successfully; `opencode --version` prints `opencode v2.4.5`.
- `--allow-scripts` is rejected for **project-scoped** installs on npm 11.20
  (`EALLOWSCRIPTS`), so the install must stay `--global`.
- v2 prints a leading `v` (`opencode v2.4.5`), unlike v1's bare `1.19.6`, so the
  version assertion has to strip it.
- `opencode-ai` and `@opencode/cli` both install a `bin/opencode`, so a
  package-managed v1 has to be uninstalled before the v2 install.
- v2 reads the committed v1-syntax `opencode.json` and normalises it in memory.
  `opencode debug config` against the repository root reports
  `provider`→`providers`, `npm`→`package: "aisdk:@ai-sdk/openai-compatible"`,
  `options`→`settings`, and `autoupdate: false`→`update: "disable"`.
- The installed tree is **about 1.1 GB** on linux-x64, up from about 412 MB for
  v1.

## Decision

Keep `.devcontainer/setup-opencode.sh` as the single install path and change it
to remove a package-managed `opencode-ai` (when present), install a pinned
**`@opencode/cli@2.4.5`** globally with `--allow-scripts=@opencode/cli`, then
assert that `opencode --version`, with a leading `v` stripped, reports the
pinned version.

Keep the root `opencode.json` in v1 syntax for now. v2 normalises it, and a
syntax migration is a separate, reviewable change.

## Consequences

**Easier:** the container runs the current OpenCode line, which is what Paseo's
v2 client and the model-variant (thinking option) work target. The install still
lands in the image's global npm prefix, so the daemon `PATH` and the command
resolution `paseo provider diagnostic opencode` reports are unchanged.

**Harder:** there are now two package names to know about. `opencode-ai` is v1
and never receives a 2.x; `@opencode/cli` is v2. A future bump edits
`OPENCODE_VERSION` in one place, and the version assertion must keep accepting
both output shapes.

**Forbidden:** installing without `--allow-scripts`; trusting npm's exit code
instead of the version assertion; switching to the curl installer (still
unpinned and outside the npm prefix, see 0015); hand-editing `opencode.json`
into v2 syntax without a migration review.

**Cost:** roughly 1.1 GB in the container's global modules, up from about
412 MB. It is image-side, not in the app bundle, so AGENTS.md §13 budgets are
unaffected.

## Alternatives considered

| Alternative                                                | Why it lost                                                                                                                                          |
| ---------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------- |
| Stay on `opencode-ai@1.19.6`                               | It is the end of the v1 line; the current line, upstream fixes, and Paseo's v2 client are elsewhere.                                                 |
| `opencode-ai@latest`                                       | `latest` is `1.19.6`; that is not a bump.                                                                                                            |
| Official curl installer (`https://opencode.ai/v2/install`) | It accepts `--version` and would pin, but it bypasses the npm prefix and cannot be expressed as a dependency of the existing npm-based setup (0015). |
| Install v2 as a devDependency                              | Agent harness, not a project dependency; every `npm ci` would fetch the binary for no build benefit.                                                 |
| Migrate `opencode.json` to v2 syntax in the same change    | Two decisions in one diff. v2 normalises the current file, so the migration can ride with the variant work.                                          |

## Revisit trigger

- `opencode-ai` starts publishing 2.x, or `@opencode/cli` stops relying on
  `postinstall`.
- Paseo raises its minimum supported OpenCode version above the pin.
- The model-variant work makes the v2-native `opencode.json` shape necessary;
  migrate the file then.
