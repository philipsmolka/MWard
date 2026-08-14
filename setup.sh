#!/usr/bin/env bash
#
# Mward - configuration and installation.
#
# Asks for the required details, writes backend/.env, installs dependencies,
# builds the panel and optionally installs a system service.
#
#   ./setup.sh                    - interactive mode
#   ./setup.sh --non-interactive  - use defaults and environment variables
#   ./setup.sh --skip-install     - skip npm install
#   ./setup.sh --skip-build       - skip building the panel
#   ./setup.sh --install-node     - install Node from NodeSource (needs root)
#   ./setup.sh --service          - install the system service right away (needs root)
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

# Bump on every change - the output then shows which copy of the script
# actually ran (a common confusion after copying files to a server).
SETUP_VERSION="2026-07-30.4"

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
BACKEND="$ROOT/backend"
FRONTEND="$ROOT/frontend/mward-frontend"
ENV_FILE="${MWARD_ENV_FILE:-$BACKEND/.env}"

INTERACTIVE=1
DO_INSTALL=1
DO_BUILD=1
DO_SERVICE=0
INSTALL_NODE=0

for arg in "$@"; do
  case "$arg" in
    --non-interactive) INTERACTIVE=0 ;;
    --skip-install) DO_INSTALL=0 ;;
    --skip-build) DO_BUILD=0 ;;
    --service) DO_SERVICE=1 ;;
    --install-node) INSTALL_NODE=1 ;;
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

# ------------------------------------------------------------------ helpers

random_secret() {
  if command -v openssl >/dev/null 2>&1; then
    openssl rand -hex "${1:-32}"
  else
    node -e "console.log(require('crypto').randomBytes(${1:-32}).toString('hex'))"
  fi
}

random_password() {
  if command -v openssl >/dev/null 2>&1; then
    openssl rand -base64 18 | tr -d '/+=' | cut -c1-16
  else
    node -e "console.log(require('crypto').randomBytes(12).toString('base64url'))"
  fi
}

# ask VARIABLE "question" "default"
ask() {
  local __var=$1 prompt=$2 default=${3:-} reply=""
  if [ "$INTERACTIVE" = "1" ]; then
    if [ -n "$default" ]; then
      read -r -p "  $prompt [$default]: " reply || true
    else
      read -r -p "  $prompt: " reply || true
    fi
  fi
  printf -v "$__var" '%s' "${reply:-$default}"
}

# ask_secret VARIABLE "question" - hidden input with confirmation
ask_secret() {
  local __var=$1 prompt=$2 first="" second=""
  while :; do
    read -rs -p "  $prompt: " first || true
    echo
    if [ -z "$first" ]; then
      warn "The value cannot be empty."
      continue
    fi
    if [ "${#first}" -lt 10 ]; then
      warn "At least 10 characters (got ${#first})."
      continue
    fi
    read -rs -p "  Repeat: " second || true
    echo
    if [ "$first" != "$second" ]; then
      warn "The values differ, try again."
      continue
    fi
    break
  done
  printf -v "$__var" '%s' "$first"
}

# ask_yes_no VARIABLE "question" "y|n"
ask_yes_no() {
  local __var=$1 prompt=$2 default=${3:-t} reply=""
  if [ "$INTERACTIVE" = "1" ]; then
    read -r -p "  $prompt [$( [ "$default" = t ] && echo 'T/n' || echo 't/N')]: " reply || true
  fi
  reply="${reply:-$default}"
  case "${reply,,}" in
    t | tak | y | yes) printf -v "$__var" '%s' "true" ;;
    *) printf -v "$__var" '%s' "false" ;;
  esac
}

esc() { printf '%s' "$1" | sed -e 's/\\/\\\\/g' -e 's/"/\\"/g'; }

# Distribution compatibility layer: package manager and init system.
# shellcheck source=lib/os.sh
. "$ROOT/lib/os.sh"

node_version_at_least() { # major minor
  local want_major=$1 want_minor=$2 major minor
  major=$(node -p 'process.versions.node.split(".")[0]')
  minor=$(node -p 'process.versions.node.split(".")[1]')
  [ "$major" -gt "$want_major" ] || { [ "$major" -eq "$want_major" ] && [ "$minor" -ge "$want_minor" ]; }
}

