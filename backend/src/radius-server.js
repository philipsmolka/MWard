'use strict';

const dgram = require('dgram');
const radius = require('radius');

const config = require('./config');
const { macs, authLog } = require('./db');
const { normalizeMac, extractMac } = require('./mac');

// Vendor dictionaries are loaded before the first packet is decoded.
for (const dictionary of config.radius.dictionaries) {
  try {
    radius.add_dictionary(dictionary);
    console.log(`[radius] Dictionary added: ${dictionary}`);
  } catch (err) {
    console.error(`[radius] Could not load dictionary ${dictionary}: ${err.message}`);
  }
}

/**
 * RADIUS server for MAC Authentication Bypass (MAB).
 *
 * The switch sends an Access-Request carrying the client MAC address in
 * User-Name (and usually in Calling-Station-Id as well). We look the MAC up
 * in SQLite and answer with Access-Accept or Access-Reject.
 */

/**
 * Returns every value of an attribute: top level and Vendor-Specific alike.
 * Repeated attributes come back as arrays, hence the flattening.
 */
function attributeValues(attributes, name) {
  const values = [];
  const push = (value) => {
    if (value === undefined || value === null) return;
    if (Array.isArray(value)) values.push(...value);
    else values.push(value);
  };

  push(attributes[name]);
  if (attributes['Vendor-Specific']) push(attributes['Vendor-Specific'][name]);

  return values;
}

/**
 * Dynamic VLAN assignment attributes (RFC 3580). Returned only when the feature
 * is enabled in the configuration and the entry has a VLAN set - otherwise
 * the switch configuration alone decides where the port belongs.
 */
function vlanAttributes(vlan) {
  if (!config.radius.sendVlanAttributes || !vlan) return [];
  return [
    ['Tunnel-Type', 1, 'VLAN'],
    ['Tunnel-Medium-Type', 1, 'IEEE-802'],
    ['Tunnel-Private-Group-Id', 1, String(vlan)],
  ];
}

/**
 * Looks for the MAC address in the configured attributes (by default
 * User-Name, then Calling-Station-Id). Every vendor writes it differently,
 * so any format is accepted, including a MAC embedded in a longer value.
 */
function findMac(attributes) {
  const inspected = [];

  for (const name of config.radius.macAttributes) {
    for (const value of attributeValues(attributes, name)) {
      const text = value instanceof Buffer ? value.toString('utf8') : value;
      if (typeof text !== 'string') continue;
      inspected.push({ name, text });

      const mac = extractMac(text);
      if (mac) return { mac, raw: text, source: name };
    }
  }

  // Nothing matched - the first inspected value goes to the log so that it is
  // clear what the switch actually sent.
  const first = inspected[0];
  return { mac: null, raw: first ? first.text : null, source: first ? first.name : null };
}

function decide(packet) {
  const attrs = packet.attributes || {};
  const { mac, raw, source } = findMac(attrs);
  const base = { mac, raw, source };

  if (!mac) {
    return { ...base, accept: false, reason: 'No valid MAC address in the request' };
  }

  const entry = macs.byAddress(mac);
  if (!entry) {
    return { ...base, accept: false, reason: 'MAC is not in the database' };
  }
  if (!entry.enabled) {
    return { ...base, accept: false, reason: 'MAC is disabled' };
  }

  if (config.radius.strictMabPassword) {
    // Classic MAB: the PAP password equals the MAC address (radius.decode already decrypted it).
    // Strict normalisation on purpose - the password has to be the MAC itself, not text around one.
    const password = normalizeMac(attrs['User-Password']);
    if (password !== mac) {
      return { ...base, accept: false, reason: 'MAB password does not match the MAC address' };
    }
  }

  return { ...base, accept: true, entry, reason: null };
}

