'use strict';

const fs = require('fs');
const path = require('path');
const express = require('express');
const cookieParser = require('cookie-parser');

const config = require('./config');
const authRoutes = require('./routes/auth.routes');
const { macRouter, logsRouter, settingsRouter } = require('./routes/mac.routes');
const { switchRouter } = require('./routes/switch.routes');

function cors(req, res, next) {
  const origin = req.get('origin');
  if (origin && config.http.corsOrigins.includes(origin)) {
    res.set('Access-Control-Allow-Origin', origin);
    res.set('Access-Control-Allow-Credentials', 'true');
    res.set('Access-Control-Allow-Headers', 'Content-Type, Authorization');
    res.set('Access-Control-Allow-Methods', 'GET, POST, PATCH, DELETE, OPTIONS');
    res.set('Vary', 'Origin');
  }
  if (req.method === 'OPTIONS') return res.sendStatus(204);
  next();
}

/**
 * Optionally serves the built panel (FRONTEND_DIST).
 * The Vue router uses history mode, so every path outside /api has to return
 * index.html - otherwise opening /macs directly would end in a 404.
 */
function serveFrontend(app) {
  const dist = config.http.frontendDist;
  if (!dist) return;

  const index = path.join(dist, 'index.html');
  if (!fs.existsSync(index)) {
    console.warn(`[http] FRONTEND_DIST points at ${dist} but there is no index.html there - skipping`);
    return;
  }

  app.use(express.static(dist));
  app.use((req, res, next) => {
    if (req.method !== 'GET' || req.path.startsWith('/api/')) return next();
    res.sendFile(index);
  });

  console.log(`[http] Serving the panel from ${dist}`);
}

function createApp() {
  const app = express();
  app.set('trust proxy', true);
  app.use(cors);
  app.use(express.json({ limit: '100kb' }));
  app.use(cookieParser());

  // The version in health makes it easy to check what actually runs after an update.
  const version = require('../package.json').version;
  app.get('/api/health', (req, res) =>
    res.json({ ok: true, version, uptime: process.uptime() })
  );

  app.use('/api/auth', authRoutes);
  app.use('/api/macs', macRouter);
  app.use('/api/logs', logsRouter);
  app.use('/api/switches', switchRouter);
  app.use('/api/settings', settingsRouter);

  serveFrontend(app);

  app.use((req, res) => res.status(404).json({ error: 'Not found' }));

  // eslint-disable-next-line no-unused-vars
  app.use((err, req, res, next) => {
    if (err && err.type === 'entity.parse.failed') {
      return res.status(400).json({ error: 'Malformed JSON' });
    }
    console.error('[http] Error:', err);
    res.status(500).json({ error: 'Server error' });
  });

  return app;
}

module.exports = { createApp };
