# Mward — network access control

A RADIUS server implementing **MAC Authentication Bypass** together with an admin panel.
The switch asks about the MAC address of the device plugged into a port, the server looks it
up in SQLite and answers `Access-Accept` or `Access-Reject`.

Everything runs as **one process**: the API, the web panel and the RADIUS server. No external
database, no broker, no containers — installation is a single script.

```
switch --- RADIUS UDP 1812 ---> [ Mward ] ---> SQLite
                                    |
browser ------- HTTP 3000 ---------/
```

## What it does

- **Port authentication** — access decided from a list of MAC addresses, with a readable
  rejection reason in the reply and in the history.
- **Any MAC spelling** — `aabbccddeeff`, `aabb.ccdd.eeff`, `aa-bb-cc-dd-ee-ff`,
  `AA:BB:CC:DD:EE:FF`, an address with a realm or an SSID suffix. No need to align the
  settings of switches from different vendors.
- **Admin panel** — add and disable addresses, device categories, a "last seen" column with
  the switch address and port number.
- **Authentication history** — including the raw value the switch sent and the attribute the
  MAC was read from. That is how you find out why a new device model does not work.
- **Switch inventory** — a graphical port view where each port can carry a wall socket number
  and shows the latest authentication from that socket.
- **Optional dynamic VLANs** (RFC 3580) — membership follows the MAC address, not the socket.
- **Deployment scripts** — install, update, move to another server and uninstall, each with a
  backup and questions instead of surprises.

## Documentation

| Document | Content |
| --- | --- |
| [INSTALL.md](INSTALL.md) | step-by-step installation, switch configuration, end-to-end test |
| [backend/README.md](backend/README.md) | API, database schema, MAC conventions, server configuration |
| [frontend/mward-frontend/README.md](frontend/mward-frontend/README.md) | panel: building, structure, behaviour |
| [SECURITY.md](SECURITY.md) | what the application protects, what it does not, deployment advice |
| [CHANGELOG.md](CHANGELOG.md) | release history |

## Installation (Linux)

```bash
sudo ./setup.sh
```

The full walkthrough — from an empty server through switch configuration to a working test —
lives in [INSTALL.md](INSTALL.md). A summary follows.

The script asks for everything it needs: panel port, RADIUS ports, shared secret (it can
generate one), administrator login and password, whether `Message-Authenticator` is required
and whether the panel should be served from the same port. Running `./start.sh` without a
configuration launches setup on its own, so the first run always asks.

What it does, step by step:

| Step | What happens |
| --- | --- |
| 1. Node.js | checks the version; when missing or too old it **offers to install** Node 22 LTS from NodeSource (pulling in `curl`, `gnupg`, `ca-certificates` as well) |
| 2. Configuration | asks the questions; an existing `.env` can be kept untouched |
| 3. Dependencies | `npm install` in the backend; when the SQLite module needs compiling it **adds** `build-essential` and `python3` and retries |
| 4. Web panel | `npm install` and a frontend build into `dist/` |
| 5. Configuration | writes `backend/.env` with mode 600 and generates `JWT_SECRET` |
| 6. Database | creates the database file, the schema and the administrator account |
| 7. Service | offers a system service with autostart |

Steps 1 and 3 install system packages, so on a clean machine run `sudo ./setup.sh`.
Without root the script installs nothing outside the application directory — it prints the
commands to paste instead.

The database needs no installation — SQLite is a library compiled into the application, not a
separate server. The whole database is one file: `backend/data/mward.sqlite`.

If you prefer to install Node yourself — remember that a minimal Debian has no `curl`:

```bash
sudo apt update && sudo apt install -y curl && curl -fsSL https://deb.nodesource.com/setup_22.x | sudo -E bash - && sudo apt install -y nodejs
```

Node **22.18+** is required — that is what the native SQLite module and the panel build need.
Setup checks the version and stops with a hint when the distribution ships an older one.

Tested on Debian 12, Fedora 40 and Alpine 3.21+. Supported package managers: `apt`, `dnf`,
`yum`, `pacman`, `zypper`, `apk`; init systems: systemd and OpenRC.

### Running it

```bash
./start.sh
```

Panel: `http://server-address:3000`, log in with the credentials from setup.

### As a system service

```bash
sudo ./setup.sh --service
```

```bash
sudo systemctl status mward
```

```bash
journalctl -u mward -f
```

The service starts automatically after a reboot.

### Firewall

```bash
sudo ufw allow 1812/udp && sudo ufw allow 1813/udp && sudo ufw allow 3000/tcp
```

Port 3000 is worth restricting to the management network, and 1812/1813 to switch addresses.

