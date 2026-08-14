'use strict';

/**
 * HTTP endpoint tests.
 *
 *   node scripts/test-api.js
 *
 * Environment variables (optional):
 *   API_URL         - defaults to http://127.0.0.1:3000
 *   ADMIN_USERNAME  - defaults to admin
 *   ADMIN_PASSWORD  - admin password (required when different from the test default)
 *
 * The script cleans up after itself: every MAC it creates is deleted at the end.
 */

const { test, eq, ok, summary, section, waitForServer } = require('./test-utils');

const BASE = process.env.API_URL || 'http://127.0.0.1:3000';
const USERNAME = process.env.ADMIN_USERNAME || 'admin';
const PASSWORD = process.env.ADMIN_PASSWORD || 'TestPassword123!';

let token = null;
const createdIds = new Set();

async function api(method, path, { body, auth = true, headers = {}, raw } = {}) {
  const res = await fetch(BASE + path, {
    method,
    headers: {
      ...(body !== undefined || raw !== undefined ? { 'Content-Type': 'application/json' } : {}),
      ...(auth && token ? { Authorization: `Bearer ${token}` } : {}),
      ...headers,
    },
    body: raw !== undefined ? raw : body !== undefined ? JSON.stringify(body) : undefined,
  });
  let data = null;
  try {
    data = await res.json();
  } catch {
    /* empty or non-JSON response */
  }
  return { status: res.status, data };
}

/** Random locally administered MAC - never collides with real entries. */
function randomMac() {
  const octets = ['02'];
  for (let i = 0; i < 5; i++) {
    octets.push(
      Math.floor(Math.random() * 256)
        .toString(16)
        .padStart(2, '0')
        .toUpperCase()
    );
  }
  return octets.join(':');
}

