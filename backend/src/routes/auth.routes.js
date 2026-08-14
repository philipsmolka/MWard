'use strict';

const express = require('express');
const bcrypt = require('bcryptjs');

const config = require('../config');
const { admins } = require('../db');
const {
  signToken,
  requireAuth,
  loginRateLimit,
  registerFailedLogin,
  clearLoginAttempts,
  setAuthCookie,
  clearAuthCookie,
} = require('../auth');

const router = express.Router();

// Dummy hash: comparison takes the same time for a missing login as for a real one.
const DUMMY_HASH = bcrypt.hashSync('dummy-password-placeholder', config.admin.bcryptRounds);

// POST /api/auth/login  { username, password }
router.post('/login', loginRateLimit, (req, res) => {
  const { username, password } = req.body || {};
  if (typeof username !== 'string' || typeof password !== 'string' || !username || !password) {
    return res.status(400).json({ error: 'Required fields: username, password' });
  }

  const admin = admins.byUsername(username);
  const ok = bcrypt.compareSync(password, admin ? admin.password_hash : DUMMY_HASH) && Boolean(admin);

  if (!ok) {
    registerFailedLogin(req.ip);
    return res.status(401).json({ error: 'Invalid username or password' });
  }

  clearLoginAttempts(req.ip);
  const token = signToken(admin);
  setAuthCookie(res, token);
  res.json({
    token,
    expiresIn: config.jwt.expiresIn,
    admin: { id: admin.id, username: admin.username },
  });
});

// POST /api/auth/logout
router.post('/logout', (req, res) => {
  clearAuthCookie(res);
  res.json({ ok: true });
});

// GET /api/auth/me
router.get('/me', requireAuth, (req, res) => {
  res.json({ admin: req.admin });
});

// There is no password change endpoint - the account is set on server start
// (ADMIN_USERNAME / ADMIN_PASSWORD, see ensureAdmin in src/db.js).

module.exports = router;
