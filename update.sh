#!/usr/bin/env bash
#
# Mward - environment update.
#
# Upgrades dependencies, rebuilds the panel, brings the database schema up to date
# and restarts the service. Configuration and data are left alone.
#
#   ./update.sh              - full update
#   ./update.sh --pull       - pull changes from git first
#   ./update.sh --no-build   - skip rebuilding the panel
#   ./update.sh --no-backup  - skip the database backup
#   ./update.sh --test       - run the tests afterwards
#   ./update.sh --yes        - do not ask for confirmation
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

UPDATE_VERSION="2026-07-30.1"

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
BACKEND="$ROOT/backend"
FRONTEND="$ROOT/frontend/mward-frontend"
ENV_FILE="$BACKEND/.env"
DATA_DIR="$BACKEND/data"
DB_FILE="$DATA_DIR/mward.sqlite"

DO_PULL=0
DO_BUILD=1
DO_BACKUP=1
DO_TEST=0
ASSUME_YES=0

for arg in "$@"; do
  case "$arg" in
    --pull) DO_PULL=1 ;;
    --no-build) DO_BUILD=0 ;;
    --no-backup) DO_BACKUP=0 ;;
    --test) DO_TEST=1 ;;
    --yes | -y) ASSUME_YES=1 ;;
    -h | --help)
      awk 'NR > 1 && /^#/ { sub(/^# ?/, ""); print; next } NR > 1 { exit }' "${BASH_SOURCE[0]}"
      exit 0
      ;;
    *)
      echo "Unknown argument: $arg (try --help)" >&2
      exit 1
      ;;
  esac
done

INTERACTIVE=1
[ -t 0 ] || INTERACTIVE=0

if [ -t 1 ]; then
  B="\033[1m"; DIM="\033[2m"; GREEN="\033[32m"; YELLOW="\033[33m"; RED="\033[31m"; R="\033[0m"
else
  B=""; DIM=""; GREEN=""; YELLOW=""; RED=""; R=""
fi

step() { printf "\n${B}%s${R}\n" "$1"; }
info() { printf "  %s\n" "$1"; }
good() { printf "  ${GREEN}✓${R} %s\n" "$1"; }
warn() { printf "  ${YELLOW}!${R} %s\n" "$1"; }
fail() { printf "  ${RED}✗${R} %s\n" "$1" >&2; }

# Distribution compatibility layer (systemd/OpenRC, package managers).
# shellcheck source=lib/os.sh
. "$ROOT/lib/os.sh"

ask_yes_no() {
  local __var=$1 prompt=$2 default=${3:-t} reply=""
  # --yes means yes to everything, including questions that default to "no".
  if [ "$ASSUME_YES" = "1" ]; then
    printf -v "$__var" '%s' "true"
    return 0
  fi
  if [ "$INTERACTIVE" = "1" ]; then
    read -r -p "  $prompt [$( [ "$default" = t ] && echo 'T/n' || echo 't/N')]: " reply || true
  fi
  reply="${reply:-$default}"
  case "${reply,,}" in
    t | tak | y | yes) printf -v "$__var" '%s' "true" ;;
    *) printf -v "$__var" '%s' "false" ;;
  esac
}

# ================================================================== start

printf "\n${B}Mward - environment update${R}\n"
printf "${DIM}update.sh %s${R}\n" "$UPDATE_VERSION"

if [ ! -f "$BACKEND/server.js" ]; then
  fail "Run the script from a directory with the complete project."
  exit 1
fi
if [ ! -f "$ENV_FILE" ]; then
  fail "No $ENV_FILE - this is not an installed application. Use ./setup.sh"
  exit 1
fi

SERVICE_ACTIVE=0
os_service_is_active && SERVICE_ACTIVE=1

# ------------------------------------------------------------------ backup

step "1/6  Backup"

if [ "$DO_BACKUP" = "0" ]; then
  info "Skipped (--no-backup)"
elif [ ! -f "$DB_FILE" ]; then
  info "No database - nothing to back up."