function startAuthServer() {
  const server = dgram.createSocket('udp4');

  server.on('message', (msg, rinfo) => {
    let packet;
    try {
      packet = radius.decode({ packet: msg, secret: config.radius.secret });
    } catch (err) {
      // Wrong shared secret or a malformed packet - per RFC we stay silent.
      console.warn(`[radius] Dropped packet from ${rinfo.address}:${rinfo.port} - ${err.message}`);
      return;
    }

    if (packet.code !== 'Access-Request') {
      console.warn(`[radius] Ignoring ${packet.code} packet from ${rinfo.address}`);
      return;
    }

    // radius.decode verifies Message-Authenticator whenever the attribute is present.
    // Without it the shared secret in an Access-Request cannot be checked.
    if (config.radius.requireMessageAuthenticator && !packet.attributes['Message-Authenticator']) {
      console.warn(
        `[radius] Access-Request from ${rinfo.address} without Message-Authenticator - dropped. ` +
          'Enable that attribute on the switch or set RADIUS_REQUIRE_MESSAGE_AUTH=false.'
      );
      return;
    }

    const result = decide(packet);
    const code = result.accept ? 'Access-Accept' : 'Access-Reject';
    const attributes = result.accept
      ? vlanAttributes(result.entry.vlan)
      : [['Reply-Message', result.reason || 'Access denied']];

    let response;
    try {
      response = radius.encode_response({
        packet,
        code,
        secret: config.radius.secret,
        attributes,
      });
    } catch (err) {
      console.error(`[radius] Could not encode the response: ${err.message}`);
      return;
    }

    server.send(response, 0, response.length, rinfo.port, rinfo.address, (err) => {
      if (err) console.error(`[radius] Could not send the response: ${err.message}`);
    });

    const nasIp = packet.attributes['NAS-IP-Address'] || rinfo.address;
    const nasPort = packet.attributes['NAS-Port-Id'] || packet.attributes['NAS-Port'];

    try {
      authLog.add({
        mac: result.mac,
        raw_user: result.raw,
        source_attr: result.source,
        nas_ip: String(nasIp),
        nas_port: nasPort === undefined ? null : String(nasPort),
        result: result.accept ? 'accept' : 'reject',
        reason: result.reason,
      });
    } catch (err) {
      console.error(`[radius] History entry not saved: ${err.message}`);
    }

    // The "last seen" marker on the entry - only for successful authentications.
    // Rejected attempts stay in the history; these columns are about a device
    // actually being present on the network.
    if (result.accept) {
      try {
        macs.markSeen(result.entry.id, {
          nasIp: String(nasIp),
          nasPort: nasPort === undefined ? null : String(nasPort),
        });
      } catch (err) {
        console.error(`[radius] Presence marker not saved: ${err.message}`);
      }
    }

    console.log(
      `[radius] ${code} mac=${result.mac || '?'} nas=${nasIp}` +
        // raw value and its source - essential when adding a new switch model
        (result.raw !== null ? ` ${result.source || 'brak'}="${result.raw}"` : '') +
        (result.reason ? ` reason="${result.reason}"` : '') +
        (result.accept && config.radius.sendVlanAttributes && result.entry.vlan
          ? ` vlan=${result.entry.vlan}`
          : '')
    );
  });

  server.on('error', (err) => {
    console.error(`[radius] Server error auth: ${err.message}`);
    server.close();
  });

  server.bind(config.radius.authPort, config.radius.host, () => {
    console.log(`[radius] Listening for auth on UDP ${config.radius.host}:${config.radius.authPort}`);
  });

  return server;
}

/**
 * Minimal accounting listener (UDP 1813). Switches send Accounting-Request and
 * retransmit forever without an answer - so we acknowledge them.
 */
function startAccountingServer() {
  const server = dgram.createSocket('udp4');

  // The Accounting-Request authenticator is MD5(packet with the field zeroed + secret),
  // so here the shared secret can be verified directly.
  function hasValidAuthenticator(msg) {
    if (msg.length < 20) return false;
    const zeroed = Buffer.from(msg);
    zeroed.fill(0, 4, 20);
    const expected = radius.calculate_packet_checksum(zeroed, config.radius.secret);
    return expected.equals(msg.subarray(4, 20));
  }

  server.on('message', (msg, rinfo) => {
    let packet;
    try {
      packet = radius.decode({ packet: msg, secret: config.radius.secret });
    } catch (err) {
      console.warn(`[radius-acct] Dropped packet from ${rinfo.address} - ${err.message}`);
      return;
    }
    if (packet.code !== 'Accounting-Request') return;
    if (!hasValidAuthenticator(msg)) {
      console.warn(`[radius-acct] Wrong shared secret in a packet from ${rinfo.address} - ignoring`);
      return;
    }

    const response = radius.encode_response({
      packet,
      code: 'Accounting-Response',
      secret: config.radius.secret,
    });
    server.send(response, 0, response.length, rinfo.port, rinfo.address);
  });

  server.on('error', (err) => {
    console.error(`[radius-acct] Error: ${err.message}`);
    server.close();
  });

  server.bind(config.radius.acctPort, config.radius.host, () => {
    console.log(`[radius] Listening for accounting on UDP ${config.radius.host}:${config.radius.acctPort}`);
  });

  return server;
}

module.exports = { startAuthServer, startAccountingServer, decide };
