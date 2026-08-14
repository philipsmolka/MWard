'use strict';

const path = require('path');
const crypto = require('crypto');

// Node >= 20.6 can read .env on its own; a missing file is not an error.
try {
  process.loadEnvFile(path.join(__dirname, '..', '.env'));
} catch {
  /* no .env - environment variables and defaults are used */
}

function bool(value, fallback) {
  if (value === undefined) return fallback;
  return ['1', 'true', 'yes', 'on'].includes(String(value).toLowerCase());
}

function int(value, fallback) {
  const n = Number.parseInt(value, 10);
  return Number.isFinite(n) ? n : fallback;
}

const jwtSecret = process.env.JWT_SECRET;
if (!jwtSecret) {
  console.warn(
    '[config] JWT_SECRET missing - generating a random one. All tokens expire on restart.'
  );
}

const radiusSecret = process.env.RADIUS_SECRET || 'testing123';
if (!process.env.RADIUS_SECRET) {
  console.warn('[config] RADIUS_SECRET missing - using the default "testing123". Change it in production.');
}

module.exports = {
  db: {
    file: process.env.DB_FILE || path.join(__dirname, '..', 'timestamp', 'mward.sqlite'),
  },
  http: {
    port: int(process.env.HTTP_PORT, 3000),
    host: process.env.HTTP_HOST || '0.0.0.0',
    // Allowed panel origins, e.g. "http://localhost:5173,http://localhost:3001"
    corsOrigins: (process.env.CORS_ORIGINS || 'http://localhost:5173')
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean),
    // Directory with the built panel (dist). Empty => the API serves /api only.
    frontendDist: process.env.FRONTEND_DIST
      ? path.resolve(__dirname, '..', process.env.FRONTEND_DIST)
      : null,
  },
  jwt: {
    secret: jwtSecret || crypto.randomBytes(48).toString('hex'),
    expiresIn: process.env.JWT_EXPIRES_IN || '8h',
    cookieName: 'mward_token',
    cookieSecure: bool(process.env.COOKIE_SECURE, false),
  },
  admin: {
    // Account created on first start (there is no registration endpoint).
    username: process.env.ADMIN_USERNAME || 'admin',
    password: process.env.ADMIN_PASSWORD || null, // null => random, printed once to the console
    bcryptRounds: int(process.env.BCRYPT_ROUNDS, 12),
    maxLoginAttempts: int(process.env.MAX_LOGIN_ATTEMPTS, 10),
    loginWindowMs: int(process.env.LOGIN_WINDOW_MS, 15 * 60 * 1000),
  },
  radius: {
    secret: radiusSecret,
    authPort: int(process.env.RADIUS_AUTH_PORT, 1812),
    acctPort: int(process.env.RADIUS_ACCT_PORT, 1813),
    host: process.env.RADIUS_HOST || '0.0.0.0',
    enableAccounting: bool(process.env.RADIUS_ACCOUNTING, true),
    // When the switch sends the MAC as the password too (classic MAB) - require a match.
    strictMabPassword: bool(process.env.RADIUS_STRICT_MAB_PASSWORD, false),
    // An Access-Request without Message-Authenticator cannot be verified against the secret,
    // so such packets are dropped by default (RFC 5080 / Blast-RADIUS mitigation).
    requireMessageAuthenticator: bool(process.env.RADIUS_REQUIRE_MESSAGE_AUTH, true),
    // Dynamic VLAN assignment (RFC 3580). Disabled by default - enable it only once
    // the switch is configured to accept a VLAN from RADIUS.
    sendVlanAttributes: bool(process.env.RADIUS_SEND_VLAN, false),
    // Attributes searched for the MAC address, in this order.
    // Vendor-Specific attributes are searched as well, when the vendor puts the MAC
    // there; that requires adding a dictionary through RADIUS_DICTIONARIES.
    macAttributes: (process.env.RADIUS_MAC_ATTRIBUTES || 'User-Name,Calling-Station-Id')
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean),
    // Additional RADIUS dictionaries (files or directories), e.g. dictionary.cisco.
    dictionaries: (process.env.RADIUS_DICTIONARIES || '')
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean),
  },
};
