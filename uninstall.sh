#!/usr/bin/env bash
#
# Mward - uninstall.
#
# Stops the service, removes the unit and - after confirmation - the configuration,
# the database and the installed dependencies. It offers a backup first.
#
#   ./uninstall.sh                - interactive mode (asks about every step)
#   ./uninstall.sh --keep-data    - remove service and dependencies, keep .env and data
#   ./uninstall.sh --purge        - remove everything including database and config
#   ./uninstall.sh --yes          - do not ask (requires --purge or --keep-data)
#   ./uninstall.sh --no-backup    - do not back up the database before removing it
#
# What the script does NOT do:
#   - it does not uninstall Node.js (other applications may use it)
#   - it does not remove apt repositories added during install (the system needs them)
#   - it does not delete the project directory - that call is yours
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

UNINSTALL_VERSION="2026-07-30.1"

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
BACKEND="$ROOT/backend"
FRONTEND="$ROOT/frontend/mward-frontend"
ENV_FILE="${MWARD_ENV_FILE:-$BACKEND/.env}"
DATA_DIR="$BACKEND/data"
UNIT_FILE=/etc/systemd/system/mward.service

INTERACTIVE=1
PURGE=0
KEEP_DATA=0
ASSUME_YES=0
DO_BACKUP=1

for arg in "$@"; do
  case "$arg" in
    --purge) PURGE=1 ;;
    --keep-data) KEEP_DATA=1 ;;
    --yes | -y) ASSUME_YES=1 ;;
    --no-backup) DO_BACKUP=0 ;;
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

if [ ! -t 0 ]; then INTERACTIVE=0; fi
if [ "$PURGE" = "1" ] && [ "$KEEP_DATA" = "1" ]; then
  echo "--purge and --keep-data are mutually exclusive." >&2
  exit 1
fi
if [ "$ASSUME_YES" = "1" ] && [ "$PURGE" = "0" ] && [ "$KEEP_DATA" = "0" ]; then
  echo "--yes requires either --purge or --keep-data." >&2
  exit 1
fi

# ---------------------------------------------------------------- appearance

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

# ask_yes_no VARIABLE "question" "y|n"
ask_yes_no() {
  local __var=$1 prompt=$2 default=${3:-n} reply=""
  if [ "$INTERACTIVE" = "1" ] && [ "$ASSUME_YES" = "0" ]; then
    read -r -p "  $prompt [$( [ "$default" = t ] && echo 'T/n' || echo 't/N')]: " reply || true
  fi
  reply="${reply:-$default}"
  case "${reply,,}" in
    t | tak | y | yes) printf -v "$__var" '%s' "true" ;;
    *) printf -v "$__var" '%s' "false" ;;
  esac
}

# ================================================================== start

printf "\n${B}Mward - uninstall${R}\n"
printf "${DIM}uninstall.sh %s${R}\n" "$UNINSTALL_VERSION"

# Show what is actually installed - otherwise informed consent is hard.
step "What was found"

SERVICE_PRESENT=0
os_service_exists && SERVICE_PRESENT=1

[ "$SERVICE_PRESENT" = "1" ] && info "service ($INIT_SYSTEM): installed" || info "service:          none"
[ -f "$ENV_FILE" ] && info "configuration:    $ENV_FILE" || info "configuration:    none"
if [ -d "$DATA_DIR" ]; then
  info "database:         $DATA_DIR ($(du -sh "$DATA_DIR" 2>/dev/null | cut -f1))"
else
  info "database:         none"
fi
[ -d "$BACKEND/node_modules" ] && info "dependencies:     $BACKEND/node_modules" || true
[ -d "$FRONTEND/node_modules" ] && info "panel deps:       $FRONTEND/node_modules" || true
[ -d "$FRONTEND/dist" ] && info "panel build:      $FRONTEND/dist" || true

if [ "$INTERACTIVE" = "1" ] && [ "$ASSUME_YES" = "0" ]; then
  echo
  ask_yes_no CONTINUE "Continue with the uninstall?" n
  if [ "$CONTINUE" != "true" ]; then
    info "Aborted - nothing was changed."
    exit 0
  fi
fi

# ----------------------------------------------------------------- service

step "1/4  System service"

if [ "$SERVICE_PRESENT" = "0" ]; then
  info "No service - skipping."
