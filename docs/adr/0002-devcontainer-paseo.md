# 0002 — Devcontainer with the Paseo CLI and a published daemon port

- Status: accepted
- Date: 2026-11-29
- Milestone: M0

## Context

Development needs a reproducible environment, and the Paseo agent daemon that
runs the coding agents must be reachable from the host machine so the desktop
and web clients can connect to it.

Three facts about Paseo were established by running it, not by reading docs:

- The CLI is the npm package **`@getpaseo/cli`** (Apache-2.0, `bin: paseo`).
  There is an unrelated `paseo@0.1.0` on npm — a Next.js demo app — that must
  **not** be installed.
- `paseo daemon config set daemon.listen <addr>` writes `~/.paseo/config.json`
  without needing a running daemon. `paseo start` then honors that file. This is
  the only non-interactive path: `PASEO_LISTEN` in the environment does **not**
  reach the daemon worker, because the supervisor re-spawns it.
- The daemon binds `127.0.0.1` by default, which is useless through a Docker
  port publish. It must listen on `0.0.0.0`, and `daemon.hostnames` must be
  `true` so the `Host` header Docker's proxy sends is accepted.

Two port facts constrain the mapping:

- The host already runs a Paseo daemon on `127.0.0.1:6767`. Publishing the
  container on host `6767` would collide.
- `forwardPorts` in `devcontainer.json` is **editor-mediated only**. The
  devcontainer CLI builds and runs the container without publishing anything at
  the Docker level. A deterministic host mapping requires `runArgs`/`appPort`.

## Decision

Add a `.devcontainer/` with the `mcr.microsoft.com/devcontainers/typescript-node:26`
image (Node 26.13.1, matching `engines.node: >=26.0.0`), install
`@getpaseo/cli@0.18.1` globally in `onCreateCommand`, configure the daemon to
listen on `0.0.0.0:6767` with `hostnames true`, start it in `postStartCommand`,
and publish it to the host as `127.0.0.1:6768:6767` via `runArgs`.

The host daemon is the one the editor/client already uses. The container daemon
is registered as an **additional host** with `paseo host add localhost:6768`.

## Consequences

**Easier:** one `devcontainer up` (or "Reopen in Container") gives Node 26, git,
the GitHub CLI, and a Paseo daemon reachable at `localhost:6768`. The daemon
survives container restarts with a stable `serverId`.

**Harder:** the host port `6768` is hard-coded. If it is taken, the mapping and
the `host add` command both change. The listen address and port appear in two
places (`runArgs` and the setup script's `daemon.listen`) and must agree.

**Forbidden:** binding the daemon to `127.0.0.1` in the container (the publish
becomes dead); installing `paseo` instead of `@getpaseo/cli`.

**Security note:** the container daemon takes no password. It is published to
`127.0.0.1` only, so it is not reachable from the LAN. Do not change the bind
address in `runArgs` to `0.0.0.0` without adding `daemon.auth.password`.

## Alternatives considered

| Alternative | Why it lost |
|---|---|
| `forwardPorts` only | Editor-mediated; produces no Docker publish, so a plain CLI/headless workflow cannot reach the daemon. |
| Publish on host `6767` to match the container | The host daemon already owns `6767`; the mapping fails with "port in use". |
| `PASEO_LISTEN` env var | Does not reach the supervised worker; `paseo start` silently binds `127.0.0.1`. |
| `paseo onboard` for setup | Interactive and prompts for voice/relay; `daemon config set` is the headless equivalent. |
| Bake the CLI into a custom Dockerfile | Slower rebuilds and a maintenance burden for a single global package. |

## Revisit trigger

- The host daemon no longer occupies `6767`, allowing a 1:1 mapping.
- `@getpaseo/cli` gains a fully declarative config file that replaces the
  `daemon config set` calls.
- The devcontainer CLI starts honoring `forwardPorts` at the Docker level.
