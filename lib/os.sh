# shellcheck shell=bash
#
# Distribution compatibility layer - shared by setup.sh, update.sh and uninstall.sh.
# The file is sourced with `. lib/os.sh`, never executed on its own.
#
# The calling script has to define info, good, warn and fail beforehand.
#
# Supported package managers: apt, dnf, yum, pacman, zypper, apk.
# Supported init systems: systemd and OpenRC; with neither present the scripts
# explain how to start the application manually.

NODE_VERSION="${NODE_VERSION:-22}"

# --------------------------------------------------------- package manager

detect_pkg_manager() {
  for candidate in apt-get dnf yum pacman zypper apk; do
    if command -v "$candidate" >/dev/null 2>&1; then
      case "$candidate" in
        apt-get) echo apt ;;
        *) echo "$candidate" ;;
      esac
      return 0
    fi
  done
  echo none
}

PKG_MANAGER="${PKG_MANAGER:-$(detect_pkg_manager)}"

pkg_manager_label() {
  case "$PKG_MANAGER" in
    apt) echo "apt (Debian/Ubuntu)" ;;
    dnf) echo "dnf (Fedora/RHEL 8+)" ;;
    yum) echo "yum (CentOS/RHEL 7)" ;;
    pacman) echo "pacman (Arch/Manjaro)" ;;
    zypper) echo "zypper (openSUSE/SLES)" ;;
    apk) echo "apk (Alpine)" ;;
    *) echo "nieznany" ;;
  esac
}

pkg_refresh() {
  case "$PKG_MANAGER" in
    apt) DEBIAN_FRONTEND=noninteractive apt-get update -qq ;;
    dnf | yum) "$PKG_MANAGER" makecache -q ;;
    pacman) pacman -Sy --noconfirm >/dev/null ;;
    zypper) zypper --non-interactive refresh >/dev/null ;;
    apk) apk update >/dev/null ;;
    *) return 1 ;;
  esac
}

pkg_install() {
  case "$PKG_MANAGER" in
    apt) DEBIAN_FRONTEND=noninteractive apt-get install -y -qq "$@" >/dev/null ;;
    dnf | yum) "$PKG_MANAGER" install -y -q "$@" >/dev/null ;;
    pacman) pacman -S --noconfirm --needed "$@" >/dev/null ;;
    zypper) zypper --non-interactive install -y "$@" >/dev/null ;;
    apk) apk add --no-cache "$@" >/dev/null ;;
    *) return 1 ;;
  esac
}

# Package names differ between distributions - map roles to names.
pkg_names_build_tools() {
  case "$PKG_MANAGER" in
    apt) echo "build-essential python3" ;;
    dnf | yum) echo "gcc-c++ make python3" ;;
    pacman) echo "base-devel python" ;;
    zypper) echo "gcc-c++ make python3" ;;
    apk) echo "build-base python3" ;;
  esac
}

pkg_names_download_tools() {
  case "$PKG_MANAGER" in
    apt) echo "ca-certificates curl gnupg" ;;
    dnf | yum) echo "ca-certificates curl gnupg2" ;;
    pacman) echo "ca-certificates curl gnupg" ;;
    zypper) echo "ca-certificates curl gpg2" ;;
    apk) echo "ca-certificates curl gnupg" ;;
  esac
}

# Alpine and other musl distributions: prebuilt binaries of native npm modules
# are built against glibc. They load fine but segfault on first use,
# so there we force a build from source.
os_is_musl() {
  [ -n "$(echo /lib/ld-musl-*.so.1 2>/dev/null | grep -v '\*')" ] ||
    (ldd --version 2>&1 | grep -qi musl)
}

os_npm_install_flags() {
  os_is_musl && echo "--build-from-source"
}

# ------------------------------------------------------------------ Node.js

