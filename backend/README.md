# mward-backend

RADIUS server for MAC Authentication Bypass (MAB) plus the administrative API.

- **RADIUS UDP 1812** — the switch sends an `Access-Request` with a MAC address, the server
  looks it up in SQLite and answers `Access-Accept` or `Access-Reject`.
- **RADIUS UDP 1813** — accounting acknowledgements (`Accounting-Response`) so that switches
  stop retransmitting.
- **HTTP API (:3000 by default)** — JWT login (a single admin account, no registration) plus
  CRUD for MAC addresses and the authentication history.

## Running it

```bash
cp .env.example .env
```

Set at least `JWT_SECRET` and `RADIUS_SECRET` (the same shared secret as on the switch) in
`.env`. `ADMIN_PASSWORD` may stay empty — on the first start a random password is generated
and printed **once**.

```bash
npm start
```

## Administrator account

One account, driven entirely by configuration — the API has no registration and no password
change, and neither does the panel. Everything happens on server start ([src/db.js](src/db.js)):

| Database state | `ADMIN_PASSWORD` | What happens |
| --- | --- | --- |
| empty | set | creates the account with that password |
| empty | empty | generates a password and prints it **once** |
| account exists | different from stored | replaces the password and logs the fact |
| account exists | identical | nothing — the database is not touched |
| account exists | empty | nothing — the stored password stays |

Password rotation is therefore: put a new `ADMIN_PASSWORD` in `.env` and restart. Changing
`ADMIN_USERNAME` with a password set renames the existing account (no second account appears).

If you prefer not to keep the password in a file, leave `ADMIN_PASSWORD` empty — the hash in
SQLite is enough to log in, and the value is only needed when you want to force or change the
password. The password itself never reaches the log apart from that one printed generated one.

Ports 1812/1813 are above 1024, so root privileges are not required.

## Admin panel

The frontend (Vue 3 + Vite) lives in [../frontend/mward-frontend](../frontend/mward-frontend) —
login, MAC address management and the authentication history.

In development you run it separately (`npm run dev`, port 5173, `/api` proxied to the backend).
In production the simplest option is to hand the built panel to the backend — the API and the
panel then share one port, including the fallback for router paths:

```
FRONTEND_DIST=../frontend/mward-frontend/dist
```

## Layout

| File | Role |
| --- | --- |
| [server.js](server.js) | starts HTTP and RADIUS, handles signals |
| [src/config.js](src/config.js) | configuration from `.env` and environment variables |
| [src/db.js](src/db.js) | SQLite (better-sqlite3), schema, administrator account |
| [src/radius-server.js](src/radius-server.js) | RADIUS auth and accounting servers |
| [src/auth.js](src/auth.js) | JWT: signing, verification, middleware, login rate limit |
| [src/routes/auth.routes.js](src/routes/auth.routes.js) | `/api/auth/*` |
| [src/routes/mac.routes.js](src/routes/mac.routes.js) | `/api/macs/*`, `/api/logs`, `/api/settings` |
| [src/routes/switch.routes.js](src/routes/switch.routes.js) | `/api/switches/*` |
| [scripts/run-tests.js](scripts/run-tests.js) | runs the whole suite against an isolated instance |
| [scripts/test-api.js](scripts/test-api.js) | HTTP endpoint tests |
| [scripts/test-radius-suite.js](scripts/test-radius-suite.js) | RADIUS server tests (real UDP packets) |
| [scripts/test-mac.js](scripts/test-mac.js) | MAC format recognition tests (no server needed) |
| [scripts/test-migration.js](scripts/test-migration.js) | schema migration tests on an older database |
| [scripts/test-admin.js](scripts/test-admin.js) | administrator account creation and rotation tests |
| [scripts/test-radius.js](scripts/test-radius.js) | single request - a client pretending to be a switch |
| [scripts/api.http](scripts/api.http) | ready-made requests for VS Code / JetBrains |

## Database

- `admins` — `username`, `password_hash` (bcrypt).
- `mac_addresses` — `mac` (unique, `AA:BB:CC:DD:EE:FF`), `category`, `vlan`, `enabled` plus the
  presence marker: `last_seen_at`, `last_nas_ip`, `last_nas_port`.
- `auth_log` — RADIUS request history: MAC, raw value from the packet, source attribute, NAS,
  result, reason.
- `switches` — name, description, port count, switch IP address.
- `switch_ports` — the label of a single port (wall socket number or where the cable goes).
  A row appears only when a label is set, and deleting a switch deletes its ports
  (`ON DELETE CASCADE`).

`category` is free text (up to 64 characters) — the panel suggests common categories but
accepts custom ones. `vlan` drives the optional dynamic VLAN assignment (see below).

## Dynamic VLAN assignment (optional)

Disabled by default. With `RADIUS_SEND_VLAN=true` the server adds RFC 3580 attributes to
`Access-Accept` for entries that have a `vlan` value:

