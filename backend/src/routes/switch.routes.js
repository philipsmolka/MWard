'use strict';

const express = require('express');

const { switches } = require('../db');
const { requireAuth } = require('../auth');

const router = express.Router();
router.use(requireAuth);

const MAX_NAME = 64;
const MAX_DESCRIPTION = 255;
const MAX_LABEL = 128;
// 48 ports plus uplinks is the practical ceiling for one device; above that
// the drawing stops making sense anyway.
const MAX_PORTS = 96;

function cleanText(value, max) {
  if (value === null || value === undefined) return null;
  const text = String(value).trim().slice(0, max);
  return text === '' ? null : text;
}

function parsePortCount(value) {
  const n = Number.parseInt(value, 10);
  if (!Number.isFinite(n) || n < 1 || n > MAX_PORTS) {
    return { error: `Port count has to be between 1 and ${MAX_PORTS}` };
  }
  return { value: n };
}

function toDto(row) {
  return {
    id: row.id,
    name: row.name,
    description: row.description,
    portCount: row.port_count,
    nasIp: row.nas_ip,
    labelledPorts: row.labelled_ports,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

// GET /api/switches
router.get('/', (req, res) => {
  res.json({ items: switches.list().map(toDto) });
});

// GET /api/switches/:id - switch with port labels and the latest activity
router.get('/:id', (req, res) => {
  const row = switches.byId(Number(req.params.id));
  if (!row) return res.status(404).json({ error: 'Switch not found' });

  const labels = new Map(switches.ports(row.id).map((p) => [p.port_number, p.label]));
  const activity = new Map(
    switches.portActivity(row.nas_ip).map((a) => [Number(a.port), a])
  );

  const ports = [];
  for (let number = 1; number <= row.port_count; number++) {
    const last = activity.get(number);
    ports.push({
      number,
      label: labels.get(number) ?? null,
      lastMac: last ? last.mac : null,
      lastResult: last ? last.result : null,
      lastSeenAt: last ? last.created_at : null,
    });
  }

  res.json({ ...toDto(row), ports });
});

// POST /api/switches   { name, portCount, description?, nasIp? }
router.post('/', (req, res) => {
  const { name, description, portCount, nasIp } = req.body || {};

  const cleanName = cleanText(name, MAX_NAME);
  if (!cleanName) return res.status(400).json({ error: 'Name is required' });

  const ports = parsePortCount(portCount);
  if (ports.error) return res.status(400).json({ error: ports.error });

  const row = switches.create({
    name: cleanName,
    description: cleanText(description, MAX_DESCRIPTION),
    port_count: ports.value,
    nas_ip: cleanText(nasIp, 45),
  });

  res.status(201).json(toDto(row));
});

// PATCH /api/switches/:id
router.patch('/:id', (req, res) => {
  const existing = switches.byId(Number(req.params.id));
  if (!existing) return res.status(404).json({ error: 'Switch not found' });

  const { name, description, portCount, nasIp } = req.body || {};

  let cleanName = existing.name;
  if (name !== undefined) {
    cleanName = cleanText(name, MAX_NAME);
    if (!cleanName) return res.status(400).json({ error: 'Name cannot be empty' });
  }

  let ports = { value: existing.port_count };
  if (portCount !== undefined) {
    ports = parsePortCount(portCount);
    if (ports.error) return res.status(400).json({ error: ports.error });
  }

  const row = switches.update({
    id: existing.id,
    name: cleanName,
    description:
      description === undefined ? existing.description : cleanText(description, MAX_DESCRIPTION),
    port_count: ports.value,
    nas_ip: nasIp === undefined ? existing.nas_ip : cleanText(nasIp, 45),
  });

  res.json(toDto(row));
});

// DELETE /api/switches/:id
router.delete('/:id', (req, res) => {
  if (!switches.remove(Number(req.params.id))) {
    return res.status(404).json({ error: 'Switch not found' });
  }
  res.json({ ok: true });
});

// PUT /api/switches/:id/ports/:port   { label }  - an empty label clears it
router.put('/:id/ports/:port', (req, res) => {
  const row = switches.byId(Number(req.params.id));
  if (!row) return res.status(404).json({ error: 'Switch not found' });

  const number = Number.parseInt(req.params.port, 10);
  if (!Number.isFinite(number) || number < 1 || number > row.port_count) {
    return res.status(400).json({ error: `This switch has ports 1-${row.port_count}` });
  }

  const label = cleanText((req.body || {}).label, MAX_LABEL);
  switches.setPort(row.id, number, label);

  res.json({ number, label });
});

module.exports = { switchRouter: router };