# NodeSource covers the deb and rpm families. Arch, openSUSE and Alpine carry
# a recent enough Node in their own repositories, so there we use the system package.
install_node_nodesource_deb() {
  install -d -m 0755 /etc/apt/keyrings || return 1
  rm -f /etc/apt/keyrings/nodesource.gpg
  curl -fsSL https://deb.nodesource.com/gpgkey/nodesource-repo.gpg.key |
    gpg --dearmor -o /etc/apt/keyrings/nodesource.gpg || {
    fail "Could not download the NodeSource key."
    return 1
  }
  chmod a+r /etc/apt/keyrings/nodesource.gpg
  echo "deb [signed-by=/etc/apt/keyrings/nodesource.gpg] https://deb.nodesource.com/node_${NODE_VERSION}.x nodistro main" \
    >/etc/apt/sources.list.d/nodesource.list
  pkg_refresh || return 1
  pkg_install nodejs || return 1
}

install_node_nodesource_rpm() {
  curl -fsSL "https://rpm.nodesource.com/setup_${NODE_VERSION}.x" -o /tmp/nodesource_setup.sh || {
    fail "Could not download the NodeSource script."
    return 1
  }
  bash /tmp/nodesource_setup.sh >/dev/null 2>&1 || {
    fail "The NodeSource script failed."
    rm -f /tmp/nodesource_setup.sh
    return 1
  }
  rm -f /tmp/nodesource_setup.sh
  pkg_install nodejs || return 1
}

install_node_native() {
  case "$PKG_MANAGER" in
    pacman) pkg_install nodejs npm ;;
    zypper) pkg_install "nodejs${NODE_VERSION}" "npm${NODE_VERSION}" || pkg_install nodejs npm ;;
    apk)
      # Alpine 3.20 and older ship Node 20 - not enough for
      # better-sqlite3 13. In that case try the nodejs-current package.
      pkg_install nodejs npm || return 1
      if ! node -e "process.exit(Number(process.versions.node.split('.')[0]) >= 22 ? 0 : 1)" 2>/dev/null; then
        warn "The Alpine repository has Node $(node -v) - trying nodejs-current…"
        pkg_install nodejs-current npm || true
      fi
      ;;
    *) return 1 ;;
  esac
}

# What to do when the distribution repository has no recent enough Node.
os_node_newer_hint() {
  case "$PKG_MANAGER" in
    apk)
      info "  - Alpine 3.21 or newer (ships Node 22)"
      info "  - or: apk add nodejs-current npm"
      ;;
    zypper) info "  - zypper install nodejs22 npm22 (devel:languages:nodejs repository)" ;;
    pacman) info "  - pacman -Syu (Arch usually ships the newest Node)" ;;
    *)
      info "  - NodeSource: https://github.com/nodesource/distributions"
      info "  - or nvm: https://github.com/nvm-sh/nvm"
      ;;
  esac
}

os_install_node() {
  case "$PKG_MANAGER" in
    apt)
      pkg_install $(pkg_names_download_tools) || return 1
      install_node_nodesource_deb || return 1
      ;;
    dnf | yum)
      pkg_install $(pkg_names_download_tools) || return 1
      install_node_nodesource_rpm || return 1
      ;;
    pacman | zypper | apk)
      install_node_native || return 1
      ;;
    *)
      fail "Unknown package manager - install Node ${NODE_VERSION}+ manually."
      return 1
      ;;
  esac

  hash -r
  command -v node >/dev/null 2>&1 || {
    fail "Package installed, but the node command is still missing from PATH."
    return 1
  }
}

# Manual installation hint for users who decline the automatic route.
os_node_manual_hint() {
  case "$PKG_MANAGER" in
    apt)
      info "  sudo apt update && sudo apt install -y curl"
      info "  curl -fsSL https://deb.nodesource.com/setup_${NODE_VERSION}.x | sudo -E bash -"
      info "  sudo apt install -y nodejs"
      ;;
    dnf | yum)
      info "  curl -fsSL https://rpm.nodesource.com/setup_${NODE_VERSION}.x | sudo bash -"
      info "  sudo $PKG_MANAGER install -y nodejs"
      ;;
    pacman) info "  sudo pacman -S nodejs npm" ;;
    zypper) info "  sudo zypper install nodejs${NODE_VERSION} npm${NODE_VERSION}" ;;
    apk) info "  sudo apk add nodejs npm" ;;
    *) info "  https://nodejs.org/en/download" ;;
  esac
}

# --------------------------------------------------------------- init system

detect_init() {
  if [ -d /run/systemd/system ] && command -v systemctl >/dev/null 2>&1; then
    echo systemd
  elif command -v rc-update >/dev/null 2>&1 && [ -d /etc/init.d ]; then
    echo openrc
  else
    echo none
  fi
}

