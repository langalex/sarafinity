# Devcontainer

A Node 26 environment matching `package.json` (`engines.node: >=26.0.0`), with
the Paseo CLI installed and its daemon published to the host.

## Use it

Open the repository in a devcontainer ("Reopen in Container" in VS Code, or):

```bash
devcontainer up --workspace-folder .
```

That single command builds the image, installs `@getpaseo/cli`, configures the
daemon, and starts it.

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

## What each file does

| File | Role |
|---|---|
| `devcontainer.json` | Image, features, lifecycle commands, and the host port publish. |
| `devcontainer-lock.json` | Generated. Pins the feature versions resolved at build time; commit it. |
| `setup-paseo.sh` | `onCreateCommand`: installs the CLI and writes `~/.paseo/config.json`. Runs once per container creation. |
| `start-paseo.sh` | `postStartCommand`: starts the daemon. Idempotent; safe on every start. |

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

## Security

The container daemon runs without a password and is published to host loopback
only. It is not reachable from the LAN. Binding it to `0.0.0.0` on the host, or
adding a tunnel to it, requires setting `daemon.auth.password` first.

## Changing the port

The host port appears in `devcontainer.json` (`runArgs`) and in the message
printed by `start-paseo.sh`. If you change it, update both and re-register the
host with `paseo host add`.
