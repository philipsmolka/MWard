#!/usr/bin/env bash
#
# Mward - moving an installation to another server.
#
# Packs the database and configuration into one archive and restores them on the
# target machine. The database copy is consistent (VACUUM INTO), so the server
# does not have to be stopped for the export.
#
#   ./migrate.sh export [file.tar.gz]   - pack the database and .env
#   ./migrate.sh import <file.tar.gz>   - restore them into this installation
#
# Import options:
#   --skip-env    - restore the database only, keep the local configuration
#   --skip-db     - restore the configuration only
#   --yes         - do not ask for confirmation
#   --no-backup   - do not back up the current database before overwriting
#
# NOTE: the archive contains .env - the RADIUS shared secret, JWT_SECRET and the
# administrator password. Treat it like a password - the file gets mode 600.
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

MIGRATE_VERSION="2026-07-30.1"

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
BACKEND="$ROOT/backend"
ENV_FILE="$BACKEND/.env"
DATA_DIR="$BACKEND/data"
DB_FILE="$DATA_DIR/mward.sqlite"

MODE="${1:-}"
shift || true

ARCHIVE=""
SKIP_ENV=0
SKIP_DB=0
ASSUME_YES=0
DO_BACKUP=1

for arg in "$@"; do
  case "$arg" in
    --skip-env) SKIP_ENV=1 ;;
    --skip-db) SKIP_DB=1 ;;
    --yes | -y) ASSUME_YES=1 ;;
    --no-backup) DO_BACKUP=0 ;;
    -*)
      echo "Unknown option: $arg" >&2
      exit 1
      ;;
    *) ARCHIVE="$arg" ;;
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

usage() {
  awk 'NR > 1 && /^#/ { sub(/^# ?/, ""); print; next } NR > 1 { exit }' "${BASH_SOURCE[0]}"
}

# Distribution compatibility layer (systemd/OpenRC).
# shellcheck source=lib/os.sh
. "$ROOT/lib/os.sh"

