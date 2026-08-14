'use strict';

const jwt = require('jsonwebtoken');
const config = require('./config');
const { admins } = require('./db');

const ISSUER = 'mward-radius';

function signToken(admin) {
  return jwt.sign({ sub: String(admin.id), username: admin.username }, config.jwt.secret, {
    expiresIn: config.jwt.expiresIn,
    issuer: ISSUER,
  });
}

function verifyToken(token) {
  return jwt.verify(token, config.jwt.secret, { issuer: ISSUER });
}

function extractToken(req) {
  const header = req.get('authorization');
  if (header && header.startsWith('Bearer ')) return header.slice(7).trim();
  if (req.cookies && req.cookies[config.jwt.cookieName]) return req.cookies[config.jwt.cookieName];
  return null;
}

/** Middleware guarding the administrative endpoints. */
function requireAuth(req, res, next) {
  const token = extractToken(req);
  if (!token) return res.status(401).json({ error: 'Missing authentication token' });

  let payload;
  try {
    payload = verifyToken(token);
  } catch (err) {
    const expired = err.name === 'TokenExpiredError';
    return res.status(401).json({ error: expired ? 'Token expired' : 'Invalid token' });
  }

  const admin = admins.byId(Number(payload.sub));
  if (!admin) return res.status(401).json({ error: 'Account no longer exists' });

  req.admin = { id: admin.id, username: admin.username };
  next();
}

/* ------------------------------------------------- simple login rate limiter */

const attempts = new Map(); // ip -> { count, resetAt }

function loginRateLimit(req, res, next) {
  const ip = req.ip || 'unknown';
  const now = Date.now();
  const entry = attempts.get(ip);

  if (entry && entry.resetAt < now) {
    attempts.delete(ip);
  } else if (entry && entry.count >= config.admin.maxLoginAttempts) {
    const seconds = Math.ceil((entry.resetAt - now) / 1000);
    return res.status(429).json({ error: `Too many login attempts. Try again in ${seconds} s.` });
  }
  next();
}

function registerFailedLogin(ip) {
  const now = Date.now();
  const entry = attempts.get(ip);
  if (!entry || entry.resetAt < now) {
    attempts.set(ip, { count: 1, resetAt: now + config.admin.loginWindowMs });
  } else {
    entry.count += 1;
  }
}

function clearLoginAttempts(ip) {
  attempts.delete(ip);
}

function setAuthCookie(res, token) {
  res.cookie(config.jwt.cookieName, token, {
    httpOnly: true,
    sameSite: 'lax',
    secure: config.jwt.cookieSecure,
    maxAge: 8 * 60 * 60 * 1000,
  });
}

function clearAuthCookie(res) {
  res.clearCookie(config.jwt.cookieName);
}

module.exports = {
  signToken,
  verifyToken,
  requireAuth,
  loginRateLimit,
  registerFailedLogin,
  clearLoginAttempts,
  setAuthCookie,
  clearAuthCookie,
};
