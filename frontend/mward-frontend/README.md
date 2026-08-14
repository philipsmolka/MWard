# mward-frontend

Admin panel for the RADIUS server in `../../backend` — JWT login, MAC address management,
switch inventory and the authentication history. Vue 3 (`<script setup>`, TypeScript), Vite,
vue-router. No extra UI libraries.

## Running it

The backend has to be running (`cd ../../backend && npm start`).

```bash
npm install
```

```bash
npm run dev
```

Panel: <http://localhost:5173>. The login and password are the admin account from the backend —
on the first start the backend prints them to the console.

`/api/*` requests go through the Vite proxy to `http://localhost:3000`, so there is no CORS
problem in development. For a different backend address:

```bash
BACKEND_URL=http://10.0.0.5:3000 npm run dev
```

In PowerShell: `$env:BACKEND_URL="http://10.0.0.5:3000"; npm run dev`

## Production build

```bash
npm run build
```

The result lands in `dist/`. The simplest option is to hand it to the backend — the API and the
panel then share one port and the router deep links (`/macs`, `/logs`, `/switches`) work with no
web server configuration:

```
# backend/.env
FRONTEND_DIST=../frontend/mward-frontend/dist
```

If you prefer a separate web server (nginx), remember the `index.html` fallback and set the API
address at build time:

```bash
VITE_API_URL=https://radius.example.com npm run build
```

Then add that address to `CORS_ORIGINS` in the backend configuration.

## Layout

| Path | Role |
| --- | --- |
| [src/api/client.ts](src/api/client.ts) | HTTP client, token in localStorage, `ApiError` |
| [src/api/types.ts](src/api/types.ts) | API response types |
| [src/composables/useAuth.ts](src/composables/useAuth.ts) | login state, session restore, sign in and out |
| [src/composables/useToasts.ts](src/composables/useToasts.ts) | notifications |
| [src/router/index.ts](src/router/index.ts) | routes and the guard requiring a token |
| [src/views/LoginView.vue](src/views/LoginView.vue) | login screen |
| [src/views/MacsView.vue](src/views/MacsView.vue) | MAC list: search, filters, "last seen", pagination, CRUD |
| [src/views/SwitchesView.vue](src/views/SwitchesView.vue) | switch list |
| [src/views/SwitchDetailView.vue](src/views/SwitchDetailView.vue) | graphical port view with wall socket assignment |
| [src/views/LogsView.vue](src/views/LogsView.vue) | authentication history with auto refresh |
| [src/components/MacDialog.vue](src/components/MacDialog.vue) | add and edit dialog for a MAC address |
| [src/components/SwitchDialog.vue](src/components/SwitchDialog.vue) | add and edit dialog for a switch |
| [src/utils/mac.ts](src/utils/mac.ts) | MAC normalisation, date and "how long ago" formatting |
| [src/constants.ts](src/constants.ts) | suggested device categories |

## How it works

**Session.** The JWT goes into `localStorage` and travels in the `Authorization: Bearer` header.
After a page reload the router guard restores the session through `GET /api/auth/me`; when the
token has expired, any 401 clears the state and returns to the login screen.

**Password.** The panel cannot change it — the administrator account is configured by the
backend on start from `ADMIN_USERNAME` / `ADMIN_PASSWORD`. Rotation: a new password in
`backend/.env` and a server restart.

**MAC addresses.** The entered address is normalised in the panel with the same rule as in the
backend, and the dialog shows the resulting form (`aabb.ccdd.eeff` → `AA:BB:CC:DD:EE:FF`)
before the request goes out. The status badge in the table is clickable — it toggles `enabled`
with a single `PATCH`, which immediately changes the RADIUS decision.

**Device category.** The list in [src/constants.ts](src/constants.ts) is only a set of hints —
the "Other…" option accepts a custom value, and the filter above the table is populated with the
categories actually present in the database (`GET /api/macs/categories`) together with counts.

**VLAN.** The column and the dialog field appear only when the backend has `RADIUS_SEND_VLAN`
enabled — the panel learns that from `GET /api/settings`. With the option off the field is not
even sent in the request, so a previously stored value is preserved.

**Last seen.** The column shows how long ago a device authenticated (full date in the tooltip)
and from which switch and port. The value comes from the last `Access-Accept` — rejected
attempts live in the "History" tab only.

**Switches.** Ports are drawn like a faceplate: odd numbers on the top row, even ones below.
Clicking a port opens the label editor (Enter saves, Esc cancels), labelled ports are
highlighted, and a dot in the corner shows the latest RADIUS decision on that port.

**History.** The table shows the result, the recognised MAC, the **raw value from the packet**
and the attribute it came from — that tells you which convention a given switch uses. Auto
refresh every 5 s helps while connecting a new device.

## Type checking

```bash
npm run type-check
```