else
  BACKUP="$ROOT/mward-before-update-$(date '+%Y%m%d-%H%M%S').sqlite"
  # VACUUM INTO makes a consistent copy of a live database; without deps, plain cp.
  if [ -d "$BACKEND/node_modules/better-sqlite3" ] && (cd "$BACKEND" && node -e "
    const Database = require('better-sqlite3');
    const db = new Database(process.argv[1], { readonly: true });
    db.exec(\"VACUUM INTO '\" + process.argv[2].replace(/'/g, \"''\") + \"'\");
    db.close();
  " "$DB_FILE" "$BACKUP") 2>/dev/null; then
    good "Database backup: $BACKUP"
  else
    cp "$DB_FILE" "$BACKUP"
    good "Database backup (cp): $BACKUP"
  fi
fi

# -------------------------------------------------------------------- git

step "2/6  Application code"

if [ "$DO_PULL" = "0" ]; then
  info "Assuming the files are already replaced (--pull fetches them from git)."
elif [ ! -d "$ROOT/.git" ]; then
  warn "This is not a git repository - replace the files manually."
else
  if [ -n "$(git -C "$ROOT" status --porcelain 2>/dev/null)" ]; then
    warn "The directory has uncommitted changes."
    ask_yes_no PULL_ANYWAY "Pull anyway?" n
    [ "$PULL_ANYWAY" != "true" ] && {
      fail "Aborted."
      exit 1
    }
  fi
  git -C "$ROOT" pull --ff-only || {
    fail "git pull failed."
    exit 1
  }
  good "Code updated: $(git -C "$ROOT" rev-parse --short HEAD)"
fi

# ------------------------------------------------------------ dependencies

step "3/6  Dependencies"

sqlite_works() {
  (cd "$BACKEND" && node -e "
    const Database = require('better-sqlite3');
    const db = new Database(':memory:');
    db.prepare('select 1 as x').get();
    db.close();
  ") >/dev/null 2>&1
}

info "backend…"
# shellcheck disable=SC2046
(cd "$BACKEND" && npm install --omit=dev --no-fund --no-audit $(os_npm_install_flags) >/dev/null) || {
  fail "npm install in the backend failed."
  exit 1
}
if ! sqlite_works; then
  warn "The SQLite module needs a rebuild (new Node version or a different libc)."
  (cd "$BACKEND" && npm rebuild better-sqlite3 --build-from-source >/dev/null 2>&1) || true
  sqlite_works || {
    fail "npm rebuild better-sqlite3 did not help - run ./setup.sh"
    exit 1
  }
fi
good "Backend dependencies up to date"

# ------------------------------------------------------------------- panel

step "4/6  Web panel"

SERVES_PANEL=0
grep -qE '^FRONTEND_DIST="?[^"]+' "$ENV_FILE" 2>/dev/null && SERVES_PANEL=1

if [ "$DO_BUILD" = "0" ]; then
  info "Skipped (--no-build)"
elif [ "$SERVES_PANEL" = "0" ] && [ ! -d "$FRONTEND/dist" ]; then
  info "The panel is not served by the API - skipping."
else
  info "installing dependencies…"
  (cd "$FRONTEND" && npm install --no-fund --no-audit >/dev/null) || {
    fail "npm install in the panel failed."
    exit 1
  }
  info "building…"
  (cd "$FRONTEND" && npm run build-only >/dev/null) || {
    fail "Building the panel failed."
    exit 1
  }
  good "Panel rebuilt"
fi

# --------------------------------------------------------------- migrations

step "5/6  Database schema"

if [ "$SERVICE_ACTIVE" = "1" ]; then
  if [ "$(id -u)" = "0" ]; then
    os_service_stop
    info "Service stopped for the migration"
  else
    warn "The service runs and stopping it needs root - migrations will run on restart."
  fi
fi

MIGRATION_OUTPUT=$( (cd "$BACKEND" && node -e "require('./src/db')" 2>&1) || true)
if echo "$MIGRATION_OUTPUT" | grep -q "Migracja"; then
  echo "$MIGRATION_OUTPUT" | grep "Migracja" | sed 's/^/  /'
  good "Migrations applied"
else
  good "Schema already up to date"
fi

# ------------------------------------------------------------------- start

step "6/6  Start"

if os_service_exists; then
  if [ "$(id -u)" = "0" ]; then
    os_service_restart
    sleep 2
    if os_service_is_active; then
      good "Service running ($INIT_SYSTEM)"
    else
      fail "The service did not come up - check: $(os_service_logs_hint)"
      exit 1
    fi
  else
    warn "Restarting the service needs root."
  fi
else
  info "No system service - start it manually: ./start.sh"
fi

if [ "$DO_TEST" = "1" ]; then
  step "Tests"
  (cd "$BACKEND" && npm test) || {
    fail "The tests failed."
    exit 1
  }
fi

printf "\n${B}Update complete.${R}\n"
printf "  Logs:    journalctl -u mward -f\n"
printf "  Rollback: ./migrate.sh import <archive>  or restore the database file\n\n"
