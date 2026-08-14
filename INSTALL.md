# Step-by-step installation

A walkthrough from an empty server to working port authentication on a switch. The short
version lives in [README.md](README.md) — here is the whole thing, including what you will see
on screen and how to check that each stage worked.

---

## 1. What you need

| Item | Requirement |
| --- | --- |
| Server | any Linux: Debian/Ubuntu, Fedora/RHEL/Rocky, Arch, openSUSE, Alpine 3.21+; one core and 512 MB RAM are enough |
| Node.js | **22.18+** (required by the native SQLite module and the panel build) — setup can install it |
| Network | the server has to be reachable by IP from the switch (not necessarily on the same cable or segment) |
| Switch | managed, with **MAC Authentication Bypass** support — plain 802.1X without MAB is not enough |
| Privileges | `sudo`/root for system packages and the service |

The server does not need an RJ45 port — RADIUS is ordinary UDP traffic, so it is enough that
the switch can reach the server by IP, even through a router.

---

## 2. Preparing the system

Copy the project directory to the server (scp, git, a USB stick — whatever) and enter it:

```bash
cd /opt/mward
```

After `git clone` the execute permissions are already set. If the files arrived as a zip or
over scp from Windows, set them manually:

```bash
chmod +x setup.sh start.sh update.sh migrate.sh uninstall.sh
```

---

## 3. Installation

```bash
sudo ./setup.sh
```

`sudo` is needed because two steps install system packages (Node.js and the build tools for
the SQLite module). Without root the script still runs, but it only prints the commands for
you to paste.

### What you will see

```
Mward - network access control (RADIUS MAB)
Configuration and installation · setup.sh 2026-07-30.4

1/7  Node.js
  ! Node.js not found.
  Install Node 22 LTS from the NodeSource repository? [Y/n]:
```

### What setup asks about

| Question | Default | Notes |
| --- | --- | --- |
| Panel and API port | `3000` | the port you open the panel on |
| RADIUS auth port | `1812` | the standard, also the switch default |
| RADIUS accounting port | `1813` | the standard |
| Generate a random shared secret? | yes | the same string goes into the switch later |
| Administrator login | `admin` | |
| Generate a random password? | no | answering "no" lets you type your own, at least 10 characters, hidden |
| Require `Message-Authenticator`? | yes | disable only for old switches that do not send it |
| Serve the panel from the same port? | yes | one process handles the panel, the API and RADIUS |
| Install the system service? | yes | autostart after a reboot |

### Save two things

Setup prints them once:

```
  ✓ Shared secret: 735aa22d930e51bd73e0fba0d139fa3e
  ✓ Administrator password: 4cOKV59ipxPuNzYn
  ! Save it now - it will not be shown again.
```

Both values also live in `backend/.env` (mode 600), so if needed:

```bash
sudo grep -E "ADMIN_PASSWORD|RADIUS_SECRET" /opt/mward/backend/.env
```

### A correct ending

```
7/7  System service
  ✓ mward.service enabled

Done.
  Panel:  http://localhost:3000
  RADIUS: UDP 1812 (auth), 1813 (accounting)
```