elif [ "$(id -u)" != "0" ]; then
  warn "Removing the service needs root. Run: sudo ./uninstall.sh"
  info "Skipping this step."
else
  os_service_remove
  good "Service stopped, disabled and removed ($INIT_SYSTEM)"
fi

# The server may also run by hand (./start.sh) - then the port stays busy.
if command -v pgrep >/dev/null 2>&1 && pgrep -f "$BACKEND/server.js" >/dev/null 2>&1; then
  warn "The server still runs outside the service (started manually)."
  ask_yes_no KILL_MANUAL "Stop that process?" y
  if [ "$KILL_MANUAL" = "true" ]; then
    pkill -f "$BACKEND/server.js" || true
    sleep 1
    good "Process stopped"
  fi
fi

# --------------------------------------------------------- data and config

step "2/4  Configuration and database"

REMOVE_DATA=false
if [ "$PURGE" = "1" ]; then
  REMOVE_DATA=true
elif [ "$KEEP_DATA" = "1" ]; then
  REMOVE_DATA=false
elif [ -f "$ENV_FILE" ] || [ -d "$DATA_DIR" ]; then
  warn "Removing the database wipes the allowed MAC list and the whole history."
  ask_yes_no REMOVE_DATA "Remove the configuration and the database?" n
fi

if [ "$REMOVE_DATA" != "true" ]; then
  info "Leaving $ENV_FILE and $DATA_DIR untouched."
else
  if [ "$DO_BACKUP" = "1" ] && [ -f "$DATA_DIR/mward.sqlite" ]; then
    BACKUP="$ROOT/mward-backup-$(date '+%Y%m%d-%H%M%S').sqlite"
    # VACUUM INTO is used when available - the copy is then consistent
    # even with the server running. Without node we fall back to cp.
    if command -v node >/dev/null 2>&1 && [ -d "$BACKEND/node_modules/better-sqlite3" ]; then
      (cd "$BACKEND" && node -e "
        const Database = require('better-sqlite3');
        const db = new Database(process.argv[1], { readonly: true });
        db.exec(\"VACUUM INTO '\" + process.argv[2].replace(/'/g, \"''\") + \"'\");
        db.close();
      " "$DATA_DIR/mward.sqlite" "$BACKUP") 2>/dev/null || cp "$DATA_DIR/mward.sqlite" "$BACKUP"
    else
      cp "$DATA_DIR/mward.sqlite" "$BACKUP"
    fi
    good "Database backup: $BACKUP"
  fi

  rm -f "$ENV_FILE"
  rm -rf "$DATA_DIR"
  good "Configuration and database removed"
fi

# ------------------------------------------------------------ dependencies

step "3/4  Dependencies and build"

REMOVE_DEPS=false
if [ "$PURGE" = "1" ] || [ "$KEEP_DATA" = "1" ]; then
  REMOVE_DEPS=true
elif [ -d "$BACKEND/node_modules" ] || [ -d "$FRONTEND/node_modules" ]; then
  ask_yes_no REMOVE_DEPS "Remove node_modules and the panel build?" y
fi

if [ "$REMOVE_DEPS" != "true" ]; then
  info "Leaving the dependencies untouched."
else
  rm -rf "$BACKEND/node_modules" "$FRONTEND/node_modules" "$FRONTEND/dist"
  good "node_modules and the panel build removed"
  info "To install again: ./setup.sh"
fi

# ------------------------------------------------------------------ summary

step "4/4  What stays on the system"

info "Node.js - left in place, other applications may use it."
info "  Remove manually (Debian/Ubuntu): sudo apt remove nodejs"
if [ -f /etc/apt/sources.list.d/mward-official.list ]; then
  info "The apt repository added during install stays - the system needs it:"
  info "  /etc/apt/sources.list.d/mward-official.list"
fi
if [ -f /etc/apt/sources.list.bak-mward ]; then
  info "Backup of the original sources.list: /etc/apt/sources.list.bak-mward"
fi
info "Project directory: $ROOT (delete it manually when no longer needed)"

printf "\n${B}Done.${R}\n"
if [ "$REMOVE_DATA" != "true" ]; then
  printf "  Database and configuration were kept - ./setup.sh brings everything back.\n\n"
else
  printf "  Application removed.\n\n"
fi
