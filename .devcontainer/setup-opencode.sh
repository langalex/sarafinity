#!/usr/bin/env bash
# Install the OpenCode CLI so agents can run inside the container without a
# host round trip.
#
# Runs once, at container creation (devcontainer.json `onCreateCommand`).
# Idempotent: re-running installs the same pinned version.
set -euo pipefail

# OpenCode 2 is published as `@opencode/cli`; `opencode-ai` is the v1 line and
# has no 2.x release, so a version bump there is not possible. See
# docs/adr/0017-opencode-v2-in-devcontainer.md.
OPENCODE_PACKAGE="@opencode/cli"
OPENCODE_V1_PACKAGE="opencode-ai"

# Pinned so every agent working in this repository runs the same binary.
OPENCODE_VERSION="2.4.5"

# Both packages install a `bin/opencode`, so a package-managed v1 has to go
# first; leaving both makes the shim's owner ambiguous. `npm ls` exits 1 when
# the package is absent, which keeps this a no-op on a clean container.
if npm ls --global "${OPENCODE_V1_PACKAGE}" >/dev/null 2>&1; then
  sudo npm uninstall --global "${OPENCODE_V1_PACKAGE}"
fi

# npm 12 blocks lifecycle scripts for packages not on an allowlist, and this
# package's postinstall is what copies the platform binary over the
# `bin/opencode.exe` placeholder. Without the flag the install "succeeds" and
# every later `opencode` invocation fails on the leftover placeholder. npm 10
# and 11 run the script regardless; passing the flag there is harmless on a
# global install. It is rejected for project-scoped installs on npm 11.20
# (`EALLOWSCRIPTS`), so this must stay `--global`.
#
# npm's global prefix in this image is root-owned, so prefix the one write with
# sudo (same as setup-paseo.sh).
sudo npm install --global --allow-scripts="${OPENCODE_PACKAGE}" \
  "${OPENCODE_PACKAGE}@${OPENCODE_VERSION}"

# A blocked postinstall still exits 0 from npm, so verify the binary instead of
# trusting the exit code. `opencode --version` prints "opencode v2.4.5" on v2
# and a bare "1.19.6" on v1, so strip a leading `v` before comparing.
installed_version="$(opencode --version 2>/dev/null | awk '{print $NF}' || true)"
installed_version="${installed_version#v}"
if [ "${installed_version}" != "${OPENCODE_VERSION}" ]; then
  echo "Expected OpenCode ${OPENCODE_VERSION}, got '${installed_version}'." >&2
  echo "Check that npm ran the package's postinstall script." >&2
  exit 1
fi

echo "OpenCode ${installed_version} installed. Run \`opencode auth login\` to connect a provider; credentials stay in ~/.local/share/opencode/auth.json."