```
Tunnel-Type             = VLAN
Tunnel-Medium-Type      = IEEE-802
Tunnel-Private-Group-Id = 20
```

The switch then puts the port into that VLAN — with MAB the membership follows the MAC address
rather than the socket. Conditions: the VLAN has to exist on the switch, and the switch has to
accept a VLAN from RADIUS (on TP-Link that is a separate option next to 802.1X).

The value may be a number (1–4094, validated) or a VLAN name; an empty field means no
attributes. The panel shows the VLAN column and field **only** when the option is enabled — it
learns that from `GET /api/settings`.

The presence marker (`last_seen_at` and friends) is updated **only on `Access-Accept`** —
rejected attempts stay in the history, while those columns are about a device actually being
present. The write deliberately leaves `updated_at` alone, because that column marks changes
made by the administrator. Opening an older database adds the columns automatically and fills
them from the last successful authentication found in `auth_log`.

## MAC address conventions

Every vendor writes addresses differently, so the server assumes no format — everything is
reduced to the canonical `AA:BB:CC:DD:EE:FF` ([src/mac.js](src/mac.js)):

| Spelling | Typical vendor |
| --- | --- |
| `aabbccddeeff` / `AABBCCDDEEFF` | HP, Aruba |
| `aabb.ccdd.eeff` / `AABB.CCDD.EEFF` | Cisco IOS |
| `aa-bb-cc-dd-ee-ff` | Cisco with `mac-delimiter hyphen`, Windows NPS |
| `AA:BB:CC:DD:EE:FF` | Extreme, MikroTik, Ubiquiti |
| `aabbccddeeff@dot1x` | MAC with a realm |
| `AA:BB:CC:DD:EE:FF:SsidName` | WiFi controllers (MAC with a suffix) |

`User-Name` is checked first and `Calling-Station-Id` when it carries no MAC. The order and the
list of attributes can be changed with `RADIUS_MAC_ATTRIBUTES`; Vendor-Specific attributes are
searched too, as long as a matching dictionary is added through `RADIUS_DICTIONARIES`.

A MAC embedded in a longer value is only taken from the **start or the end** of the string and
only with a consistent separator. That is why `SW-01-AA-BB-CC-DD-EE-FF` yields
`AA:BB:CC:DD:EE:FF` rather than `01:AA:BB:CC:DD:EE`, and long hex identifiers (such as the
Cisco `audit-session-id`) are not mistaken for a MAC address.

An unrecognised value ends in a rejection but lands in `auth_log` (`raw_user` plus
`source_attr`) and in the console log — after connecting a new switch model you see exactly
what it sent:

```
[radius] Access-Reject mac=? nas=10.0.0.11 User-Name="host/PC-01" reason="No valid MAC address in the request"
```

Addresses coming from the API are normalised the same way, so an entry added as `aabbccddeeff`
matches a switch request spelled `AABB.CCDD.EEFF`.

## API

Every endpoint except `/api/health` and `/api/auth/login` requires the
`Authorization: Bearer <token>` header (the token also arrives as an httpOnly cookie).

### Authentication

| Method | Path | Description |
| --- | --- | --- |
| POST | `/api/auth/login` | `{ username, password }` → `{ token, admin }` |
| POST | `/api/auth/logout` | clears the cookie |
| GET | `/api/auth/me` | the logged in administrator |

After 10 failed attempts from one IP, logins are blocked for 15 minutes (configurable).
There is no registration and no password change endpoint — the account is configured on server
start (see above).

### MAC addresses

| Method | Path | Description |
| --- | --- | --- |
| GET | `/api/macs?search=&enabled=&category=&limit=&offset=` | list with a `total` counter; `category=none` selects entries without a category |
| GET | `/api/macs/categories` | categories present in the database, with counts |
| GET | `/api/macs/:id` | a single entry |
| POST | `/api/macs` | `{ mac, category?, vlan?, enabled? }` |
| PATCH | `/api/macs/:id` | partial update |
| DELETE | `/api/macs/:id` | delete by id |
| DELETE | `/api/macs/by-address/:mac` | delete by MAC address |
| GET | `/api/logs?mac=&limit=&offset=` | authentication history |
| GET | `/api/settings` | which optional features are enabled (`vlanEnabled`) |

### Switches

| Method | Path | Description |
| --- | --- | --- |
| GET | `/api/switches` | list with a labelled port counter |
| GET | `/api/switches/:id` | switch with the full port list and the latest activity on each |
| POST | `/api/switches` | `{ name, portCount, description?, nasIp? }` |
| PATCH | `/api/switches/:id` | partial update; shrinking `portCount` removes labels that fall off |
| DELETE | `/api/switches/:id` | deletes the switch together with its port labels |
| PUT | `/api/switches/:id/ports/:port` | `{ label }` — an empty value clears it |

When a switch has `nasIp` set, every port carries information about the **last authentication**
from that port — matched through `auth_log.nas_ip` and `nas_port`, so it works with no extra
configuration.

Example:

```bash
curl -s -X POST http://localhost:3000/api/auth/login -H "Content-Type: application/json" -d "{\"username\":\"admin\",\"password\":\"...\"}"
```

```bash
curl -s -X POST http://localhost:3000/api/macs -H "Authorization: Bearer TOKEN" -H "Content-Type: application/json" -d "{\"mac\":\"aabbccddeeff\",\"category\":\"Printer\"}"
```

## Tests

### Everything at once (recommended)

```bash
npm test
```

The runner starts a **separate instance**: its own database in a temporary directory, ports
`3999` / `18120` / `18130` and a known admin password. Your production database and running
server are untouched, and the test database is deleted afterwards.

Scope: 45 MAC recognition tests + 6 administrator account tests + 8 schema migration tests
+ 57 HTTP tests + 29 RADIUS tests.

```
=================== SUMMARY ===================
  MAC      : OK
  ACCOUNT  : OK
  MIGRATION: OK
  API      : OK
  RADIUS   : OK
==============================================
```

The MAC recognition tests need no server:

```bash
node scripts/test-mac.js
```

### Separately, against a running server

The server has to be running (`npm start`) and the scripts need the admin password:

```bash
ADMIN_PASSWORD=your-password npm run test:api
```

```bash
ADMIN_PASSWORD=your-password npm run test:radius
```

In PowerShell: `$env:ADMIN_PASSWORD="your-password"; npm run test:api`

Script configuration through variables: `API_URL` (defaults to `http://127.0.0.1:3000`),
`ADMIN_USERNAME`, `ADMIN_PASSWORD`. The RADIUS tests take the host, ports and shared secret
from the same configuration as the server (`.env` or environment variables). Both scripts
create their own locally administered MAC addresses (`02:…`) and delete them afterwards.

What the API tests cover: health, 404, protection without a token and with a bad token, login
(400/401/200), `/api/auth/me`, JSON validation, MAC creation with format normalisation,
duplicates (409), invalid MAC (400), listing with `search` and `enabled`, partial `PATCH` and
conflicts, `DELETE` by id and by address, categories with counts and filtering, VLAN validation,
the switch inventory, `/api/logs`, logout, and the fact that the registration and password
change endpoints **do not exist** (404).

What the account tests cover (`scripts/test-admin.js`, each step in its own process — the
equivalent of a restart): creating the account from `ADMIN_PASSWORD`, replacing the password
when the variable changes, no change with the same value or an empty variable, renaming the
login without creating a second account, and generating a password on an empty database
(printed exactly once, never again after a restart).

What the RADIUS tests cover: `Access-Accept` for a MAC from the database, `Access-Reject` for
an unknown or disabled one and for a request without a MAC, eight vendor spelling conventions,
reading from `Calling-Station-Id` including an SSID suffix, `User-Name` precedence, resistance
to long hex identifiers, `Tunnel-*` attributes with and without a VLAN, no answer on a wrong
shared secret or a missing `Message-Authenticator`, `Accounting-Response` on port 1813, and
history records with the source attribute.

The migration tests (`scripts/test-migration.js`) open a database with the old schema and check
that columns are added without data loss, that the presence marker is filled from the last
**successful** authentication and that reopening repeats nothing.

### A single request

```bash
node scripts/test-radius.js AA:BB:CC:DD:EE:FF
```

Sends one `Access-Request` to 127.0.0.1:1812 and prints the answer with its attributes. Exit
code: `0` for `Access-Accept`, `2` for `Access-Reject`, `1` when there is no answer.

### Manually

[scripts/api.http](scripts/api.http) holds ready-made requests for every endpoint — in VS Code
with the REST Client extension (or in JetBrains) you click "Send Request" and the login token is
filled in for the following calls automatically.

## Security and the shared secret

In an `Access-Request` the authenticator is random, so the **only** way to verify the shared
secret is the `Message-Authenticator` attribute. By default
(`RADIUS_REQUIRE_MESSAGE_AUTH=true`) packets without it are dropped without an answer —
otherwise any host on the network could query the server about MAC addresses. If an old switch
does not send it, set the flag to `false`, ideally together with
`RADIUS_STRICT_MAB_PASSWORD=true` (the PAP password then has to equal the MAC address, which
verifies the secret indirectly) and restrict port 1812 with a firewall.

Packets with a wrong secret or malformed ones are ignored without an answer, as RFC 2865
requires.

## Switch configuration

- RADIUS server: host address, auth port `1812`, acct port `1813`, shared secret = `RADIUS_SECRET`.
- Mode: MAC authentication bypass / MAC-based authentication.
- User name format: anything — you do not have to align `mac-delimiter` across switches.
  Details in [MAC address conventions](#mac-address-conventions).
- By default the server answers with plain `Access-Accept`/`Access-Reject` and the switch
  configuration decides the VLAN. Dynamic assignment is enabled with `RADIUS_SEND_VLAN=true`
  (which also has to be enabled on the switch).