# ================================================================== start

printf "
${B}Mward - network access control (RADIUS MAB)${R}
"
printf "${DIM}Configuration and installation · setup.sh %s${R}\n" "$SETUP_VERSION"

for required in "$BACKEND/server.js" "$BACKEND/package.json"; do
  if [ ! -f "$required" ]; then
    fail "Missing $required - run setup from a directory with the complete project."
    exit 1
  fi
done

step "1/7  Node.js"

# Node is installed from NodeSource only with explicit consent and only as root,
# because it adds a repository to the system.
#
# Note: these functions are called as "install_node || ...", and in that context
# bash disables set -e inside the whole function body. Hence every step checks
# its own error - otherwise one failed command spills over and ends with the
# misleading "Unable to locate package nodejs".

# Does apt have anywhere to fetch packages from? After a netinst install without
# choosing a mirror, sources.list holds only a cdrom: entry - and then every
# install ends with "package has no installation candidate".
apt_has_network_sources() {
  if grep -rhE '^[[:space:]]*deb[[:space:]]' /etc/apt/sources.list /etc/apt/sources.list.d/*.list 2>/dev/null |
    grep -qvE '^[[:space:]]*deb[[:space:]]+cdrom:'; then
    return 0
  fi
  # deb822 format (Debian 13+, Ubuntu 24.04+)
  if grep -rhE '^[[:space:]]*URIs:' /etc/apt/sources.list.d/*.sources 2>/dev/null | grep -q 'http'; then
    return 0
  fi
  return 1
}

# Adds the official distribution repository. Called only with user consent.
add_official_apt_sources() {
  local id="" codename="" file=/etc/apt/sources.list.d/mward-official.list

  # shellcheck disable=SC1091
  [ -r /etc/os-release ] && . /etc/os-release
  id="${ID:-}"
  codename="${VERSION_CODENAME:-}"

  if [ -z "$codename" ]; then
    fail "Cannot tell the system version (no VERSION_CODENAME in /etc/os-release)."
    return 1
  fi

  case "$id" in
    debian)
      cat >"$file" <<EOF
deb http://deb.debian.org/debian ${codename} main
deb http://deb.debian.org/debian ${codename}-updates main
deb http://security.debian.org/debian-security ${codename}-security main
EOF
      ;;
    ubuntu)
      cat >"$file" <<EOF
deb http://archive.ubuntu.com/ubuntu ${codename} main universe
deb http://archive.ubuntu.com/ubuntu ${codename}-updates main universe
deb http://security.ubuntu.com/ubuntu ${codename}-security main universe
EOF
      ;;
    *)
      fail "Unknown distribution ($id) - add the repository manually."
      return 1
      ;;
  esac

  good "Added the ${id} ${codename} repository → $file"

  # A cdrom: entry on a server with no disc in the drive makes apt-get update
  # fail even though every other repository refreshed just fine.
  if grep -qE '^[[:space:]]*deb[[:space:]]+cdrom:' /etc/apt/sources.list 2>/dev/null; then
    cp /etc/apt/sources.list /etc/apt/sources.list.bak-mward
    sed -i -E 's|^([[:space:]]*deb[[:space:]]+cdrom:)|# \1|' /etc/apt/sources.list
    info "Disabled the cdrom: entries (backup in /etc/apt/sources.list.bak-mward)"
  fi
}

# Can the package be installed from the current repositories at all?
apt_can_install() {
  LC_ALL=C apt-cache policy "$1" 2>/dev/null |
    awk '/Candidate:/ { print $2; exit }' | grep -qv '(none)'
}

# Without this the user only sees "no installation candidate" and no reason why.
diagnose_apt() {
  fail "APT cannot download the required packages."
  if ! apt_has_network_sources; then
    info "Cause: /etc/apt/sources.list has no network repository."
    info "Typical after a netinst install where no mirror was selected."
    info "Manual fix (Debian, put your release in place of bookworm):"
    info "  echo 'deb http://deb.debian.org/debian bookworm main' | sudo tee /etc/apt/sources.list.d/debian.list"
    info "  sudo apt-get update"
  else
    info "Repositories are configured, so the problem is with downloading."
    info "Check the network and DNS:  ping -c1 deb.debian.org  ·  cat /etc/resolv.conf"
    info "When behind a proxy, configure it for apt in /etc/apt/apt.conf.d/proxy.conf"
  fi
}

# Shared apt preparation: repository plus a fresh package list.
apt_ready() {
  export DEBIAN_FRONTEND=noninteractive LC_ALL=C

  if ! apt_has_network_sources; then
    warn "APT has no network repository configured."
    info "That is what a netinst install without a mirror looks like."
    info "Without a repository nothing can be installed - neither curl nor Node."
    ask_yes_no FIX_SOURCES "Add the official distribution repository?" y
    if [ "$FIX_SOURCES" = "true" ]; then
      add_official_apt_sources || return 1
    else
      diagnose_apt
      return 1
    fi
  fi

  info "Refreshing the package list…"
  if ! apt-get update -qq; then
    # A single unreachable repository (cdrom, someone else's PPA) must not block
    # the install as long as the required packages are reachable anyway.
    if apt_can_install ca-certificates; then
      warn "apt-get update reported errors, but the packages are available - continuing."
    else
      fail "apt-get update failed."
      diagnose_apt
      return 1
    fi
  fi
}

install_node() {
  if [ "$(id -u)" != "0" ]; then
    fail "Instalacja Node wymaga roota. Uruchom: sudo ./setup.sh --install-node"
    return 1
  fi

  # apt is sometimes left without a network repository (netinst) - that has to be
  # fixed first; the other package managers are simply refreshed.
  if [ "$PKG_MANAGER" = "apt" ]; then
    apt_ready || return 1
  else
    info "Refreshing the package list…"
    pkg_refresh || warn "Refreshing the package list reported an error - carrying on."
  fi

  info "Installing Node ${NODE_VERSION} ($(pkg_manager_label))…"
  os_install_node || return 1
  good "Node $(node -v) installed"
}

# better-sqlite3 13 needs Node >= 22 and the panel build >= 22.18 - one threshold.
node_ok() { command -v node >/dev/null 2>&1 && node_version_at_least 22 18; }

if ! node_ok; then
  if command -v node >/dev/null 2>&1; then
    warn "Node $(node -v) is too old (22.18+ required)."
  else
    warn "Node.js not found."
  fi

  if [ "$INSTALL_NODE" = "0" ] && [ "$INTERACTIVE" = "1" ]; then
    ask_yes_no INSTALL_NODE_ANSWER "Install Node 22 LTS from the NodeSource repository?" y
    [ "$INSTALL_NODE_ANSWER" = "true" ] && INSTALL_NODE=1
  fi

  if [ "$INSTALL_NODE" = "1" ]; then
    install_node || exit 1
  else
    fail "Without Node.js there is nothing to run."
    info "The simplest option is to let the script handle it:"
    info "  sudo ./setup.sh"
    info ""
    info "Manually ($(pkg_manager_label)):"
    os_node_manual_hint
    exit 1
  fi

  node_ok || {
    fail "Node $(node -v 2>/dev/null || echo 'not available') is not enough - 22.18+ required."
    info "This distribution ships an older version. Options:"
    os_node_newer_hint
    exit 1
  }
fi
good "Node.js $(node -v)"

CAN_BUILD_FRONTEND=1

if ! command -v npm >/dev/null 2>&1; then
  fail "npm not found."
  exit 1
fi
good "npm $(npm -v)"

# ---------------------------------------------------------------- questions

step "2/7  Configuration"

KEEP_ENV=false
if [ -f "$ENV_FILE" ]; then
  warn "The file $ENV_FILE already exists."
  ask_yes_no KEEP_ENV "Keep the current configuration unchanged?" y
fi

if [ "$KEEP_ENV" = "true" ]; then
  info "Configuration left unchanged."
else
  ask HTTP_PORT "Panel and API port" "${HTTP_PORT:-3000}"
  ask RADIUS_AUTH_PORT "RADIUS auth port" "${RADIUS_AUTH_PORT:-1812}"
  ask RADIUS_ACCT_PORT "RADIUS accounting port" "${RADIUS_ACCT_PORT:-1813}"

  echo
  info "RADIUS shared secret - the same string goes into every switch configuration."
  if [ "$INTERACTIVE" = "1" ]; then
    ask_yes_no GENERATE_SECRET "Generate a random shared secret?" y
  else
    GENERATE_SECRET="${GENERATE_SECRET:-true}"
  fi
  if [ "$GENERATE_SECRET" = "true" ]; then
    RADIUS_SECRET="${RADIUS_SECRET:-$(random_secret 16)}"
    good "Shared secret: $RADIUS_SECRET"
  else
    ask_secret RADIUS_SECRET "RADIUS shared secret"
  fi

  echo
  info "Panel administrator account (there is no registration - this is the only one)."
  ask ADMIN_USERNAME "Administrator login" "${ADMIN_USERNAME:-admin}"
  if [ "$INTERACTIVE" = "1" ]; then
    ask_yes_no GENERATE_PASSWORD "Generate a random password?" n
  else
    GENERATE_PASSWORD="${GENERATE_PASSWORD:-true}"
  fi
  if [ "$GENERATE_PASSWORD" = "true" ]; then
    ADMIN_PASSWORD="${ADMIN_PASSWORD:-$(random_password)}"
    good "Administrator password: $ADMIN_PASSWORD"
    warn "Save it now - it will not be shown again."
  else
    ask_secret ADMIN_PASSWORD "Administrator password (at least 10 characters)"
  fi

  echo
  info "An Access-Request without Message-Authenticator makes it impossible to verify"
  info "the shared secret. Modern switches send it; disable only for old hardware."
  ask_yes_no REQUIRE_MESSAGE_AUTH "Require Message-Authenticator?" y

  echo
  ask_yes_no SERVE_PANEL "Serve the web panel from the same port as the API?" y
fi

# ------------------------------------------------------------- installation

step "3/7  Dependencies"

# better-sqlite3 is a native module. When no prebuilt binary matches the Node
# version, npm compiles it from source - which needs make, g++ and python3,
# none of which a minimal Debian carries.
ensure_build_tools() {
  if command -v make >/dev/null 2>&1 && command -v g++ >/dev/null 2>&1 &&
    command -v python3 >/dev/null 2>&1; then
    return 0
  fi

  if [ "$(id -u)" != "0" ]; then
    fail "Build tools for the SQLite module are missing (make, g++, python3)."
    info "Install them and run setup again:"
    info "  Debian/Ubuntu:  sudo apt install -y build-essential python3"
    info "  RHEL/Fedora:    sudo dnf install -y gcc-c++ make python3"
    info "  Alpine:         sudo apk add build-base python3"
    return 1
  fi

  info "Installing build tools ($(pkg_manager_label))…"
  if [ "$PKG_MANAGER" = "apt" ]; then
    apt_ready || return 1
  else
    pkg_refresh || true
  fi
  # shellcheck disable=SC2046
  pkg_install $(pkg_names_build_tools) || {
    fail "Could not install the build tools."
    [ "$PKG_MANAGER" = "apt" ] && diagnose_apt
    return 1
  }

  good "Build tools ready"
}

npm_install_backend() {
  # shellcheck disable=SC2046
  (cd "$BACKEND" && npm install --omit=dev --no-fund --no-audit $(os_npm_install_flags))     >"$INSTALL_LOG" 2>&1
}

# A plain "require" is not enough: a binary built for another libc loads fine
# and only crashes when a database is opened.
sqlite_works() {
  (cd "$BACKEND" && node -e "
    const Database = require('better-sqlite3');
    const db = new Database(':memory:');
    db.prepare('select 1 as x').get();
    db.close();
  ") >/dev/null 2>&1
}

INSTALL_LOG=$(mktemp)
trap 'rm -f "$INSTALL_LOG"' EXIT

if [ "$DO_INSTALL" = "1" ]; then
  info "backend…"
  if npm_install_backend; then
    good "Backend dependencies installed"
  elif grep -qE "gyp ERR|node-gyp|not found: make|prebuild" "$INSTALL_LOG"; then
    # Typical case: no prebuilt binary for this Node version and no compiler.
    warn "The SQLite module has to be compiled from source."
    ensure_build_tools || {
      tail -5 "$INSTALL_LOG" >&2
      exit 1
    }
    info "Retrying the installation…"
    if npm_install_backend; then
      good "Backend dependencies installed"
    else
      fail "Installing the backend dependencies failed:"
      tail -15 "$INSTALL_LOG" >&2
      exit 1
    fi
  else
    fail "Installing the backend dependencies failed:"
    tail -15 "$INSTALL_LOG" >&2
    exit 1
  fi
else
  info "Skipped (--skip-install)"
fi

if ! sqlite_works; then
  warn "The SQLite module misbehaves - rebuilding from source…"
  (cd "$BACKEND" && npm rebuild better-sqlite3 --build-from-source >/dev/null 2>&1) || true
  if ! sqlite_works; then
    fail "Could not get better-sqlite3 running on this system."
    info "Try: cd backend && npm rebuild better-sqlite3 --build-from-source"
    exit 1
  fi
fi
good "SQLite (better-sqlite3) works"

step "4/7  Web panel"

FRONTEND_DIST_VALUE=""
SHOULD_BUILD=0
if [ "$KEEP_ENV" = "true" ]; then
  info "Configuration unchanged - leaving the panel build alone."
  if grep -q '^FRONTEND_DIST=".\+"' "$ENV_FILE" 2>/dev/null; then
    FRONTEND_DIST_VALUE=$(sed -n 's/^FRONTEND_DIST="\(.*\)"$/\1/p' "$ENV_FILE")
  fi
elif [ "${SERVE_PANEL:-true}" != "true" ]; then
  info "The panel will not be served by the API (you run it separately)."
elif [ "$CAN_BUILD_FRONTEND" = "0" ]; then
  warn "Node too old to build the panel - skipping."
elif [ "$DO_BUILD" = "0" ]; then
  info "Skipped (--skip-build)"
  FRONTEND_DIST_VALUE="../frontend/mward-frontend/dist"
else
  SHOULD_BUILD=1
fi

if [ "$SHOULD_BUILD" = "1" ]; then
  info "installing panel dependencies…"
  (cd "$FRONTEND" && npm install --no-fund --no-audit >/dev/null)
  info "building…"
  (cd "$FRONTEND" && npm run build-only >/dev/null)
  FRONTEND_DIST_VALUE="../frontend/mward-frontend/dist"
  good "Panel built: $FRONTEND/dist"
fi

# ------------------------------------------------------------------- .env

step "5/7  Writing the configuration"

if [ "$KEEP_ENV" = "true" ]; then
  info "Leaving $ENV_FILE unchanged."
else
  JWT_SECRET="${JWT_SECRET:-$(random_secret 48)}"

  umask 077
  cat >"$ENV_FILE" <<EOF
# Generated by setup.sh $(date '+%Y-%m-%d %H:%M:%S')
# Restart the server after changing any value.

# --- HTTP / panel ---
HTTP_PORT=$HTTP_PORT
HTTP_HOST=0.0.0.0
FRONTEND_DIST="$(esc "$FRONTEND_DIST_VALUE")"

# --- JWT ---
JWT_SECRET="$(esc "$JWT_SECRET")"
JWT_EXPIRES_IN=8h

# --- Administrator account ---
# The password is applied on server start. Rotation: change it and restart.
# You may also clear ADMIN_PASSWORD - the account keeps the password from the database.
ADMIN_USERNAME="$(esc "$ADMIN_USERNAME")"
ADMIN_PASSWORD="$(esc "$ADMIN_PASSWORD")"

# --- RADIUS ---
RADIUS_SECRET="$(esc "$RADIUS_SECRET")"
RADIUS_HOST=0.0.0.0
RADIUS_AUTH_PORT=$RADIUS_AUTH_PORT
RADIUS_ACCT_PORT=$RADIUS_ACCT_PORT
RADIUS_ACCOUNTING=true
RADIUS_REQUIRE_MESSAGE_AUTH=$REQUIRE_MESSAGE_AUTH
RADIUS_STRICT_MAB_PASSWORD=false
RADIUS_MAC_ATTRIBUTES=User-Name,Calling-Station-Id

# --- Database ---
DB_FILE=./data/mward.sqlite
EOF
  chmod 600 "$ENV_FILE"
  good "Wrote $ENV_FILE (mode 600)"
fi

# ----------------------------------------------------------------- database

step "6/7  Database"

# SQLite is not a separate server - the database is a single file. It is created
# now (schema plus the admin account) so that any error shows up here and not
# only when the service starts.
if [ "$ENV_FILE" != "$BACKEND/.env" ]; then
  info "Unusual .env location - skipping database initialisation."
elif [ "$DO_INSTALL" = "0" ] && [ ! -d "$BACKEND/node_modules" ]; then
  info "No dependencies - the database will be created on first start."
else
  # The configured path may be relative to the backend directory - expand it.
  DB_PATH=$(cd "$BACKEND" && node -p "require('path').resolve(require('./src/config').db.file)")
  DB_EXISTED=0
  [ -f "$DB_PATH" ] && DB_EXISTED=1

  (cd "$BACKEND" && node -e "require('./src/db').ensureAdmin()" >/dev/null)

  if [ "$DB_EXISTED" = "1" ]; then
    good "Database ready: $DB_PATH (existing)"
  else
    good "Database created: $DB_PATH"
  fi
  info "Backing up the system = copying this file."
fi

# Setup run through sudo creates files as root while the application runs as the
# user - without this the service could not write the database or read the config.
if [ "$(id -u)" = "0" ] && [ -n "${SUDO_USER:-}" ]; then
  for owned in "$ENV_FILE" "$BACKEND/data" "$BACKEND/node_modules" \
    "$FRONTEND/node_modules" "$FRONTEND/dist"; do
    [ -e "$owned" ] && chown -R "$SUDO_USER" "$owned"
  done
  good "Application files now belong to $SUDO_USER"
fi

# ----------------------------------------------------------------- service

step "7/7  System service"

if [ "$INIT_SYSTEM" = "none" ]; then
  info "Neither systemd nor OpenRC detected - skipping."
  info "Manual start: ./start.sh"
else
  info "Detected init system: $INIT_SYSTEM"

  if [ "$DO_SERVICE" = "0" ] && [ "$INTERACTIVE" = "1" ]; then
    ask_yes_no DO_SERVICE_ANSWER "Install the service (autostart after reboot)?" y
    [ "$DO_SERVICE_ANSWER" = "true" ] && DO_SERVICE=1
  fi

  if [ "$DO_SERVICE" = "1" ]; then
    if [ "$(id -u)" = "0" ]; then
      os_service_install "$BACKEND" "${SUDO_USER:-$(id -un)}" || true
    else
      warn "Installing the service needs root. Run: sudo ./setup.sh --service"
    fi
  else
    info "Skipped. Manual start: ./start.sh"
  fi
fi

# ------------------------------------------------------------------ summary

PORT_SHOWN="${HTTP_PORT:-3000}"
printf "\n${B}Done.${R}\n"
printf "  Panel:  http://localhost:%s\n" "$PORT_SHOWN"
printf "  RADIUS: UDP %s (auth), %s (accounting)\n" "${RADIUS_AUTH_PORT:-1812}" "${RADIUS_ACCT_PORT:-1813}"
if [ "$KEEP_ENV" != "true" ]; then
  printf "  Login:  %s\n" "${ADMIN_USERNAME:-admin}"
  printf "  Put the RADIUS secret into the switch configuration.\n"
fi

printf "\n${B}How to run it${R}\n"
if os_service_exists; then
  printf "  The application runs in the background and starts after a reboot.\n"
  if [ "$INIT_SYSTEM" = "openrc" ]; then
    printf "  Status:    rc-service mward status\n"
    printf "  Restart:   rc-service mward restart\n"
  else
    printf "  Status:    systemctl status mward\n"
    printf "  Restart:   systemctl restart mward\n"
  fi
  printf "  Logs:      %s\n" "$(os_service_logs_hint)"
else
  printf "  In the background (recommended) - survives closing the terminal and reboots:\n"
  printf "      ./setup.sh --service --skip-install --skip-build\n"
  printf "  In the foreground - occupies the terminal, Ctrl+C stops it:\n"
  printf "      ./start.sh\n"
fi
printf "\n  Tests: cd backend && npm test\n\n"