## Uninstalling

```bash
sudo ./uninstall.sh
```

It shows what it found (service, configuration, database with its size, dependencies), asks
about every step separately and **backs the database up before removing it**.

| Variant | Effect |
| --- | --- |
| `sudo ./uninstall.sh --keep-data` | removes the service and `node_modules`, keeps `.env` and the database — `./setup.sh` brings it all back |
| `sudo ./uninstall.sh --purge` | removes everything including configuration and database (a backup is still made) |
| `--yes` | no questions, for automation; requires `--purge` or `--keep-data` |
| `--no-backup` | skips the database backup |

The script does **not** uninstall Node.js (other applications may use it), does not remove apt
repositories added during installation (the system needs them) and does not delete the project
directory — it prints what is left and how to remove it manually.

## When installation fails

| Symptom | Cause and fix |
| --- | --- |
| `package curl has no installation candidate` | No mirror was selected during system installation, so apt has no network repository. Setup detects this and offers to add the official repository — accept, and it handles the rest |
| `E: Unable to locate package nodejs` | Same cause; run setup again (the header has to read `setup.sh 2026-07-30.4` or newer) |
| `not found: make` from `better-sqlite3` | Build tools missing; setup adds them when run with `sudo` |
| `Installing Node needs root` | `sudo ./setup.sh` |

Manual repository fix on Debian (put your release in place of `bookworm`):

```bash
echo 'deb http://deb.debian.org/debian bookworm main' | sudo tee /etc/apt/sources.list.d/debian.list && sudo apt-get update
```

The header printed by setup carries the script version — worth checking when an older copy
ended up on the server.

## Switch configuration

Every switch needs the server address, the ports and **the same shared secret** you entered
during setup. Cisco IOS:

```
radius server MWARD
 address ipv4 10.0.0.5 auth-port 1812 acct-port 1813
 key YOUR_SHARED_SECRET
```

The MAC spelling does not matter — the server recognises the conventions of all common
vendors. Details: [backend/README.md](backend/README.md#mac-address-conventions).

## Day-to-day operation

| Task | How |
| --- | --- |
| Add or remove a MAC | web panel, "MAC addresses" tab |
| Switch and wall socket inventory | web panel, "Switches" tab |
| Find out why a device cannot get on the network | panel, "History" tab |
| Change the administrator password | new `ADMIN_PASSWORD` in `backend/.env` plus a restart |
| Change the shared secret | `RADIUS_SECRET` in `backend/.env`, restart, update the switches |
| Dynamic VLAN assignment | `RADIUS_SEND_VLAN=true` in `backend/.env` plus a restart — the VLAN field appears in the panel |
| Reconfigure | `./setup.sh` (asks before overwriting an existing `.env`) |
| Backup | `./migrate.sh export` or copying `backend/data/mward.sqlite` |
| Update | `sudo ./update.sh` (database backup, dependencies, panel, migrations, restart) |
| Move to another server | `./migrate.sh export` → `./migrate.sh import` |
| Uninstall | `sudo ./uninstall.sh` (asks about every step, backs the database up) |

## Layout

| Directory | Content |
| --- | --- |
| [backend/](backend/) | RADIUS server, API, database — [documentation](backend/README.md) |
| [frontend/mward-frontend/](frontend/mward-frontend/) | Vue 3 panel — [documentation](frontend/mward-frontend/README.md) |
| [lib/os.sh](lib/os.sh) | compatibility layer: package managers and init systems |
| [setup.sh](setup.sh) | configuration and installation |
| [start.sh](start.sh) | start (runs setup when there is no configuration) |
| [update.sh](update.sh) | environment update (dependencies, panel, migrations, restart) |
| [migrate.sh](migrate.sh) | export and import of the database together with the configuration |
| [uninstall.sh](uninstall.sh) | uninstall with a database backup |

## Tests

```bash
npm test
```

145 tests: MAC format recognition, administrator account, schema migrations, the HTTP API and
the RADIUS server (real UDP packets). They run against an isolated instance — production
configuration and data are never touched.

## Requirements

- Linux with Node.js **22.18+** (setup can install it)
- a managed switch supporting MAC Authentication Bypass
- roughly 60 MB for the application; the database grows with the history

## Licence

[MIT](LICENSE). The project uses Node.js, Express, better-sqlite3, node-radius and Vue 3 —
each under its own open source licence.

## Development mode

Backend and panel separately, with hot reload:

```bash
npm run dev:backend
```

```bash
npm run dev:frontend
```

The development panel listens on port 5173 and proxies `/api` to the backend.
