'use strict';

/**
 * Test client - simulates a switch sending an Access-Request (MAB).
 *
 *   node scripts/test-radius.js AA:BB:CC:DD:EE:FF [host] [port]
 */

const dgram = require('dgram');
const crypto = require('crypto');
const radius = require('radius');

const config = require('../src/config');

const mac = process.argv[2] || 'AA:BB:CC:DD:EE:FF';
const host = process.argv[3] || '127.0.0.1';
const port = Number(process.argv[4] || config.radius.authPort);

const packet = radius.encode({
  code: 'Access-Request',
  secret: config.radius.secret,
  identifier: crypto.randomInt(0, 255),
  add_message_authenticator: true,
  attributes: [
    ['User-Name', mac],
    ['User-Password', mac],
    ['Calling-Station-Id', mac],
    ['NAS-IP-Address', '10.0.0.1'],
    ['NAS-Port', 3],
    ['NAS-Port-Type', 'Ethernet'],
    ['Service-Type', 'Call-Check'],
  ],
});

const socket = dgram.createSocket('udp4');
const timeout = setTimeout(() => {
  console.error('No answer (5 s timeout)');
  socket.close();
  process.exit(1);
}, 5000);

socket.on('message', (msg) => {
  clearTimeout(timeout);
  const response = radius.decode({ packet: msg, secret: config.radius.secret });
  console.log(`Response: ${response.code}`);
  console.log('Attributes:', response.attributes);
  socket.close();
  process.exit(response.code === 'Access-Accept' ? 0 : 2);
});

socket.send(packet, 0, packet.length, port, host, (err) => {
  if (err) {
    console.error('Send error:', err.message);
    process.exit(1);
  }
  console.log(`Access-Request sent (MAC ${mac}) to ${host}:${port}`);
});
