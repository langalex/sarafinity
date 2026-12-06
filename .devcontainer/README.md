# Devcontainer

A Node 26 environment matching `package.json` (`engines.node: >=26.0.0`), with
the Paseo CLI and its daemon, the OpenCode CLI, and Playwright's Chromium
browser set up, and both the daemon and the app's dev server reachable from the
host.

## Use it

Open the repository in a devcontainer ("Reopen in Container" in VS Code, or):

```bash
devcontainer up --workspace-folder .
```

That single command builds the image, runs each `onCreateCommand` hook in the
table below, and starts the daemon. A `postCreateCommand` then enables the
repository's Git hooks (`npm run hooks:install`), so commits made inside the
container run `vp check --fix` on staged files (see
[Tooling](../docs/TOOLING.md#git-hooks)).

Creation-time settings — `runArgs` and every lifecycle command — apply only when
the container is created, so a container created before a mapping or pin was
added does not pick it up until it is recreated (`devcontainer up --rebuild`, or
"Rebuild Container" in the editor). To apply only a setup-script change, run that
script by hand instead.

## Run OpenCode inside the container

`opencode` is on `PATH` after creation. Connect a provider with
`opencode auth login`; credentials live in the container's
`~/.local/share/opencode/auth.json`, not on the host.

```bash
opencode --version        # → opencode v2.4.5
opencode auth login       # connect a provider once
```

The version is pinned in `setup-opencode.sh`. A new pin takes effect on the next
container creation, or immediately by running
`bash .devcontainer/setup-opencode.sh` inside a running container (see
[Use it](#use-it)).

Paseo's `opencode` provider launches this binary from the daemon's `PATH`;
`paseo provider diagnostic opencode` reports the resolved path and version.
OpenCode reads `AGENTS.md` from the workspace automatically, so this
repository's engineering rules apply without extra configuration.

The committed `opencode.json` at the repository root disables OpenCode's
formatter (`vp fmt` is the only formatter, AGENTS.md §11), session sharing, and
update checks. See [ADR 0015](../docs/adr/0015-devcontainer-opencode.md).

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
Docker publish needs; see _Why these settings_ for why a `127.0.0.1` bind does
not work.

## Run the e2e tests

The Chromium binary and the OS libraries it links against are installed at
container creation (see _Why these settings_), so the suite runs without further
setup:

```bash
npm run test:e2e        # playwright test
```

`playwright.config.ts` starts its own Vite server on port 5173, so it does not
conflict with the published dev server.

## What each file does

| File                     | Role                                                                                                                                                      |
| ------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `devcontainer.json`      | Image, features, lifecycle commands, and the host port publishes (`6768` Paseo daemon, `5175` app dev server). `postCreateCommand` enables the Git hooks. |
| `devcontainer-lock.json` | Generated. Pins the feature versions resolved at build time; commit it.                                                                                   |
| `setup-paseo.sh`         | `onCreateCommand`: installs the CLI and writes `~/.paseo/config.json`. Runs once per container creation.                                                  |
| `setup-opencode.sh`      | `onCreateCommand`: installs the OpenCode CLI and verifies the binary. Runs once per container creation.                                                   |
| `setup-playwright.sh`    | `onCreateCommand`: installs Chromium and its system libraries for the e2e suite. Runs once per container creation.                                        |
| `start-paseo.sh`         | `postStartCommand`: starts the daemon. Idempotent; safe on every start.                                                                                   |

## Why these settings

The daemon listens on `0.0.0.0:6767` **inside** the container, because a
`127.0.0.1` bind is invisible through a Docker port publish. `daemon.hostnames`
is set to `true` so the `Host` header Docker's proxy sends is accepted.

The host side is `127.0.0.1:6768` rather than `6767` because the host's own
Paseo daemon already occupies `6767`. Both publishes are done with `runArgs`
(`--publish`), not `forwardPorts`; `forwardPorts` is editor-mediated and does not
publish anything at the Docker level.

Setup uses `paseo daemon config set`, not `paseo onboard` (which prompts) and not
`PASEO_LISTEN` (which the supervisor does not forward to the daemon worker).

OpenCode is installed with `--allow-scripts=@opencode/cli`. npm 12 blocks
lifecycle scripts by default, and the package's `postinstall` is what places the
platform binary — blocked, the install still exits 0 and `opencode` then fails
on the leftover placeholder. `setup-opencode.sh` therefore checks
`opencode --version` rather than trusting npm's exit code. See
[ADR 0017](../docs/adr/0017-opencode-v2-in-devcontainer.md).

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

## Changing the ports

Two host mappings are hard-coded in `devcontainer.json` (`runArgs`): `6768` for
the Paseo daemon and `5175` for the app's dev server. The daemon port also
appears in the message printed by `start-paseo.sh`. If you change it, update
both and re-register the host with `paseo host add`. If you change the dev port,
update the mapping and the `vp dev --port` command you run inside the container
to match. `runArgs` takes effect at container creation, so recreate the container
after any change.