async function run() {
  await waitForServer(BASE);

  section('Health');

  await test('GET /api/health returns 200', async () => {
    const { status, data } = await api('GET', '/api/health', { auth: false });
    eq(status, 200, 'status');
    eq(data.ok, true, 'ok field');
    ok(/^\d+\.\d+\.\d+/.test(data.version || ''), `missing version number: ${data.version}`);
  });

  await test('an unknown path returns 404', async () => {
    const { status } = await api('GET', '/api/nie-ma-takiego', { auth: false });
    eq(status, 404, 'status');
  });

  section('Authentication');

  await test('a protected endpoint without a token returns 401', async () => {
    const { status } = await api('GET', '/api/macs', { auth: false });
    eq(status, 401, 'status');
  });

  await test('an invalid token returns 401', async () => {
    const { status } = await api('GET', '/api/macs', {
      auth: false,
      headers: { Authorization: 'Bearer nie.jest.tokenem' },
    });
    eq(status, 401, 'status');
  });

  await test('login without the required fields returns 400', async () => {
    const { status } = await api('POST', '/api/auth/login', { auth: false, body: { username: USERNAME } });
    eq(status, 400, 'status');
  });

  await test('login with a wrong password returns 401', async () => {
    const { status } = await api('POST', '/api/auth/login', {
      auth: false,
      body: { username: USERNAME, password: 'definitely-wrong-password' },
    });
    eq(status, 401, 'status');
  });

  await test('login with valid credentials returns a token', async () => {
    const { status, data } = await api('POST', '/api/auth/login', {
      auth: false,
      body: { username: USERNAME, password: PASSWORD },
    });
    eq(status, 200, 'status');
    ok(typeof data.token === 'string' && data.token.split('.').length === 3, 'the token is not a JWT');
    eq(data.admin.username, USERNAME, 'admin name');
    token = data.token;
  });

  await test('GET /api/auth/me returns the logged in admin', async () => {
    const { status, data } = await api('GET', '/api/auth/me');
    eq(status, 200, 'status');
    eq(data.admin.username, USERNAME, 'admin name');
  });

  await test('malformed JSON returns 400', async () => {
    const { status } = await api('POST', '/api/auth/login', { auth: false, raw: '{this is not json' });
    eq(status, 400, 'status');
  });

  section('MAC addresses');

  const macA = randomMac();
  const macB = randomMac();

  await test('POST /api/macs creates an entry and normalises the MAC', async () => {
    const { status, data } = await api('POST', '/api/macs', {
      body: { mac: macA.toLowerCase().replace(/:/g, '-'), category: 'Printer' },
    });
    eq(status, 201, 'status');
    eq(data.mac, macA, 'normalised MAC');
    eq(data.enabled, true, 'enabled defaults to true');
    createdIds.add(data.id);
  });

  await test('a new entry has no presence marker yet', async () => {
    const { data } = await api('GET', `/api/macs?search=${encodeURIComponent(macA)}`);
    eq(data.items[0].lastSeenAt, null, 'lastSeenAt');
    eq(data.items[0].lastNasIp, null, 'lastNasIp');
    eq(data.items[0].lastNasPort, null, 'lastNasPort');
  });

  await test('POST of the same MAC in another format returns 409', async () => {
    const { status } = await api('POST', '/api/macs', { body: { mac: macA.replace(/:/g, '').toLowerCase() } });
    eq(status, 409, 'status');
  });

  await test('POST with an invalid MAC returns 400', async () => {
    const { status } = await api('POST', '/api/macs', { body: { mac: 'not-a-mac-at-all' } });
    eq(status, 400, 'status');
  });

  await test('POST with enabled=false creates a disabled entry', async () => {
    const { status, data } = await api('POST', '/api/macs', { body: { mac: macB, enabled: false } });
    eq(status, 201, 'status');
    eq(data.enabled, false, 'enabled');
    createdIds.add(data.id);
  });

  await test('GET /api/macs returns a list with a counter', async () => {
    const { status, data } = await api('GET', '/api/macs?limit=1000');
    eq(status, 200, 'status');
    ok(typeof data.total === 'number', 'missing total field');
    ok(
      data.items.some((i) => i.mac === macA) && data.items.some((i) => i.mac === macB),
      'the list is missing the created entries'
    );
  });

  await test('GET /api/macs?search filters the results', async () => {
    const { status, data } = await api('GET', `/api/macs?search=${encodeURIComponent(macA)}`);
    eq(status, 200, 'status');
    eq(data.total, 1, 'number of results');
    eq(data.items[0].mac, macA, 'found MAC');
  });

  await test('GET /api/macs?enabled=false returns disabled entries only', async () => {
    const { status, data } = await api('GET', '/api/macs?enabled=false&limit=1000');
    eq(status, 200, 'status');
    ok(
      data.items.every((i) => i.enabled === false),
      'the list contains enabled entries'
    );
    ok(data.items.some((i) => i.mac === macB), 'the disabled test entry is missing');
  });

  await test('GET /api/macs/:id returns a single entry', async () => {
    const id = [...createdIds][0];
    const { status, data } = await api('GET', `/api/macs/${id}`);
    eq(status, 200, 'status');
    eq(data.id, id, 'id');
  });

  await test('GET /api/macs/:id for a missing entry returns 404', async () => {
    const { status } = await api('GET', '/api/macs/99999999');
    eq(status, 404, 'status');
  });

  await test('PATCH /api/macs/:id updates fields', async () => {
    const id = [...createdIds][1];
    const { status, data } = await api('PATCH', `/api/macs/${id}`, {
      body: { enabled: true, category: 'Laptop' },
    });
    eq(status, 200, 'status');
    eq(data.enabled, true, 'enabled');
    eq(data.category, 'Laptop', 'category');
  });

  await test('PATCH leaves unspecified fields alone', async () => {
    const id = [...createdIds][1];
    const { data } = await api('PATCH', `/api/macs/${id}`, { body: { enabled: true } });
    eq(data.category, 'Laptop', 'category unchanged');
  });

  await test('unknown fields in the request are ignored', async () => {
    const id = [...createdIds][1];
    const { status, data } = await api('PATCH', `/api/macs/${id}`, {
      body: { noSuchField: 'x', admin: true },
    });
    eq(status, 200, 'status');
    eq(data.noSuchField, undefined, 'an unknown field must not come back in the response');
    eq(data.category, 'Laptop', 'category unchanged');
  });

  await test('PATCH onto a taken MAC returns 409', async () => {
    const id = [...createdIds][1];
    const { status } = await api('PATCH', `/api/macs/${id}`, { body: { mac: macA } });
    eq(status, 409, 'status');
  });

  await test('PATCH of a missing entry returns 404', async () => {
    const { status } = await api('PATCH', '/api/macs/99999999', { body: { category: 'x' } });
    eq(status, 404, 'status');
  });

  section('Device categories');

  await test('POST stores the category', async () => {
    const { data } = await api('GET', `/api/macs?search=${encodeURIComponent(macA)}`);
    eq(data.items[0].category, 'Printer', 'category');
  });

  await test('GET /api/macs/categories returns categories with counts', async () => {
    const { status, data } = await api('GET', '/api/macs/categories');
    eq(status, 200, 'status');
    const printer = data.items.find((i) => i.category === 'Printer');
    ok(printer, 'the Printer category is missing');
    ok(printer.count >= 1, 'category counter');
  });

  await test('GET /api/macs?category filters by category', async () => {
    const { status, data } = await api('GET', '/api/macs?category=Printer&limit=1000');
    eq(status, 200, 'status');
    ok(
      data.items.every((i) => i.category === 'Printer'),
      'the list contains entries from another category'
    );
    ok(data.items.some((i) => i.mac === macA), 'the test entry is missing');
  });

  await test('GET /api/macs?category=none returns entries without a category', async () => {
    const { status, data } = await api('GET', '/api/macs?category=none&limit=1000');
    eq(status, 200, 'status');
    ok(
      data.items.every((i) => i.category === null),
      'the list contains entries with a category'
    );
  });

  await test('category is trimmed of whitespace', async () => {
    const id = [...createdIds][0];
    const { data } = await api('PATCH', `/api/macs/${id}`, { body: { category: '  Server  ' } });
    eq(data.category, 'Server', 'category');
  });

  await test('an overlong category is cut to 64 characters', async () => {
    const id = [...createdIds][0];
    const { data } = await api('PATCH', `/api/macs/${id}`, { body: { category: 'x'.repeat(200) } });
    eq(data.category.length, 64, 'category length');
  });

  await test('an empty category clears the field', async () => {
    const id = [...createdIds][0];
    const { data } = await api('PATCH', `/api/macs/${id}`, { body: { category: '' } });
    eq(data.category, null, 'kategoria');
  });

  section('VLAN (optional assignment)');

  await test('GET /api/settings reports the VLAN option state', async () => {
    const { status, data } = await api('GET', '/api/settings');
    eq(status, 200, 'status');
    eq(typeof data.vlanEnabled, 'boolean', 'type of the vlanEnabled field');
  });

  await test('a numeric VLAN is stored', async () => {
    const id = [...createdIds][0];
    const { status, data } = await api('PATCH', `/api/macs/${id}`, { body: { vlan: '20' } });
    eq(status, 200, 'status');
    eq(data.vlan, '20', 'vlan');
  });

  await test('a VLAN outside 1-4094 returns 400', async () => {
    const id = [...createdIds][0];
    const { status } = await api('PATCH', `/api/macs/${id}`, { body: { vlan: '5000' } });
    eq(status, 400, 'status');
  });

  await test('VLAN 0 returns 400', async () => {
    const id = [...createdIds][0];
    const { status } = await api('PATCH', `/api/macs/${id}`, { body: { vlan: '0' } });
    eq(status, 400, 'status');
  });

  await test('a VLAN name is accepted', async () => {
    const id = [...createdIds][0];
    const { status, data } = await api('PATCH', `/api/macs/${id}`, { body: { vlan: 'PRINTERS' } });
    eq(status, 200, 'status');
    eq(data.vlan, 'PRINTERS', 'vlan');
  });

  await test('an empty VLAN clears the field', async () => {
    const id = [...createdIds][0];
    const { data } = await api('PATCH', `/api/macs/${id}`, { body: { vlan: '' } });
    eq(data.vlan, null, 'vlan');
  });

  section('Switches');

  let switchId = null;

  await test('POST /api/switches creates a switch', async () => {
    const { status, data } = await api('POST', '/api/switches', {
      body: { name: '  SW-Test  ', description: 'TL-SG3428', portCount: 8, nasIp: '10.0.0.1' },
    });
    eq(status, 201, 'status');
    eq(data.name, 'SW-Test', 'name trimmed of whitespace');
    eq(data.portCount, 8, 'port count');
    eq(data.nasIp, '10.0.0.1', 'NAS address');
    switchId = data.id;
  });

  await test('a switch without a name returns 400', async () => {
    const { status } = await api('POST', '/api/switches', { body: { name: '   ', portCount: 8 } });
    eq(status, 400, 'status');
  });

  await test('a port count out of range returns 400', async () => {
    for (const portCount of [0, 200, 'many']) {
      const { status } = await api('POST', '/api/switches', { body: { name: 'X', portCount } });
      eq(status, 400, `status for portCount=${portCount}`);
    }
  });

  await test('GET /api/switches/:id returns the full port list', async () => {
    const { status, data } = await api('GET', `/api/switches/${switchId}`);
    eq(status, 200, 'status');
    eq(data.ports.length, 8, 'port count');
    eq(data.ports[0].number, 1, 'numbering starts at 1');
    eq(data.ports[0].label, null, 'port without a label');
  });

  await test('PUT sets a port label', async () => {
    const { status, data } = await api('PUT', `/api/switches/${switchId}/ports/3`, {
      body: { label: 'Wall socket 12/A - room 204' },
    });
    eq(status, 200, 'status');
    eq(data.label, 'Wall socket 12/A - room 204', 'opis');

    const detail = await api('GET', `/api/switches/${switchId}`);
    eq(detail.data.ports[2].label, 'Wall socket 12/A - room 204', 'label in the switch view');
  });

  await test('an empty label clears the assignment', async () => {
    await api('PUT', `/api/switches/${switchId}/ports/3`, { body: { label: '   ' } });
    const detail = await api('GET', `/api/switches/${switchId}`);
    eq(detail.data.ports[2].label, null, 'label cleared');
  });

  await test('a port out of range returns 400', async () => {
    const { status } = await api('PUT', `/api/switches/${switchId}/ports/99`, {
      body: { label: 'x' },
    });
    eq(status, 400, 'status');
  });

  await test('the switch list shows the labelled port counter', async () => {
    await api('PUT', `/api/switches/${switchId}/ports/1`, { body: { label: 'uplink' } });
    await api('PUT', `/api/switches/${switchId}/ports/2`, { body: { label: 'server' } });
    const { data } = await api('GET', '/api/switches');
    const entry = data.items.find((i) => i.id === switchId);
    ok(entry, 'the switch is missing from the list');
    eq(entry.labelledPorts, 2, 'labelled port counter');
  });

  await test('shrinking the port count removes labels that fell off', async () => {
    await api('PUT', `/api/switches/${switchId}/ports/8`, { body: { label: 'last one' } });
    const { status } = await api('PATCH', `/api/switches/${switchId}`, { body: { portCount: 4 } });
    eq(status, 200, 'status');

    const detail = await api('GET', `/api/switches/${switchId}`);
    eq(detail.data.ports.length, 4, 'port count');
    eq(detail.data.labelledPorts, undefined, 'the detail view carries no list counter');

    const list = await api('GET', '/api/switches');
    eq(list.data.items.find((i) => i.id === switchId).labelledPorts, 2, 'labels of ports 1-4 remain');
  });

  await test('GET of a missing switch returns 404', async () => {
    const { status } = await api('GET', '/api/switches/99999999');
    eq(status, 404, 'status');
  });

  await test('DELETE removes the switch together with its port labels', async () => {
    const { status } = await api('DELETE', `/api/switches/${switchId}`);
    eq(status, 200, 'status');
    const check = await api('GET', `/api/switches/${switchId}`);
    eq(check.status, 404, 'the switch still exists');
  });

  section('Authentication history');

  await test('GET /api/logs returns a list', async () => {
    const { status, data } = await api('GET', '/api/logs?limit=5');
    eq(status, 200, 'status');
    ok(typeof data.total === 'number', 'missing total field');
    ok(Array.isArray(data.items), 'items is not an array');
  });

  await test('GET /api/logs without a token returns 401', async () => {
    const { status } = await api('GET', '/api/logs', { auth: false });
    eq(status, 401, 'status');
  });

  section('Account management');

  // The password is set only on server start (ADMIN_PASSWORD),
  // so the API must not expose any route to change it.
  await test('the password change endpoint does not exist', async () => {
    const { status } = await api('POST', '/api/auth/change-password', {
      body: { currentPassword: PASSWORD, newPassword: 'SomethingElse123' },
    });
    eq(status, 404, 'status');
  });

  await test('the registration endpoint does not exist', async () => {
    const { status } = await api('POST', '/api/auth/register', {
      auth: false,
      body: { username: 'intruder', password: 'IntruderPassword123' },
    });
    eq(status, 404, 'status');
  });

  section('Deletion')

  await test('DELETE /api/macs/by-address/:mac removes the entry', async () => {
    const { status } = await api('DELETE', `/api/macs/by-address/${macA.replace(/:/g, '')}`);
    eq(status, 200, 'status');
    const check = await api('GET', `/api/macs?search=${encodeURIComponent(macA)}`);
    eq(check.data.total, 0, 'the entry still exists');
  });

  await test('deleting the same MAC again returns 404', async () => {
    const { status } = await api('DELETE', `/api/macs/by-address/${macA}`);
    eq(status, 404, 'status');
  });

  await test('DELETE /api/macs/:id removes the entry', async () => {
    const id = [...createdIds][1];
    const { status } = await api('DELETE', `/api/macs/${id}`);
    eq(status, 200, 'status');
    const check = await api('GET', `/api/macs/${id}`);
    eq(check.status, 404, 'the entry still exists');
  });

  await test('DELETE of a missing id returns 404', async () => {
    const { status } = await api('DELETE', '/api/macs/99999999');
    eq(status, 404, 'status');
  });

  section('Logout');

  await test('POST /api/auth/logout returns ok', async () => {
    const { status, data } = await api('POST', '/api/auth/logout', { auth: false });
    eq(status, 200, 'status');
    eq(data.ok, true, 'ok field');
  });
}

async function cleanup() {
  if (!token) return;
  for (const id of createdIds) {
    try {
      await api('DELETE', `/api/macs/${id}`);
    } catch {
      /* the entry may already have been deleted by a test */
    }
  }
}

(async () => {
  console.log(`API tests: ${BASE}`);
  try {
    await run();
  } catch (err) {
    console.error(`\nAborted: ${err.message}`);
    await cleanup();
    process.exit(1);
  }
  await cleanup();
  process.exit(summary('API') ? 0 : 1);
})();
