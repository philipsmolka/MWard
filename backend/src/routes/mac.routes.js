'use strict';

const express = require('express');

const config = require('../config');
const { macs, authLog } = require('../db');
const { normalizeMac } = require('../mac');
const { requireAuth } = require('../auth');

const router = express.Router();
router.use(requireAuth); // the whole administrative section requires a JWT

function parseIntParam(value, fallback, { min = 0, max = Number.MAX_SAFE_INTEGER } = {}) {
  const n = Number.parseInt(value, 10);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(Math.max(n, min), max);
}

const MAX_CATEGORY_LENGTH = 64;

function cleanCategory(value) {
  if (value === null || value === undefined) return null;
  const text = String(value).trim().slice(0, MAX_CATEGORY_LENGTH);
  return text === '' ? null : text;
}

// A VLAN may be given as a number or a name (some vendors allow names),
// so we store text but validate the allowed range for numbers.
function cleanVlan(value) {
  if (value === null || value === undefined) return { value: null };
  const text = String(value).trim();
  if (text === '') return { value: null };
  if (text.length > 32) return { error: 'A VLAN may be at most 32 characters long' };
  if (/^\d+$/.test(text)) {
    const number = Number(text);
    if (number < 1 || number > 4094) return { error: 'VLAN number has to be between 1 and 4094' };
  }
  return { value: text };
}

function toDto(row) {
  return {
    id: row.id,
    mac: row.mac,
    category: row.category,
    vlan: row.vlan,
    enabled: Boolean(row.enabled),
    lastSeenAt: row.last_seen_at,
    lastNasIp: row.last_nas_ip,
    lastNasPort: row.last_nas_port,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

// GET /api/macs?search=&enabled=&category=&limit=&offset=
router.get('/', (req, res) => {
  const enabled =
    req.query.enabled === undefined || req.query.enabled === ''
      ? null
      : ['1', 'true', 'yes'].includes(String(req.query.enabled).toLowerCase());

  // category=none selects entries without a category, no parameter = no filtering.
  const category =
    req.query.category === undefined
      ? null
      : req.query.category === 'none'
        ? ''
        : String(req.query.category);

  const { total, items } = macs.list({
    search: (req.query.search || '').toString().trim(),
    enabled,
    category,
    limit: parseIntParam(req.query.limit, 100, { min: 1, max: 1000 }),
    offset: parseIntParam(req.query.offset, 0),
  });

  res.json({ total, items: items.map(toDto) });
});

// GET /api/macs/categories - categories present in the database, with counts
router.get('/categories', (req, res) => {
  res.json({ items: macs.categories() });
});

// GET /api/macs/:id
router.get('/:id', (req, res) => {
  const row = macs.byId(Number(req.params.id));
  if (!row) return res.status(404).json({ error: 'MAC address not found' });
  res.json(toDto(row));
});

// POST /api/macs   { mac, category?, vlan?, enabled? }
router.post('/', (req, res) => {
  const { mac, category, vlan, enabled } = req.body || {};
  const normalized = normalizeMac(mac);
  if (!normalized) {
    return res.status(400).json({ error: 'Invalid MAC address (12 hex characters expected)' });
  }
  if (macs.byAddress(normalized)) {
    return res.status(409).json({ error: 'This MAC address already exists' });
  }

  const cleanedVlan = cleanVlan(vlan);
  if (cleanedVlan.error) return res.status(400).json({ error: cleanedVlan.error });

  const row = macs.create({
    mac: normalized,
    category: cleanCategory(category),
    vlan: cleanedVlan.value,
    enabled: enabled === undefined ? 1 : enabled ? 1 : 0,
  });

  res.status(201).json(toDto(row));
});

// PATCH /api/macs/:id   { mac?, category?, vlan?, enabled? }
router.patch('/:id', (req, res) => {
  const existing = macs.byId(Number(req.params.id));
  if (!existing) return res.status(404).json({ error: 'MAC address not found' });

  const { mac, category, vlan, enabled } = req.body || {};

  const cleanedVlan = vlan === undefined ? { value: existing.vlan } : cleanVlan(vlan);
  if (cleanedVlan.error) return res.status(400).json({ error: cleanedVlan.error });

  let newMac = existing.mac;
  if (mac !== undefined) {
    const normalized = normalizeMac(mac);
    if (!normalized) return res.status(400).json({ error: 'Invalid MAC address' });
    const clash = macs.byAddress(normalized);
    if (clash && clash.id !== existing.id) {
      return res.status(409).json({ error: 'This MAC address already exists' });
    }
    newMac = normalized;
  }

  const row = macs.update({
    id: existing.id,
    mac: newMac,
    category: category === undefined ? existing.category : cleanCategory(category),
    vlan: cleanedVlan.value,
    enabled: enabled === undefined ? existing.enabled : enabled ? 1 : 0,
  });

  res.json(toDto(row));
});

// DELETE /api/macs/:id
router.delete('/:id', (req, res) => {
  if (!macs.remove(Number(req.params.id))) {
    return res.status(404).json({ error: 'MAC address not found' });
  }
  res.json({ ok: true });
});

// DELETE /api/macs/by-address/:mac  - handy for the panel when only the MAC is known
router.delete('/by-address/:mac', (req, res) => {
  const normalized = normalizeMac(req.params.mac);
  if (!normalized) return res.status(400).json({ error: 'Invalid MAC address' });
  if (!macs.removeByAddress(normalized)) {
    return res.status(404).json({ error: 'MAC address not found' });
  }
  res.json({ ok: true });
});

/* ---------------------------------------------------------- server settings */

// The panel asks which optional features are enabled so that it does not show
// fields that would have no effect anyway.
const settingsRouter = express.Router();
settingsRouter.use(requireAuth);

settingsRouter.get('/', (req, res) => {
  res.json({ vlanEnabled: config.radius.sendVlanAttributes });
});

/* ------------------------------------------------- authentication history */

const logsRouter = express.Router();
logsRouter.use(requireAuth);

// GET /api/logs?mac=&limit=&offset=
logsRouter.get('/', (req, res) => {
  const mac = req.query.mac ? normalizeMac(req.query.mac) : null;
  const { total, items } = authLog.list({
    mac,
    limit: parseIntParam(req.query.limit, 100, { min: 1, max: 1000 }),
    offset: parseIntParam(req.query.offset, 0),
  });
  res.json({ total, items });
});

module.exports = { macRouter: router, logsRouter, settingsRouter };
