#!/usr/bin/env bash
# Generates a self-signed certificate for running the spike harnesses on an iPad.
#
# Why this exists: OPFS (`navigator.storage`) and Web Share require a *secure
# context*. `http://192.168.x.x` is NOT one, so the M0-4/5/7/8 spikes cannot run
# on an iPad without HTTPS. This produces a cert with a Subject Alternative Name
# covering the machine's LAN address, so Safari will at least offer the
# "visit this website" warning instead of refusing outright.
#
# Usage:
#   ./scripts/gen-dev-cert.sh              # auto-detect LAN IP
#   ./scripts/gen-dev-cert.sh 192.168.1.5  # explicit
#
# Then: `npm run spikes:https` and open https://<lan-ip>:5174/spikes/ on the iPad.
# The cert is gitignored; it is a development artifact, never a distributable.
set -euo pipefail

CERT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)/.cert"
mkdir -p "$CERT_DIR"

detect_lan_ip() {
  if command -v ipconfig >/dev/null 2>&1; then
    # macOS: the address on the primary interface.
    ipconfig getifaddr en0 2>/dev/null || ipconfig getifaddr en1 2>/dev/null || true
    return
  fi
  if command -v ip >/dev/null 2>&1; then
    ip -4 route get 1.1.1.1 2>/dev/null | awk '{print $7; exit}' || true
    return
  fi
  echo ""
}

LAN_IP="${1:-$(detect_lan_ip)}"
if [ -z "$LAN_IP" ]; then
  echo "Could not detect a LAN IP. Pass one explicitly: $0 192.168.1.5" >&2
  exit 1
fi

echo "Generating certificate for localhost, 127.0.0.1, $LAN_IP …"

openssl req -x509 -newkey rsa:2048 -nodes \
  -keyout "$CERT_DIR/dev-key.pem" \
  -out "$CERT_DIR/dev-cert.pem" \
  -days 365 \
  -subj "/CN=$LAN_IP" \
  -addext "subjectAltName=IP:$LAN_IP,IP:127.0.0.1,DNS:localhost" \
  2>/dev/null

echo "Wrote:"
echo "  $CERT_DIR/dev-key.pem"
echo "  $CERT_DIR/dev-cert.pem"
echo
echo "Start the server with:  npm run spikes:https"
echo "On the iPad open:       https://$LAN_IP:5174/spikes/"
echo
echo "Safari will warn that the certificate is self-signed. Accept it once"
echo "(Show Details → visit this website). The certificate is for local"
echo "development only and is gitignored."