If something broke along the way — [README.md § When installation fails](README.md#when-installation-fails).

---

## 4. Checking that the server is alive

```bash
systemctl status mward
```

```bash
ss -tlnp | grep 3000 && ss -ulnp | grep 1812
```

Both ports should be on `0.0.0.0`, which means reachable from every interface.

Live log view (`Ctrl+C` leaves the log view, it does **not** stop the application):

```bash
journalctl -u mward -f
```

---

## 5. Firewall

With `ufw`, open the ports only for what needs them:

```bash
sudo ufw allow from SWITCH_ADDRESS to any port 1812 proto udp
```

```bash
sudo ufw allow from SWITCH_ADDRESS to any port 1813 proto udp
```

```bash
sudo ufw allow from MANAGEMENT_NETWORK to any port 3000 proto tcp
```

With no firewall active there is nothing to do — check with `sudo ufw status`.

---

## 6. First login to the panel

In a browser, from any machine on the same network:

```
http://SERVER_ADDRESS:3000
```

Find the server address with `hostname -I`. Log in with the credentials from setup.

The **MAC addresses** tab will be empty — that is normal. It fills up once you add devices or
once a switch starts asking about access.

---

## 7. Switch configuration

The switch needs the server address, the ports and **the same shared secret** as setup.

### TP-Link (JetStream)

Adding the server alone is not enough — the whole chain is needed:

1. `Network Security → AAA → RADIUS Config` — add the server: server IP, auth `1812`, acct `1813`, key = shared secret
2. `AAA → Server Group` — create a group and put the server in it
3. `AAA → Method List` — create a list pointing at that group
4. `AAA → Dot1x List` — bind the list to 802.1X
5. `802.1X → Global Config` — **Enable**
6. `802.1X → Port Config` — test port: Status `Enable`, Control Mode `Auto`, Control Type `MAC Based`
7. Enable **MAB** for that port

In the *Usage* field pick **802.1X**, not `Login` or `All` — otherwise the switch also tries to
authenticate administrator logins to the switch itself through RADIUS.

### Cisco IOS

```
aaa new-model
aaa authentication dot1x default group radius
aaa authorization network default group radius
!
radius server MWARD
 address ipv4 SERVER_ADDRESS auth-port 1812 acct-port 1813
 key YOUR_SHARED_SECRET
!
dot1x system-auth-control
!
interface GigabitEthernet0/5
 switchport mode access
 authentication port-control auto
 authentication host-mode multi-domain
 mab
 dot1x pae authenticator
```

### Two rules that save trouble

- **The port the server is plugged into must not have 802.1X.** Otherwise the switch blocks
  that port and waits for an answer from the server sitting behind it.
- **Start with a single test port.** Enabling MAB globally can cut off access to the switch.

Before going further, check connectivity from the switch console:

```
ping SERVER_ADDRESS
```

---

## 8. End-to-end test

Keep a log view open in one window:

```bash
journalctl -u mward -f
```

Plug a computer into the test port. The log should show:

```
[radius] Access-Reject mac=AA:BB:CC:DD:EE:FF nas=192.168.1.1 User-Name="aabb-ccdd-eeff" reason="MAC is not in the database"
```

**At this stage that is a success** — the packet arrived, the shared secret matches and the
server answered. The same entry appears in the **History** tab, together with the raw value the
switch sent.

Now in the panel: **+ Add MAC**, paste the address (any format, it gets normalised), pick a
category, save. Unplug and plug the cable back in:

```
[radius] Access-Accept mac=AA:BB:CC:DD:EE:FF nas=192.168.1.1 User-Name="aabb-ccdd-eeff"
```

The port becomes authorised and the MAC table shows "last seen" with the switch address and
port number.

### When the log stays silent

Check whether the packet arrives at all:

```bash
sudo tcpdump -ni any udp port 1812
```

| What you see | What it means |
| --- | --- |
| nothing | the packet never leaves the switch — check the MAB configuration, `ping` to the server and the firewall |
| packets in `tcpdump`, silence in the log | wrong shared secret or a missing `Message-Authenticator` — the exact reason is in `journalctl` |
| `Access-Reject` with a reason | everything works, the MAC is simply not added yet |

---

## 9. Testing without a switch

You can check the server before plugging anything in:

```bash
cd /opt/mward/backend && node scripts/test-radius.js AA:BB:CC:DD:EE:FF
```

The script sends a real `Access-Request` to localhost and prints the answer. Exit code: `0` for
accept, `2` for reject, `1` when there is no answer.

---

## 10. Maintenance

| Task | Command |
| --- | --- |
| Restart after editing `.env` | `sudo systemctl restart mward` |
| Live log | `journalctl -u mward -f` |
| Backup | copy `backend/data/mward.sqlite` |
| Change the admin password | new `ADMIN_PASSWORD` in `backend/.env` plus a restart |
| Change the shared secret | `RADIUS_SECRET` in `.env`, restart, update **every** switch |
| Tests | `npm test` (isolated instance, production untouched) |

### Update

Replace the project files (keeping `backend/.env` and `backend/data/`), then:

```bash
sudo ./update.sh
```

The script backs the database up consistently, installs dependencies, rebuilds the SQLite
module when the Node version changed, rebuilds the panel, stops the service for the schema
migration and starts it again, checking at the end that it really came up.

| Option | Effect |
| --- | --- |
| `--pull` | run `git pull --ff-only` first (when the project is a repository) |
| `--no-build` | skip rebuilding the panel |
| `--no-backup` | skip the database backup |
| `--test` | run the full test suite afterwards |
| `--yes` | no questions, for automation |

The script touches neither the configuration nor the data — `.env` and the database stay as
they are.

### Moving to another server

On the old server (the service may keep running — the copy is consistent):

```bash
./migrate.sh export
```

This produces `mward-export-YYYYMMDD-HHMMSS.tar.gz` with the database, `.env` and a manifest
(date, host, number of MAC addresses and history entries). The archive has mode 600 because it
carries the shared secret and the administrator password — move it over a safe channel.

```bash
scp mward-export-*.tar.gz user@new-server:/opt/mward/
```

On the new server, first a normal installation, then the import:

```bash
sudo ./setup.sh
```

```bash
sudo ./migrate.sh import mward-export-20260803-090000.tar.gz
```

The import stops the service, backs up the current database (`mward-before-import-*.sqlite`)
and configuration (`.env.before-import`), restores the data, brings the schema up to date and
starts the service again.

After the import **the shared secret and the administrator password are the same as on the old
server**, so the switches need no reconfiguration — provided the new server keeps the same IP
address. If the address changed, update it in the switch configuration.

| Import option | Effect |
| --- | --- |
| `--skip-env` | restores the database only, keeps the local configuration (different ports, different secret) |
| `--skip-db` | restores the configuration only |
| `--yes` | no questions; required when running without a terminal |
| `--no-backup` | skips backing up the current database |

### Restoring from a backup

From an export archive:

```bash
sudo ./migrate.sh import mward-export-20260803-090000.tar.gz
```

Or straight from a database file:

```bash
sudo systemctl stop mward
```

```bash
sudo cp backup.sqlite /opt/mward/backend/data/mward.sqlite && sudo systemctl start mward
```

---

## 11. Uninstalling

```bash
sudo ./uninstall.sh
```

It asks about every step separately and backs the database up before removing it. Variants and
details: [README.md § Uninstalling](README.md#uninstalling).
