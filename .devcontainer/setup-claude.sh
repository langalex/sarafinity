#!/usr/bin/env bash
# Install the Claude Code CLI so agents can run inside the container without a
# host round trip.
#
# Runs once, at container creation (devcontainer.json `onCreateCommand`).
# Idempotent: re-running installs the same pinned version.
set -euo pipefail

# Claude Code version. Pinned so every agent working in this repository runs the
# same binary; see docs/adr/0003-devcontainer-claude-code.md.
CLAUDE_CODE_VERSION="2.1.332"

# npm 12 blocks lifecycle scripts for packages not on an allowlist, and this
# package's postinstall is what copies the native binary over the `bin`
# placeholder. Without the flag the install "succeeds" and `claude` then exits
# with "claude native binary not installed". npm 10 and 11 run the script
# regardless; passing the flag there is harmless. Verified on npm 10.9.11,
# 11.20.0 and 12.2.3.
#
# npm's global prefix in this image is root-owned, so prefix the one write with
# sudo (same as setup-paseo.sh).
sudo npm install --global --allow-scripts=@anthropic-ai/claude-code \
  "@anthropic-ai/claude-code@${CLAUDE_CODE_VERSION}"

# A blocked postinstall still exits 0 from npm, so verify the binary instead of
# trusting the exit code. `claude --version` prints "2.1.332 (Claude Code)".
installed_version="$(claude --version 2>/dev/null | awk '{print $1}' || true)"
if [ "${installed_version}" != "${CLAUDE_CODE_VERSION}" ]; then
  echo "Expected Claude Code ${CLAUDE_CODE_VERSION}, got '${installed_version}'." >&2
  echo "Check that npm ran the package's postinstall script." >&2
  exit 1
fi

echo "Claude Code ${installed_version} installed. Run \`claude\` to start; the first run prompts for login."
