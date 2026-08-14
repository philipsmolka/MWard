#!/usr/bin/env bash
#
# Mward - start the application (API, panel and RADIUS server in one process).
# On the first run it launches the configuration.
#
# The script needs bash (Alpine and friends ship only ash by default).
# The line below is POSIX compatible, so it works even with "sh setup.sh".
if [ -z "${BASH_VERSION:-}" ]; then
  command -v bash >/dev/null 2>&1 || {
    echo "bash is required. Install it (e.g. apk add bash / apt install bash) and try again." >&2
    exit 1
  }
  exec bash "$0" "$@"
fi

set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
BACKEND="$ROOT/backend"

if [ ! -f "$BACKEND/.env" ]; then
  echo "No configuration - launching setup."
  echo
  "$ROOT/setup.sh"
  echo
fi

if [ ! -d "$BACKEND/node_modules" ]; then
  echo "Backend dependencies missing - installing…"
  (cd "$BACKEND" && npm install --omit=dev --no-fund --no-audit)
fi

# The compatibility layer detects systemd and OpenRC.
info() { echo "  $1"; }
good() { echo "  $1"; }
warn() { echo "  $1"; }
fail() { echo "  $1" >&2; }
# shellcheck source=lib/os.sh
. "$ROOT/lib/os.sh"

if os_service_is_active; then
  echo "The mward service is already running - not starting a second copy."
  echo "Logs: $(os_service_logs_hint)"
  exit 0
fi

echo "Starting in the foreground - this window stays busy, Ctrl+C stops it."
echo "To run it in the background: ./setup.sh --service --skip-install --skip-build"
echo

cd "$BACKEND"
exec node server.js