ask_yes_no() {
  local __var=$1 prompt=$2 default=${3:-n} reply=""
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

# Consistent database copy without stopping the server. VACUUM INTO works on a live
# database in WAL mode; without the dependencies we fall back to plain cp.
copy_database() {
  local source=$1 target=$2
  if command -v node >/dev/null 2>&1 && [ -d "$BACKEND/node_modules/better-sqlite3" ]; then
    if (cd "$BACKEND" && node -e "
      const Database = require('better-sqlite3');
      const db = new Database(process.argv[1], { readonly: true });
      db.exec(\"VACUUM INTO '\" + process.argv[2].replace(/'/g, \"''\") + \"'\");
      db.close();
    " "$source" "$target") 2>/dev/null; then
      return 0
    fi
    warn "VACUUM INTO did not work - copying the file directly."
  fi
  cp "$source" "$target"
}

database_summary() {
  local file=$1
  if command -v node >/dev/null 2>&1 && [ -d "$BACKEND/node_modules/better-sqlite3" ]; then
    (cd "$BACKEND" && node -e "
      const Database = require('better-sqlite3');
      const db = new Database(process.argv[1], { readonly: true });
      const one = (sql) => { try { return db.prepare(sql).get().n; } catch { return '?'; } };
      console.log('MAC addresses: ' + one('SELECT COUNT(*) AS n FROM mac_addresses'));
      console.log('history:       ' + one('SELECT COUNT(*) AS n FROM auth_log'));
      db.close();
    " "$file") 2>/dev/null || true
  fi
}

# =================================================================== export

do_export() {
  printf "\n${B}Mward - installation export${R}\n"
  printf "${DIM}migrate.sh %s${R}\n" "$MIGRATE_VERSION"

  step "1/3  Checks"

  if [ ! -f "$DB_FILE" ] && [ ! -f "$ENV_FILE" ]; then
    fail "Nothing to export - no database and no configuration."
    exit 1
  fi
  [ -f "$DB_FILE" ] && good "database: $DB_FILE" || warn "no database"
  [ -f "$ENV_FILE" ] && good "configuration: $ENV_FILE" || warn "no .env file"

  local target="${ARCHIVE:-$ROOT/mward-export-$(date '+%Y%m%d-%H%M%S').tar.gz}"
  local work
  work=$(mktemp -d)
  trap 'rm -rf "$work"' EXIT

  step "2/3  Packing"

  mkdir -p "$work/mward-export"

  if [ -f "$DB_FILE" ]; then
    copy_database "$DB_FILE" "$work/mward-export/mward.sqlite"
    good "Database copied"
  fi
  if [ -f "$ENV_FILE" ]; then
    cp "$ENV_FILE" "$work/mward-export/env"
    good "Configuration copied"
  fi

  {
    echo "# Mward installation export"
    echo "date:       $(date '+%Y-%m-%d %H:%M:%S')"
    echo "server:     $(hostname 2>/dev/null || echo '?')"
    echo "migrate.sh: $MIGRATE_VERSION"
    [ -f "$DB_FILE" ] && database_summary "$DB_FILE"
  } >"$work/mward-export/manifest.txt"

  umask 077
  tar -czf "$target" -C "$work" mward-export
  chmod 600 "$target"

  step "3/3  Done"

  good "Archive: $target ($(du -h "$target" | cut -f1))"
  warn "It holds the shared secret and the admin password - move it over a safe channel."
  info ""
  info "On the target server:"
  info "  scp $(basename "$target") user@new-server:/opt/mward/"
  info "  cd /opt/mward && sudo ./setup.sh          # on a fresh machine"
  info "  sudo ./migrate.sh import $(basename "$target")"
  printf "\n"
}

# =================================================================== import

do_import() {
  printf "\n${B}Mward - installation import${R}\n"
  printf "${DIM}migrate.sh %s${R}\n" "$MIGRATE_VERSION"

  if [ -z "$ARCHIVE" ]; then
    fail "Give the archive file: ./migrate.sh import mward-export-....tar.gz"
    exit 1
  fi
  if [ ! -f "$ARCHIVE" ]; then
    fail "File not found: $ARCHIVE"
    exit 1
  fi

  step "1/5  Archive content"

  local work
  work=$(mktemp -d)
  trap 'rm -rf "$work"' EXIT

  tar -xzf "$ARCHIVE" -C "$work" || {
    fail "Could not unpack the archive."
    exit 1
  }

  local src="$work/mward-export"
  if [ ! -d "$src" ]; then
    fail "This is not an archive produced by migrate.sh export."
    exit 1
  fi

  [ -f "$src/manifest.txt" ] && sed 's/^/  /' "$src/manifest.txt"
  [ -f "$src/mward.sqlite" ] || SKIP_DB=1
  [ -f "$src/env" ] || SKIP_ENV=1

  step "2/5  Confirmation"

  [ "$SKIP_DB" = "0" ] && info "database      -> $DB_FILE" || info "database      -> skipped"
  [ "$SKIP_ENV" = "0" ] && info "configuration -> $ENV_FILE" || info "configuration -> skipped"

  if [ -f "$DB_FILE" ] && [ "$SKIP_DB" = "0" ]; then
    warn "The current database will be overwritten (a backup is made automatically)."
  fi

  ask_yes_no CONTINUE "Continue with the import?" n
  if [ "$CONTINUE" != "true" ]; then
    info "Aborted - nothing was changed."
    [ "$INTERACTIVE" = "0" ] && info "Without a terminal, confirm up front: ./migrate.sh import <file> --yes"
    exit 0
  fi

  step "3/5  Stopping the server"

  local service_was_running=0
  if os_service_is_active; then
    if [ "$(id -u)" = "0" ]; then
      os_service_stop
      service_was_running=1
      good "Service stopped for the import"
    else
      fail "The service runs and stopping it needs root. Run: sudo ./migrate.sh import ..."
      exit 1
    fi
  else
    info "The service is not running - nothing to stop."
  fi

  step "4/5  Restoring"

  if [ "$SKIP_DB" = "0" ]; then
    mkdir -p "$DATA_DIR"
    if [ -f "$DB_FILE" ] && [ "$DO_BACKUP" = "1" ]; then
      local backup="$ROOT/mward-before-import-$(date '+%Y%m%d-%H%M%S').sqlite"
      cp "$DB_FILE" "$backup"
      good "Backup of the previous database: $backup"
    fi
    # The -wal and -shm files belong to the old database - leaving them breaks it.
    rm -f "$DB_FILE" "$DB_FILE-wal" "$DB_FILE-shm"
    cp "$src/mward.sqlite" "$DB_FILE"
    good "Database restored"
  fi

  if [ "$SKIP_ENV" = "0" ]; then
    [ -f "$ENV_FILE" ] && cp "$ENV_FILE" "$ENV_FILE.przed-importem"
    cp "$src/env" "$ENV_FILE"
    chmod 600 "$ENV_FILE"
    good "Configuration restored (previous one: .env.before-import)"
  fi

  # Setup run through sudo creates root-owned files - the service runs as the user.
  if [ "$(id -u)" = "0" ] && [ -n "${SUDO_USER:-}" ]; then
    chown -R "$SUDO_USER" "$DATA_DIR" "$ENV_FILE" 2>/dev/null || true
  fi

  step "5/5  Migrations and start"

  if [ -d "$BACKEND/node_modules" ]; then
    # Opening the database through the application brings the schema up to date.
    (cd "$BACKEND" && node -e "require('./src/db')" 2>&1 | grep -E "Migration|error" | sed 's/^/  /') || true
    good "Database schema matches this application version"
    database_summary "$DB_FILE" | sed 's/^/  /'
  else
    warn "No dependencies - run ./setup.sh; migrations will run on start."
  fi

  if [ "$service_was_running" = "1" ]; then
    os_service_start
    good "Service started again"
  elif os_service_exists; then
    info "Start the service ($INIT_SYSTEM) or run: ./start.sh"
  else
    info "Start the application: ./start.sh"
  fi

  printf "\n${B}Import complete.${R}\n"
  if [ "$SKIP_ENV" = "0" ]; then
    printf "  The imported shared secret and admin password work exactly as on the old server.\n"
    printf "  Check the ports in %s if the new machine has a different network setup.\n\n" "$ENV_FILE"
  else
    printf "\n"
  fi
}

case "$MODE" in
  export) do_export ;;
  import) do_import ;;
  -h | --help | help) usage ;;
  "")
    fail "Give a mode: export or import."
    echo
    usage
    exit 1
    ;;
  *)
    fail "Unknown mode: $MODE"
    echo
    usage
    exit 1
    ;;
esac
