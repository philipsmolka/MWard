'use strict';

/**
 * RADIUS server tests (MAB) - real UDP packets are sent.
 *
 *   node scripts/test-radius-suite.js
 *
 * MAC addresses used by the tests are created through the API and removed at the end,
 * so the script also needs a running HTTP API and admin credentials.
 *
 * Environment variables (optional):
 *   API_URL, ADMIN_USERNAME, ADMIN_PASSWORD
 *   RADIUS_HOST (defaults to 127.0.0.1), RADIUS_AUTH_PORT, RADIUS_ACCT_PORT, RADIUS_SECRET
 */

const dgram = require('dgram');
const crypto = require('crypto');
const radius = require('radius');

const config = require('../src/config');
const { test, eq, ok, summary, section, waitForServer } = require('./test-utils');

const BASE = process.env.API_URL || 'http://127.0.0.1:3000';
const USERNAME = process.env.ADMIN_USERNAME || 'admin';
const PASSWORD = process.env.ADMIN_PASSWORD || 'TestPassword123!';

const HOST = process.env.RADIUS_HOST && process.env.RADIUS_HOST !== '0.0.0.0'
  ? process.env.RADIUS_HOST
  : '127.0.0.1';
const AUTH_PORT = config.radius.authPort;
const ACCT_PORT = config.radius.acctPort;
const SECRET = config.radius.secret;

let token = null;
const createdIds = new Set();

/* ------------------------------------------------------------------ helpers */