INIT_SYSTEM="${INIT_SYSTEM:-$(detect_init)}"

SYSTEMD_UNIT=/etc/systemd/system/mward.service
OPENRC_SCRIPT=/etc/init.d/mward

# os_service_install BACKEND_DIR USER
os_service_install() {
  local backend=$1 user=$2 node_bin
  node_bin="$(command -v node)"

  case "$INIT_SYSTEM" in
    systemd)
      cat >"$SYSTEMD_UNIT" <<EOF
[Unit]
Description=Mward - serwer RADIUS MAB i panel administracyjny
After=network.target

[Service]
Type=simple
User=$user
WorkingDirectory=$backend
ExecStart=$node_bin $backend/server.js
Restart=on-failure
RestartSec=5
NoNewPrivileges=true
PrivateTmp=true
ProtectSystem=full
ReadWritePaths=$backend/data

[Install]
WantedBy=multi-user.target
EOF
      systemctl daemon-reload
      systemctl enable --now mward.service
      good "mward.service enabled (User=$user)"
      info "Logs: journalctl -u mward -f"
      ;;

    openrc)
      cat >"$OPENRC_SCRIPT" <<EOF
#!/sbin/openrc-run

name="mward"
description="Mward - serwer RADIUS MAB i panel administracyjny"

command="$node_bin"
command_args="$backend/server.js"
command_background=true
command_user="$user"
directory="$backend"
pidfile="/run/mward.pid"
output_log="/var/log/mward.log"
error_log="/var/log/mward.log"

depend() {
  need net
}
EOF
      chmod +x "$OPENRC_SCRIPT"
      rc-update add mward default >/dev/null 2>&1 || true
      rc-service mward restart >/dev/null 2>&1 || rc-service mward start >/dev/null 2>&1 || true
      good "mward service (OpenRC) enabled (user=$user)"
      info "Logs: tail -f /var/log/mward.log"
      ;;

    *)
      warn "Neither systemd nor OpenRC detected - no service installed."
      info "Manual start: ./start.sh"
      return 1
      ;;
  esac
}

os_service_exists() {
  case "$INIT_SYSTEM" in
    systemd) [ -f "$SYSTEMD_UNIT" ] ;;
    openrc) [ -f "$OPENRC_SCRIPT" ] ;;
    *) return 1 ;;
  esac
}

os_service_is_active() {
  case "$INIT_SYSTEM" in
    systemd) systemctl is-active --quiet mward.service 2>/dev/null ;;
    openrc) rc-service mward status >/dev/null 2>&1 ;;
    *) return 1 ;;
  esac
}

os_service_stop() {
  case "$INIT_SYSTEM" in
    systemd) systemctl stop mward.service 2>/dev/null || true ;;
    openrc) rc-service mward stop >/dev/null 2>&1 || true ;;
  esac
}

os_service_start() {
  case "$INIT_SYSTEM" in
    systemd) systemctl start mward.service ;;
    openrc) rc-service mward start >/dev/null 2>&1 ;;
    *) return 1 ;;
  esac
}

os_service_restart() {
  case "$INIT_SYSTEM" in
    systemd) systemctl restart mward.service ;;
    openrc) rc-service mward restart >/dev/null 2>&1 ;;
    *) return 1 ;;
  esac
}

os_service_remove() {
  case "$INIT_SYSTEM" in
    systemd)
      systemctl stop mward.service 2>/dev/null || true
      systemctl disable mward.service 2>/dev/null || true
      rm -f "$SYSTEMD_UNIT"
      systemctl daemon-reload 2>/dev/null || true
      systemctl reset-failed mward.service 2>/dev/null || true
      ;;
    openrc)
      rc-service mward stop >/dev/null 2>&1 || true
      rc-update del mward default >/dev/null 2>&1 || true
      rm -f "$OPENRC_SCRIPT"
      ;;
  esac
}

os_service_logs_hint() {
  case "$INIT_SYSTEM" in
    systemd) echo "journalctl -u mward -f" ;;
    openrc) echo "tail -f /var/log/mward.log" ;;
    *) echo "./start.sh" ;;
  esac
}
