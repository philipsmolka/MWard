# Security

Mward decides who gets onto the wired network, so a few things deserve more attention than in
an ordinary web application.

## What the application protects on its own

| Mechanism | Details |
| --- | --- |
| Administrator password | bcrypt (12 rounds by default), never written to the log apart from printing a generated one once |
| Panel session | JWT HS256 signed with `JWT_SECRET`, valid for 8 h, sent in the `Authorization` header and as an httpOnly cookie |
| Login | 10 failed attempts from one IP block further tries for 15 minutes; the password comparison takes the same time for a non-existent login |
| Registration and password change | **absent from the API** — the account is configured on server start |
| RADIUS shared secret | verified through `Message-Authenticator`; packets without it are dropped by default (RFC 5080, Blast-RADIUS mitigation) |
| Accounting | the packet authenticator is verified cryptographically before answering |
| Configuration file | `backend/.env` is written with mode 600 |

## What it does not do

- **The database is not encrypted.** `backend/data/mward.sqlite` is a plain file — anyone who
  can read it sees the device list, the history and the administrator password hash. Only the
  file system protects it.
- **There is no HTTPS.** The panel serves plain HTTP. On a management network that is usually
  acceptable; if it is not, put a reverse proxy with a certificate in front of it.
- **RADIUS packet sources are not restricted.** Any host that knows the shared secret gets an
  answer. Restrict access to port 1812 with a firewall.
- **One shared secret for all switches.** A leak from one device compromises everything. Larger
  deployments should consider a per-device secret (not part of this version).

## Deployment advice

1. `JWT_SECRET` and `RADIUS_SECRET` — random, long and different. Setup generates such values.
2. Restrict port 3000 to the management network and ports 1812/1813 to switch addresses.
3. Leave `RADIUS_REQUIRE_MESSAGE_AUTH` enabled. Disabling it means the shared secret cannot be
   verified at all — then a firewall restriction is mandatory.
4. Database exports (`./migrate.sh export`) contain the secrets and the administrator password.
   The archive gets mode 600 — move it over a safe channel and keep it off shared drives.
5. Do not commit `backend/.env`. It is in `.gitignore`, but it is worth checking before the
   first `git push`.

## Limits of MAC Authentication Bypass

MAB authenticates a device by its MAC address, and a MAC can be spoofed. It is an
**organisational** control, not a cryptographic one — it keeps unexpected hardware off the
network but does not stop a deliberate attack. Where real protection is needed, full 802.1X
with certificates (EAP-TLS) is the answer, and this application does not implement it.

## Reporting vulnerabilities

Report findings directly to the repository owner rather than through a public issue, at least
until they are fixed.
