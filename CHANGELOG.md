# Changelog

The format follows [Keep a Changelog](https://keepachangelog.com/en/1.1.0/) and the project
adheres to [Semantic Versioning](https://semver.org/).

## [1.0.0] — 2026-08-03

First production release.

### RADIUS server

- MAC Authentication Bypass on UDP 1812: `Access-Accept` for addresses in the database,
  `Access-Reject` with a reason for everything else.
- MAC address recognition in any vendor convention (`aabbccddeeff`, `aabb.ccdd.eeff`,
  `aa-bb-cc-dd-ee-ff`, `AA:BB:CC:DD:EE:FF`), including a realm or an SSID suffix; read from
  `User-Name` or `Calling-Station-Id`, with a configurable attribute list.
- Shared secret verification through `Message-Authenticator` (RFC 5080); packets without the
  attribute are rejected by default.
- Accounting listener on UDP 1813 with cryptographic packet verification.
- Optional dynamic VLAN assignment (RFC 3580), disabled by default.

### Admin panel

- JWT login, a single administrator account driven by configuration.
- MAC addresses: adding, editing, deleting, device categories with a filter, one-click status
  toggle, a "last seen" column with switch address and port number.
- Authentication history with the raw value from the packet and the source attribute, with
  auto refresh.
- Switches: device inventory with a graphical port view and wall socket assignment; each port
  shows the latest authentication from that socket.

### Deployment

- `setup.sh` — installation that asks for the required details, installs Node.js and build
  tools, creates the database and the system service.
- `update.sh`, `migrate.sh` (export/import), `uninstall.sh`, `start.sh`.
- Support for `apt`, `dnf`, `yum`, `pacman`, `zypper`, `apk` as well as systemd and OpenRC.
- Automatic schema migrations on start.

### Tests

145 tests running against an isolated instance: MAC format recognition, administrator account,
schema migrations, the HTTP API and the RADIUS server on real UDP packets.
