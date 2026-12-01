# Devcontainer

A Node 26 environment matching `package.json` (`engines.node: >=26.0.0`), with
the Paseo CLI installed, its daemon and the app's dev port published to the
host, the Claude Code CLI available inside the container, and Playwright's
Chromium browser ready to run the e2e suite.

## Use it

Open the repository in a devcontainer ("Reopen in Container" in VS Code, or):

```bash
devcontainer up --workspace-folder .
```

That single command builds the image, installs `@getpaseo/cli` and
`@anthropic-ai/claude-code`, installs the Playwright Chromium browser and the
system libraries it needs, configures the daemon, and starts it.

## Run Claude Code inside the container

`claude` is on `PATH` after creation. The first run prompts for login; the
credentials live in the container's `~/.claude`, not on the host.

```bash
claude --version   # → 2.1.332 (Claude Code)
```

The version is pinned in `setup-claude.sh`. `onCreateCommand` runs only on
container creation, so a new pin takes effect either by recreating the container
(`devcontainer up --rebuild`) or by running `bash .devcontainer/setup-claude.sh`
inside an existing one.

The committed `.claude/settings.json` turns off AI attribution trailers on
commits and PRs (AGENTS.md §2.3). It applies to every Claude Code session in
this checkout, including the container's.

## Connect from the host

The container daemon is published to the host as **`127.0.0.1:6768`**. Register
it with the daemon your client already uses:

```bash
paseo host add localhost:6768 --label devcontainer
paseo host ls                       # status should read "connected"
```

Then agents can target that host by its `serverId`. To verify from the host
without registering anything:

```bash
paseo --host localhost:6768 status
```

The `serverId` is stable across container restarts, so the registration survives
`docker restart`.

<<<<<<< Updated upstream

## What each file does

| File                     | Role                                                                                                       |
| ------------------------ | ---------------------------------------------------------------------------------------------------------- |
| `devcontainer.json`      | Image, features, lifecycle commands, and the host port publish.                                            |
| `devcontainer-lock.json` | Generated. Pins the feature versions resolved at build time; commit it.                                    |
| `setup-paseo.sh`         | `onCreateCommand`: installs the CLI and writes `~/.paseo/config.json`. Runs once per container creation.   |
| `setup-claude.sh`        | `onCreateCommand`: installs the Claude Code CLI and verifies the binary. Runs once per container creation. |
| `start-paseo.sh`         | `postStartCommand`: starts the daemon. Idempotent; safe on every start.                                    |
| =======                  |

## Reach the dev server from the host

The app's dev port **5175** is published to the host as `127.0.0.1:5175`, so a
browser on the host can load the app served inside the container. Start it
inside the container on that exact port:

```bash
npm run dev
# → http://localhost:5175 on the host
```

`--strictPort` matters. Without it Vite silently moves to the next free port
when 5175 is taken, and the publish then points at a closed port. Port 5175
rather than the default 5173 keeps the dev server clear of 5173 (the Vite
default, used by Playwright's `webServer`) and 5174 (`npm run spikes`).

`server.host: true` in `vite.config.ts` binds all interfaces, which is what a
Docker publish needs; a `127.0.0.1` bind inside the container is unreachable
through it (the same reason the daemon listens on `0.0.0.0`).

## Run the e2e tests

The Chromium binary and the OS libraries it links against are installed at
container creation (`setup-playwright.sh`), so the suite runs without further
setup:

```bash
npm run test:e2e        # playwright test
```

`playwright.config.ts` starts its own Vite server on port 5173, so this does not
conflict with the published dev server on 5175.

`runArgs` is applied when the container is created. A container created before
this mapping existed does not publish 5175 until it is recreated
(`devcontainer up --rebuild`, or "Rebuild Container" in the editor).

## What each file does

| File                     | Role                                                                                                               |
| ------------------------ | ------------------------------------------------------------------------------------------------------------------ |
| `devcontainer.json`      | Image, features, lifecycle commands, and the host port publishes (`6768` Paseo daemon, `5175` app dev server).     |
| `devcontainer-lock.json` | Generated. Pins the feature versions resolved at build time; commit it.                                            |
| `setup-paseo.sh`         | `onCreateCommand`: installs the CLI and writes `~/.paseo/config.json`. Runs once per container creation.           |
| `setup-claude.sh`        | `onCreateCommand`: installs the Claude Code CLI and verifies the binary. Runs once per container creation.         |
| `setup-playwright.sh`    | `onCreateCommand`: installs Chromium and its system libraries for the e2e suite. Runs once per container creation. |
| `start-paseo.sh`         | `postStartCommand`: starts the daemon. Idempotent; safe on every start.                                            |

> > > > > > > Stashed changes

## Why these settings

The daemon listens on `0.0.0.0:6767` **inside** the container, because a
`127.0.0.1` bind is invisible through a Docker port publish. `daemon.hostnames`
is set to `true` so the `Host` header Docker's proxy sends is accepted.

The host side is `127.0.0.1:6768` rather than `6767` because the host's own
Paseo daemon already occupies `6767`. The publish is done with `runArgs`
(`--publish`), not `forwardPorts`; `forwardPorts` is editor-mediated and does not
publish anything at the Docker level.

Setup uses `paseo daemon config set`, not `paseo onboard` (which prompts) and not
`PASEO_LISTEN` (which the supervisor does not forward to the daemon worker).

Claude Code is installed with `--allow-scripts=@anthropic-ai/claude-code`.
npm 12 blocks lifecycle scripts by default, and the package's `postinstall` is
what places the native binary — blocked, the install still exits 0 and `claude`
fails with "native binary not installed". `setup-claude.sh` therefore checks
`claude --version` rather than trusting npm's exit code. See
[ADR 0003](../docs/adr/0003-devcontainer-claude-code.md).

Playwright's browser download alone is not enough: Chromium links against system
libraries (`libnspr4`, `libnss3`, `libgbm`, `libatk-1.0`, and others) that the
Node image does not ship. Without them `browserType.launch` fails with exit 127
and `libnspr4.so: cannot open shared object file`, and every test fails in
milliseconds before its body runs. `setup-playwright.sh` runs `npm ci` when
`node_modules` is missing, then `playwright install --with-deps chromium`,
after `apt-get update` because the image can start with an empty apt index.

## Security

The container daemon runs without a password and is published to host loopback
only. It is not reachable from the LAN. Binding it to `0.0.0.0` on the host, or
adding a tunnel to it, requires setting `daemon.auth.password` first.

## Changing the port

The host port appears in `devcontainer.json` (`runArgs`) and in the message
printed by `start-paseo.sh`. If you change it, update both and re-register the
host with `paseo host add`.
