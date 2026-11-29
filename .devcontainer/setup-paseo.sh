#!/usr/bin/env bash
# Install the Paseo CLI and configure its daemon to listen on all interfaces.
#
# Runs once, at container creation (devcontainer.json `onCreateCommand`).
# Idempotent: re-running is safe and re-applies the same configuration.
set -euo pipefail

# Paseo CLI version. Pinned to match the daemon this repository is developed
# against; see docs/TOOLING.md for the verification record.
PASEO_CLI_VERSION="0.18.1"

# The daemon listens on 0.0.0.0 inside the container so the published port can
# reach it. Binding to 127.0.0.1 (the default) would make the forwarding
# useless. `hostnames true` accepts the Host header Docker's port proxy sends.
DAEMON_LISTEN="0.0.0.0:6767"

# npm's global prefix in this image is owned by root; prefix the one write.
sudo npm install --global "@getpaseo/cli@${PASEO_CLI_VERSION}"

# Configure the daemon declaratively. `daemon config set` writes ~/.paseo/config.json
# and deliberately does not require a running daemon, so this works headless.
paseo daemon config set daemon.listen "${DAEMON_LISTEN}"
paseo daemon config set daemon.hostnames true

echo "Paseo CLI ${PASEO_CLI_VERSION} installed; daemon configured to listen on ${DAEMON_LISTEN}."
