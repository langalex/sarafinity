#!/usr/bin/env bash
# Start the Paseo daemon in the background.
#
# Runs on every container start (devcontainer.json `postStartCommand`) so the
# daemon is reachable from the host without a manual step. Idempotent: if the
# daemon is already running, `paseo start` prints "Already running" and exits 0.
set -euo pipefail

paseo start --timeout 90

cat <<'EOF'
The daemon is reachable from the host at localhost:6768
(container 6767, published by devcontainer.json `runArgs`).
Register it on the host daemon with:
  paseo host add localhost:6768 --label devcontainer
EOF
