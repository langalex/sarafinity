#!/usr/bin/env bash
# Install the OpenCode CLI so agents can run inside the container without a
# host round trip.
#
# Runs once, at container creation (devcontainer.json `onCreateCommand`).
# Idempotent: re-running installs the same pinned version.
set -euo pipefail

# OpenCode version. Pinned so every agent working in this repository runs the
# same binary; see docs/adr/0012-devcontainer-opencode.md.
OPENCODE_VERSION="1.19.6"

# npm 12 blocks lifecycle scripts for packages not on an allowlist, and this
# package's postinstall is what copies the platform binary over the
# `bin/opencode.exe` placeholder. Without the flag the install "succeeds" and
# every later `opencode` invocation exits 1 with "opencode-ai's postinstall
# script was not run." npm 10 and 11 run the script regardless; passing the flag
# there is harmless. Verified on npm 10.9.11, 11.20.0 and 12.2.3.
#
# npm's global prefix in this image is root-owned, so prefix the one write with
# sudo (same as setup-paseo.sh).
sudo npm install --global --allow-scripts=opencode-ai \
  "opencode-ai@${OPENCODE_VERSION}"

# A blocked postinstall still exits 0 from npm, so verify the binary instead of
# trusting the exit code. `opencode --version` prints the bare version, e.g.
# "1.19.6".
installed_version="$(opencode --version 2>/dev/null | awk '{print $NF}' || true)"
if [ "${installed_version}" != "${OPENCODE_VERSION}" ]; then
  echo "Expected OpenCode ${OPENCODE_VERSION}, got '${installed_version}'." >&2
  echo "Check that npm ran the package's postinstall script." >&2
  exit 1
fi

echo "OpenCode ${installed_version} installed. Run \`opencode auth login\` to connect a provider; credentials stay in ~/.local/share/opencode/auth.json."
