#!/usr/bin/env bash
# Install the Playwright Chromium browser and the system libraries it links
# against, so `npm run test:e2e` works in a fresh container.
#
# Runs once, at container creation (devcontainer.json `onCreateCommand`).
# Idempotent: re-running installs the same browser and leaves the packages alone.
set -euo pipefail

# Lifecycle commands run from the workspace folder, but resolve it explicitly so
# the script also works when invoked directly from another directory.
repo_root="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "${repo_root}"

# `playwright` resolves the pinned @playwright/test from node_modules. A fresh
# clone has none, and npx would otherwise fetch an unpinned copy.
if [ ! -x node_modules/.bin/playwright ]; then
  npm ci
fi

# Chromium links against libnspr4, libnss3, libgbm and friends, none of which the
# Node image ships. Without them `browserType.launch` fails with "error while
# loading shared libraries" (exit 127) before any test runs. The image can also
# start with an empty apt index, so refresh it before Playwright installs.
sudo apt-get update
npx playwright install --with-deps chromium

echo "Playwright Chromium and its system dependencies installed."