async function api(method, path, body) {
  const res = await fetch(BASE + path, {
    method,
    headers: {
      'Content-Type': 'application/json',
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  let data = null;
  try {
    data = await res.json();
  } catch {
    /* no body */
  }
  return { status: res.status, data };
}

async function login() {
  const { status, data } = await api('POST', '/api/auth/login', { username: USERNAME, password: PASSWORD });
  if (status !== 200) throw new Error(`Logging in to the API failed (status ${status})`);
  token = data.token;
}

async function addMac(mac, extra = {}) {
  const { status, data } = await api('POST', '/api/macs', { mac, ...extra });
  if (status !== 201) throw new Error(`Could not add MAC ${mac} (status ${status})`);
  createdIds.add(data.id);
  return data;
}

function randomMac() {
  const octets = ['02'];
  for (let i = 0; i < 5; i++) {
    octets.push(Math.floor(Math.random() * 256).toString(16).padStart(2, '0').toUpperCase());
  }
  return octets.join(':');
}

/**
 * Sends an Access-Request and waits for the answer.
 * Returns the decoded packet, or null when the server stayed silent (timeout).
 */
function accessRequest({
  userName,
  callingStationId,
  password,
  secret = SECRET,
  decodeSecret = SECRET,
  messageAuthenticator = true,
  port = AUTH_PORT,
  timeoutMs = 1500,
} = {}) {
  const attributes = [
    ['NAS-IP-Address', '10.0.0.1'],
    ['NAS-Port', 3],
    ['NAS-Port-Type', 'Ethernet'],
    ['Service-Type', 'Call-Check'],
  ];
  if (userName !== undefined) attributes.unshift(['User-Name', userName]);
  if (callingStationId !== undefined) attributes.push(['Calling-Station-Id', callingStationId]);
  if (password !== undefined) attributes.push(['User-Password', password]);

  const packet = radius.encode({
    code: 'Access-Request',
    secret,
    identifier: crypto.randomInt(0, 255),
    add_message_authenticator: messageAuthenticator,
    attributes,
  });

  return sendAndWait(packet, port, decodeSecret, timeoutMs);
}

function accountingRequest({ mac, secret = SECRET, port = ACCT_PORT, timeoutMs = 1500 } = {}) {
  const packet = radius.encode({
    code: 'Accounting-Request',
    secret,
    identifier: crypto.randomInt(0, 255),
    attributes: [
      ['User-Name', mac],
      ['Acct-Status-Type', 'Start'],
      ['Acct-Session-Id', '0000001'],
      ['NAS-IP-Address', '10.0.0.1'],
    ],
  });
  return sendAndWait(packet, port, secret, timeoutMs);
}

function sendAndWait(packet, port, decodeSecret, timeoutMs) {
  return new Promise((resolve, reject) => {
    const socket = dgram.createSocket('udp4');
    const timer = setTimeout(() => {
      socket.close();
      resolve(null); // no answer - for some tests that is the expected result
    }, timeoutMs);

    socket.on('message', (msg) => {
      clearTimeout(timer);
      socket.close();
      try {
        resolve(radius.decode({ packet: msg, secret: decodeSecret }));
      } catch (err) {
        reject(err);
      }
    });

    socket.on('error', (err) => {
      clearTimeout(timer);
      socket.close();
      reject(err);
    });

    socket.send(packet, 0, packet.length, port, HOST);
  });
}

/* -------------------------------------------------------------------- tests */

async function run() {
  await waitForServer(BASE);
  await login();

  const macAllowed = randomMac();
  const macDisabled = randomMac();
  const macUnknown = randomMac();

  const macVlan = randomMac();

  await addMac(macAllowed, { category: 'Computer' });
  await addMac(macVlan, { category: 'IP camera', vlan: '20' });

  await addMac(macDisabled, { category: 'Printer', enabled: false });

  section('RADIUS decision');

  await test('a MAC from the database gets Access-Accept', async () => {
    const res = await accessRequest({ userName: macAllowed, password: macAllowed });
    ok(res, 'no answer from the server');
    eq(res.code, 'Access-Accept', 'response code');
  });

  await test('a MAC outside the database gets Access-Reject', async () => {
    const res = await accessRequest({ userName: macUnknown, password: macUnknown });
    ok(res, 'no answer from the server');
    eq(res.code, 'Access-Reject', 'response code');
    ok(res.attributes['Reply-Message'], 'missing Reply-Message with the reason');
  });

  await test('a disabled MAC gets Access-Reject', async () => {
    const res = await accessRequest({ userName: macDisabled, password: macDisabled });
    ok(res, 'no answer from the server');
    eq(res.code, 'Access-Reject', 'response code');
  });

  await test('a request without a MAC address gets Access-Reject', async () => {
    const res = await accessRequest({ userName: 'some-login-without-a-mac' });
    ok(res, 'no answer from the server');
    eq(res.code, 'Access-Reject', 'response code');
  });

  section('MAC spelling conventions of different vendors');

  const hex = (m) => m.replace(/:/g, '').toLowerCase();

  for (const [label, format] of [
    ['HP/Aruba: aabbccddeeff', (m) => hex(m)],
    ['HP: AABBCCDDEEFF', (m) => hex(m).toUpperCase()],
    ['Cisco mac-delimiter hyphen: aa-bb-cc-dd-ee-ff', (m) => m.replace(/:/g, '-').toLowerCase()],
    ['Cisco IOS: aabb.ccdd.eeff', (m) => `${hex(m).slice(0, 4)}.${hex(m).slice(4, 8)}.${hex(m).slice(8)}`],
    ['Cisco IOS wielkimi: AABB.CCDD.EEFF', (m) => `${hex(m).slice(0, 4)}.${hex(m).slice(4, 8)}.${hex(m).slice(8)}`.toUpperCase()],
    ['Extreme/MikroTik: AA:BB:CC:DD:EE:FF', (m) => m.toUpperCase()],
    ['lower case with colons', (m) => m.toLowerCase()],
    ['MAC with a realm: aabbccddeeff@dot1x', (m) => `${hex(m)}@dot1x`],
  ]) {
    await test(`format ${label}`, async () => {
      const res = await accessRequest({ userName: format(macAllowed) });
      ok(res, 'no answer from the server');
      eq(res.code, 'Access-Accept', 'response code');
    });
  }

  section('Where the MAC comes from in the packet');

  await test('MAC taken from Calling-Station-Id when User-Name has none', async () => {
    const res = await accessRequest({ userName: 'host/PC-01', callingStationId: macAllowed });
    ok(res, 'no answer from the server');
    eq(res.code, 'Access-Accept', 'response code');
  });

  await test('MAC from Calling-Station-Id in a different format than stored', async () => {
    const res = await accessRequest({
      userName: 'COMPUTER-01',
      callingStationId: macAllowed.replace(/:/g, '-').toLowerCase(),
    });
    ok(res, 'no answer from the server');
    eq(res.code, 'Access-Accept', 'response code');
  });

  await test('Calling-Station-Id with an SSID suffix (WiFi controller)', async () => {
    const res = await accessRequest({
      userName: 'anonymous',
      callingStationId: `${macAllowed}:GuestWiFi`,
    });
    ok(res, 'no answer from the server');
    eq(res.code, 'Access-Accept', 'response code');
  });

  await test('User-Name takes precedence over Calling-Station-Id', async () => {
    // User-Name holds the disabled MAC, Calling-Station-Id the allowed one - User-Name wins.
    const res = await accessRequest({ userName: macDisabled, callingStationId: macAllowed });
    ok(res, 'no answer from the server');
    eq(res.code, 'Access-Reject', 'response code');
  });

  await test('an 802.1X login with no MAC anywhere ends in a rejection', async () => {
    const res = await accessRequest({ userName: 'jsmith', callingStationId: 'COMPUTER-01' });
    ok(res, 'no answer from the server');
    eq(res.code, 'Access-Reject', 'response code');
  });

  await test('a long hex string (audit-session-id) is not taken for a MAC', async () => {
    const res = await accessRequest({ userName: '0A0A0A0A00000BB000000C3D' });
    ok(res, 'no answer from the server');
    eq(res.code, 'Access-Reject', 'response code');
  });

  section('Response content');

  await test('a MAC without a VLAN gets no Tunnel-* attributes', async () => {
    const res = await accessRequest({ userName: macAllowed });
    ok(res, 'no answer from the server');
    eq(res.code, 'Access-Accept', 'response code');
    for (const attr of ['Tunnel-Type', 'Tunnel-Medium-Type', 'Tunnel-Private-Group-Id']) {
      ok(!res.attributes[attr], `unexpected attribute ${attr}`);
    }
  });

  if (config.radius.sendVlanAttributes) {
    await test('a MAC with a VLAN gets Tunnel-* attributes (RFC 3580)', async () => {
      const res = await accessRequest({ userName: macVlan });
      ok(res, 'no answer from the server');
      eq(res.code, 'Access-Accept', 'response code');
      eq(res.attributes['Tunnel-Type'][1], 'VLAN', 'Tunnel-Type');
      eq(res.attributes['Tunnel-Medium-Type'][1], 'IEEE-802', 'Tunnel-Medium-Type');
      eq(res.attributes['Tunnel-Private-Group-Id'][1], '20', 'Tunnel-Private-Group-Id');
    });
  } else {
    await test('with the VLAN option off there are no attributes despite the field', async () => {
      const res = await accessRequest({ userName: macVlan });
      ok(res, 'no answer from the server');
      ok(!res.attributes['Tunnel-Private-Group-Id'], 'unexpected Tunnel-Private-Group-Id attribute');
    });
  }

  await test('Access-Reject carries the reason', async () => {
    const res = await accessRequest({ userName: macDisabled });
    ok(res, 'no answer from the server');
    eq(res.attributes['Reply-Message'], 'MAC is disabled', 'Reply-Message');
  });

  section('Shared secret');

  await test('a packet with a wrong secret gets no answer', async () => {
    const res = await accessRequest({
      userName: macAllowed,
      secret: 'a-completely-different-secret',
      decodeSecret: 'a-completely-different-secret',
    });
    eq(res, null, 'the server answered despite a wrong secret');
  });

  if (config.radius.requireMessageAuthenticator) {
    await test('a packet without Message-Authenticator gets no answer', async () => {
      const res = await accessRequest({ userName: macAllowed, messageAuthenticator: false });
      eq(res, null, 'the server answered despite a missing Message-Authenticator');
    });
  } else {
    await test('a packet without Message-Authenticator is handled (requirement off)', async () => {
      const res = await accessRequest({ userName: macAllowed, messageAuthenticator: false });
      ok(res, 'no answer from the server');
      eq(res.code, 'Access-Accept', 'response code');
    });
  }

  section('Accounting');

  if (config.radius.enableAccounting) {
    await test('an Accounting-Request gets an Accounting-Response', async () => {
      const res = await accountingRequest({ mac: macAllowed });
      ok(res, 'no answer from the accounting server');
      eq(res.code, 'Accounting-Response', 'kod odpowiedzi');
    });

    await test('an Accounting-Request with a wrong secret gets no answer', async () => {
      const res = await accountingRequest({ mac: macAllowed, secret: 'wrong-secret' });
      eq(res, null, 'the server answered despite a wrong secret');
    });
  } else {
    console.log('  (accounting disabled in the configuration - skipping)');
  }

  section('History records');

  await test('authentication attempts reach /api/logs', async () => {
    const { status, data } = await api('GET', `/api/logs?mac=${encodeURIComponent(macDisabled)}&limit=10`);
    eq(status, 200, 'status');
    ok(data.total > 0, 'no history entries for the test MAC');
    eq(data.items[0].result, 'reject', 'result of the last attempt');
    ok(data.items[0].reason, 'missing rejection reason');
  });

  await test('a successful authentication sets "last seen" with NAS and port', async () => {
    const before = await api('GET', `/api/macs?search=${encodeURIComponent(macAllowed)}`);
    const entryBefore = before.data.items[0];
    ok(entryBefore, 'the test entry is missing');

    await accessRequest({ userName: macAllowed });

    const after = await api('GET', `/api/macs?search=${encodeURIComponent(macAllowed)}`);
    const entryAfter = after.data.items[0];
    ok(entryAfter.lastSeenAt, 'lastSeenAt was not set');
    eq(entryAfter.lastNasIp, '10.0.0.1', 'NAS address');
    eq(entryAfter.lastNasPort, '3', 'NAS port');
    eq(entryAfter.updatedAt, entryBefore.updatedAt, 'updatedAt must not change');
  });

  await test('a rejected authentication does not set "last seen"', async () => {
    await accessRequest({ userName: macDisabled });

    const { data } = await api('GET', `/api/macs?search=${encodeURIComponent(macDisabled)}`);
    eq(data.items[0].lastSeenAt, null, 'lastSeenAt of the rejected MAC');
  });

  await test('the log stores the raw value and the attribute it came from', async () => {
    const raw = `${macAllowed}:DiagnosticsSSID`;
    await accessRequest({ userName: 'anonymous', callingStationId: raw });

    const { data } = await api('GET', `/api/logs?mac=${encodeURIComponent(macAllowed)}&limit=10`);
    const entry = data.items.find((i) => i.raw_user === raw);
    ok(entry, 'no entry with the raw Calling-Station-Id value');
    eq(entry.source_attr, 'Calling-Station-Id', 'source attribute');
    eq(entry.result, 'accept', 'result');
  });
}

async function cleanup() {
  for (const id of createdIds) {
    try {
      await api('DELETE', `/api/macs/${id}`);
    } catch {
      /* ignored - cleanup */
    }
  }
}

(async () => {
  console.log(`RADIUS tests: ${HOST}:${AUTH_PORT} (acct ${ACCT_PORT}), API ${BASE}`);
  try {
    await run();
  } catch (err) {
    console.error(`\nAborted: ${err.message}`);
    await cleanup();
    process.exit(1);
  }
  await cleanup();
  process.exit(summary('RADIUS') ? 0 : 1);
})();
