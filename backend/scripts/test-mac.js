'use strict';

/**
 * Unit tests for MAC address recognition - conventions of different vendors.
 *
 *   node scripts/test-mac.js
 */

const { normalizeMac, extractMac } = require('../src/mac');
const { test, eq, summary, section } = require('./test-utils');

const MAC = 'AA:BB:CC:DD:EE:FF';

async function run() {
  section('normalizeMac - strict normalisation (API input)');

  const strictOk = [
    ['AA:BB:CC:DD:EE:FF', 'colons, upper case'],
    ['aa:bb:cc:dd:ee:ff', 'colons, lower case'],
    ['AA-BB-CC-DD-EE-FF', 'hyphens'],
    ['aabbccddeeff', 'no separators'],
    ['AABBCCDDEEFF', 'no separators, upper case'],
    ['aabb.ccdd.eeff', 'Cisco notation'],
    ['AABB.CCDD.EEFF', 'Cisco notation, upper case'],
    ['aa bb cc dd ee ff', 'spaces'],
    ['  AA:BB:CC:DD:EE:FF  ', 'surrounding whitespace'],
    ['aa:BB-cc.DD ee:FF', 'mixed separators'],
  ];

  for (const [input, label] of strictOk) {
    await test(`normalizeMac: ${label}`, () => {
      eq(normalizeMac(input), MAC, `input "${input}"`);
    });
  }

  const strictReject = [
    ['aabbccddeef', 'too short (11 characters)'],
    ['aabbccddeeff0', 'too long (13 characters)'],
    ['gg:hh:ii:jj:kk:ll', 'non-hex characters'],
    ['aabbccddeeff@domena.local', 'MAC with a realm'],
    ['AA:BB:CC:DD:EE:FF:MojeSSID', 'MAC with an SSID suffix'],
    ['deadbeefcafe-opis', 'hex plus text'],
    ['', 'empty string'],
    [null, 'null'],
    [undefined, 'undefined'],
    [123456789012, 'a number'],
  ];

  for (const [input, label] of strictReject) {
    await test(`normalizeMac rejects: ${label}`, () => {
      eq(normalizeMac(input), null, `input ${JSON.stringify(input)}`);
    });
  }

  section('extractMac - RADIUS attribute values');

  const extractOk = [
    ['AA:BB:CC:DD:EE:FF', MAC, 'Extreme / MikroTik / Ubiquiti'],
    ['aabbccddeeff', MAC, 'HP / Aruba (lower case, no separators)'],
    ['AABBCCDDEEFF', MAC, 'HP (upper case)'],
    ['aabb.ccdd.eeff', MAC, 'Cisco IOS (dotted notation)'],
    ['AABB.CCDD.EEFF', MAC, 'Cisco IOS (dots, upper case)'],
    ['aa-bb-cc-dd-ee-ff', MAC, 'Cisco with mac-delimiter hyphen'],
    ['AA-BB-CC-DD-EE-FF', MAC, 'Cisco with mac-delimiter hyphen, upper case'],
    ['AA:BB:CC:DD:EE:FF:MojeSSID', MAC, 'WiFi controller - MAC with an SSID suffix'],
    ['00-11-22-33-44-55:GoscinneWiFi', '00:11:22:33:44:55', 'WiFi controller - hyphens plus SSID'],
    ['aabbccddeeff@example.local', MAC, 'MAC with a realm'],
    ['AABBCCDDEEFF@dot1x', MAC, 'MAC with a realm, upper case'],
    ['DOMENA\\aabbccddeeff', MAC, 'MAC with a domain prefix'],
    ['host/PC-01 aa:bb:cc:dd:ee:ff', MAC, 'MAC at the end of a longer value'],
    // Regression: a number in the host name must not be pulled in as the first octet.
    ['SW-01-AA-BB-CC-DD-EE-FF', MAC, 'MAC after a hyphenated device name'],
    ['aabbccddeeff-port3', MAC, 'MAC at the start with a suffix'],
  ];

  for (const [input, expected, label] of extractOk) {
    await test(`extractMac: ${label}`, () => {
      eq(extractMac(input), expected, `input "${input}"`);
    });
  }

  section('extractMac - values that are not MAC addresses');

  const extractReject = [
    ['jsmith', 'a plain login (802.1X, not MAB)'],
    ['host/KOMPUTER-01', 'a host name'],
    ['0A0A0A0A00000BB000000C3D', 'Cisco audit-session-id (long hex string)'],
    ['0A0A0A0A00000BB000000C3D0000FFFF', 'an even longer hex string'],
    ['aabbccddee', 'too short'],
    ['', 'empty string'],
    ['   ', 'only spaces'],
    [null, 'null'],
  ];

  for (const [input, label] of extractReject) {
    await test(`extractMac rejects: ${label}`, () => {
      eq(extractMac(input), null, `input ${JSON.stringify(input)}`);
    });
  }

  section('extractMac - input types');

  await test('extractMac accepts a Buffer', () => {
    eq(extractMac(Buffer.from('aabbccddeeff', 'utf8')), MAC, 'Buffer holding a MAC');
  });

  await test('different spellings of one MAC give an identical result', () => {
    const forms = ['AA:BB:CC:DD:EE:FF', 'aabbccddeeff', 'aabb.ccdd.eeff', 'AA-BB-CC-DD-EE-FF'];
    const results = new Set(forms.map((f) => extractMac(f)));
    eq(results.size, 1, 'number of distinct results');
    eq([...results][0], MAC, 'result');
  });
}

(async () => {
  console.log('MAC address recognition tests');
  await run();
  process.exit(summary('MAC') ? 0 : 1);
})();
