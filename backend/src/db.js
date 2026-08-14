'use strict';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const Database = require('better-sqlite3');
const bcrypt = require('bcryptjs');

const config = require('./config');

fs.mkdirSync(path.dirname(config.db.file), { recursive: true });

const db = new Database(config.db.file);
db.pragma('journal_mode = WAL');
db.pragma('foreign_keys = ON');

db.exec(`
  CREATE TABLE IF NOT EXISTS admins (
    id            INTEGER PRIMARY KEY AUTOINCREMENT,
    username      TEXT NOT NULL UNIQUE COLLATE NOCASE,
    password_hash TEXT NOT NULL,
    created_at    TEXT NOT NULL DEFAULT (datetime('now')),
    updated_at    TEXT NOT NULL DEFAULT (datetime('now'))
  );

  CREATE TABLE IF NOT EXISTS mac_addresses (
    id            INTEGER PRIMARY KEY AUTOINCREMENT,
    mac           TEXT NOT NULL UNIQUE,
    category      TEXT,
    -- Optional dynamic VLAN assignment (RFC 3580). Empty = the server sends no
    -- Tunnel-* attributes and the switch alone decides about the VLAN.
    vlan          TEXT,
    enabled       INTEGER NOT NULL DEFAULT 1,
    -- Last successful authentication: when, from which switch and port.
    -- Kept next to the entry (instead of being derived from auth_log) so that
    -- listing addresses does not have to scan the history every time.
    last_seen_at  TEXT,
    last_nas_ip   TEXT,
    last_nas_port TEXT,
    created_at    TEXT NOT NULL DEFAULT (datetime('now')),
    updated_at    TEXT NOT NULL DEFAULT (datetime('now'))
  );

  CREATE TABLE IF NOT EXISTS auth_log (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    mac         TEXT,
    raw_user    TEXT,
    source_attr TEXT,
    nas_ip      TEXT,
    nas_port    TEXT,
    result      TEXT NOT NULL,
    reason      TEXT,
    created_at  TEXT NOT NULL DEFAULT (datetime('now'))
  );

  CREATE TABLE IF NOT EXISTS switches (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    name        TEXT NOT NULL,
    description TEXT,
    port_count  INTEGER NOT NULL,
    -- Address the switch sends RADIUS requests from. Lets us match ports
    -- with the authentication history (auth_log.nas_ip + nas_port).
    nas_ip      TEXT,
    created_at  TEXT NOT NULL DEFAULT (datetime('now')),
    updated_at  TEXT NOT NULL DEFAULT (datetime('now'))
  );

  -- A row appears only once a port gets a label - an empty switch stores nothing.
  CREATE TABLE IF NOT EXISTS switch_ports (
    id          INTEGER PRIMARY KEY AUTOINCREMENT,
    switch_id   INTEGER NOT NULL REFERENCES switches (id) ON DELETE CASCADE,
    port_number INTEGER NOT NULL,
    label       TEXT NOT NULL,
    updated_at  TEXT NOT NULL DEFAULT (datetime('now')),
    UNIQUE (switch_id, port_number)
  );

  CREATE INDEX IF NOT EXISTS idx_auth_log_created ON auth_log (created_at DESC);
  CREATE INDEX IF NOT EXISTS idx_auth_log_mac ON auth_log (mac);
`);

// Migrations for databases created by an earlier schema version.
function addColumnIfMissing(table, column, definition) {
  const exists = db.prepare(`PRAGMA table_info(${table})`).all().some((c) => c.name === column);
  if (!exists) {
    db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${definition}`);
    console.log(`[db] Migration: added column ${table}.${column}`);
  }
}

addColumnIfMissing('auth_log', 'source_attr', 'TEXT');

// description -> category. Existing descriptions are copied over so that the
// migration deletes nothing silently; only then the old column goes away.
const macColumns = () => db.prepare('PRAGMA table_info(mac_addresses)').all().map((c) => c.name);

if (macColumns().includes('description')) {
  addColumnIfMissing('mac_addresses', 'category', 'TEXT');
  const moved = db
    .prepare(
      `UPDATE mac_addresses SET category = description
        WHERE (category IS NULL OR category = '') AND description IS NOT NULL AND description != ''`
    )
    .run();
  db.exec('ALTER TABLE mac_addresses DROP COLUMN description');
  console.log(
    `[db] Migration: description -> category (entries copied: ${moved.changes}), old column removed`
  );
}

addColumnIfMissing('mac_addresses', 'vlan', 'TEXT');

const macSeenColumnsAdded = ['last_seen_at', 'last_nas_ip', 'last_nas_port'].filter((column) => {
  const existed = db
    .prepare('PRAGMA table_info(mac_addresses)')
    .all()
    .some((c) => c.name === column);
  addColumnIfMissing('mac_addresses', column, 'TEXT');
  return !existed;
});

// Freshly added columns are filled from the history - otherwise entries created
// before the migration would show "never" despite having authenticated long ago.
if (macSeenColumnsAdded.length > 0 && db.prepare('SELECT COUNT(*) AS n FROM auth_log').get().n > 0) {
  const filled = db.prepare(`
    UPDATE mac_addresses
       SET last_seen_at  = (SELECT l.created_at FROM auth_log l
                             WHERE l.mac = mac_addresses.mac AND l.result = 'accept'
                             ORDER BY l.id DESC LIMIT 1),
           last_nas_ip   = (SELECT l.nas_ip FROM auth_log l
                             WHERE l.mac = mac_addresses.mac AND l.result = 'accept'
                             ORDER BY l.id DESC LIMIT 1),
           last_nas_port = (SELECT l.nas_port FROM auth_log l
                             WHERE l.mac = mac_addresses.mac AND l.result = 'accept'
                             ORDER BY l.id DESC LIMIT 1)
     WHERE EXISTS (SELECT 1 FROM auth_log l
                    WHERE l.mac = mac_addresses.mac AND l.result = 'accept')
  `).run();
  if (filled.changes > 0) {
    console.log(`[db] Migration: filled "last seen" from the history (${filled.changes})`);
  }
}

/* ------------------------------------------------------------ administrators */

const statements = {
  findAdminByUsername: db.prepare('SELECT * FROM admins WHERE username = ?'),
  findAdminById: db.prepare('SELECT * FROM admins WHERE id = ?'),
  countAdmins: db.prepare('SELECT COUNT(*) AS n FROM admins'),
  listAdmins: db.prepare('SELECT * FROM admins ORDER BY id LIMIT 1'),
  insertAdmin: db.prepare('INSERT INTO admins (username, password_hash) VALUES (?, ?)'),
  updateAdminPassword: db.prepare(
    "UPDATE admins SET password_hash = ?, updated_at = datetime('now') WHERE id = ?"
  ),
  updateAdminUsername: db.prepare(
    "UPDATE admins SET username = ?, updated_at = datetime('now') WHERE id = ?"
  ),

  findMacByAddress: db.prepare('SELECT * FROM mac_addresses WHERE mac = ?'),
  findMacById: db.prepare('SELECT * FROM mac_addresses WHERE id = ?'),
  insertMac: db.prepare(
    'INSERT INTO mac_addresses (mac, category, vlan, enabled) VALUES (@mac, @category, @vlan, @enabled)'
  ),
  updateMac: db.prepare(`
    UPDATE mac_addresses
       SET mac = @mac,
           category = @category,
           vlan = @vlan,
           enabled = @enabled,
           updated_at = datetime('now')
     WHERE id = @id
  `),
  deleteMac: db.prepare('DELETE FROM mac_addresses WHERE id = ?'),
  deleteMacByAddress: db.prepare('DELETE FROM mac_addresses WHERE mac = ?'),

  // updated_at is deliberately left alone - it marks changes made by the admin,
  // not network activity.
  markMacSeen: db.prepare(`
    UPDATE mac_addresses
       SET last_seen_at  = datetime('now'),
           last_nas_ip   = @nas_ip,
           last_nas_port = @nas_port
     WHERE id = @id
  `),

  listSwitches: db.prepare(`
    SELECT s.*, (SELECT COUNT(*) FROM switch_ports p WHERE p.switch_id = s.id) AS labelled_ports
      FROM switches s ORDER BY s.name COLLATE NOCASE
  `),
  findSwitchById: db.prepare('SELECT * FROM switches WHERE id = ?'),
  insertSwitch: db.prepare(`
    INSERT INTO switches (name, description, port_count, nas_ip)
    VALUES (@name, @description, @port_count, @nas_ip)
  `),
  updateSwitch: db.prepare(`
    UPDATE switches
       SET name = @name, description = @description, port_count = @port_count,
           nas_ip = @nas_ip, updated_at = datetime('now')
     WHERE id = @id
  `),
  deleteSwitch: db.prepare('DELETE FROM switches WHERE id = ?'),

  listPorts: db.prepare('SELECT * FROM switch_ports WHERE switch_id = ? ORDER BY port_number'),
  upsertPort: db.prepare(`
    INSERT INTO switch_ports (switch_id, port_number, label)
    VALUES (@switch_id, @port_number, @label)
    ON CONFLICT (switch_id, port_number)
    DO UPDATE SET label = @label, updated_at = datetime('now')
  `),
  deletePort: db.prepare('DELETE FROM switch_ports WHERE switch_id = ? AND port_number = ?'),
  deletePortsAbove: db.prepare('DELETE FROM switch_ports WHERE switch_id = ? AND port_number > ?'),

  insertAuthLog: db.prepare(`
    INSERT INTO auth_log (mac, raw_user, source_attr, nas_ip, nas_port, result, reason)
    VALUES (@mac, @raw_user, @source_attr, @nas_ip, @nas_port, @result, @reason)
  `),
};

/**
 * The administrator account is driven entirely by configuration - there is no
 * registration and no password change through the API. Called on every start:
 *
 *   no account + ADMIN_PASSWORD   -> creates the account with that password
 *   no account, no ADMIN_PASSWORD -> generates a password and prints it once
 *   account + different password  -> replaces it (rotation = edit .env + restart)
 *   account, no ADMIN_PASSWORD    -> keeps whatever is in the database
 */
function ensureAdmin() {
  const username = config.admin.username;

  if (statements.countAdmins.get().n === 0) {
    const generated = !config.admin.password;
    const password = config.admin.password || crypto.randomBytes(12).toString('base64url');
    statements.insertAdmin.run(username, bcrypt.hashSync(password, config.admin.bcryptRounds));

    console.log('[db] Administrator account created.');
    console.log(`[db]   login: ${username}`);
    console.log(
      generated
        ? `[db]   password: ${password}   <-- save it now, it will not be shown again`
        : '[db]   password: from ADMIN_PASSWORD'
    );
    return;
  }

  if (!config.admin.password) return; // variable not set - leave the account alone

  const admin = statements.listAdmins.get();
  const updates = [];

  if (admin.username !== username) {
    statements.updateAdminUsername.run(username, admin.id);
    updates.push(`login: ${admin.username} -> ${username}`);
  }
  if (!bcrypt.compareSync(config.admin.password, admin.password_hash)) {
    statements.updateAdminPassword.run(
      bcrypt.hashSync(config.admin.password, config.admin.bcryptRounds),
      admin.id
    );
    updates.push('password: updated from ADMIN_PASSWORD');
  }

  for (const update of updates) console.log(`[db] Administrator account - ${update}`);
}

/* -------------------------------------------------------------------- API */

const admins = {
  byUsername: (username) => statements.findAdminByUsername.get(username),
  byId: (id) => statements.findAdminById.get(id),
};

const macs = {
  byAddress: (mac) => statements.findMacByAddress.get(mac),
  byId: (id) => statements.findMacById.get(id),

  list({ search = '', enabled = null, category = null, limit = 100, offset = 0 } = {}) {
    const where = [];
    const params = {};
    if (search) {
      where.push('(mac LIKE @search OR category LIKE @search)');
      params.search = `%${search}%`;
    }
    if (enabled !== null) {
      where.push('enabled = @enabled');
      params.enabled = enabled ? 1 : 0;
    }
    if (category !== null) {
      // An empty string means "no category" - otherwise such entries could not be filtered.
      if (category === '') where.push("(category IS NULL OR category = '')");
      else {
        where.push('category = @category');
        params.category = category;
      }
    }
    const clause = where.length ? `WHERE ${where.join(' AND ')}` : '';

    const total = db.prepare(`SELECT COUNT(*) AS n FROM mac_addresses ${clause}`).get(params).n;
    const items = db
      .prepare(`SELECT * FROM mac_addresses ${clause} ORDER BY created_at DESC, id DESC LIMIT @limit OFFSET @offset`)
      .all({ ...params, limit, offset });

    return { total, items };
  },

  /** Categories present in the database - used to populate the panel filter. */
  categories: () =>
    db
      .prepare(
        `SELECT category, COUNT(*) AS count FROM mac_addresses
          WHERE category IS NOT NULL AND category != ''
          GROUP BY category ORDER BY category COLLATE NOCASE`
      )
      .all(),

  create: (data) => {
    const info = statements.insertMac.run(data);
    return statements.findMacById.get(info.lastInsertRowid);
  },
  update: (data) => {
    statements.updateMac.run(data);
    return statements.findMacById.get(data.id);
  },
  remove: (id) => statements.deleteMac.run(id).changes > 0,
  removeByAddress: (mac) => statements.deleteMacByAddress.run(mac).changes > 0,

  markSeen: (id, { nasIp = null, nasPort = null } = {}) =>
    statements.markMacSeen.run({ id, nas_ip: nasIp, nas_port: nasPort }),
};

const switches = {
  list: () => statements.listSwitches.all(),
  byId: (id) => statements.findSwitchById.get(id),

  create: (data) => statements.findSwitchById.get(statements.insertSwitch.run(data).lastInsertRowid),
  update: (data) => {
    statements.updateSwitch.run(data);
    // Shrinking the port count removes labels of ports that no longer exist.
    statements.deletePortsAbove.run(data.id, data.port_count);
    return statements.findSwitchById.get(data.id);
  },
  remove: (id) => statements.deleteSwitch.run(id).changes > 0,

  ports: (id) => statements.listPorts.all(id),
  setPort: (switchId, portNumber, label) =>
    label === null
      ? statements.deletePort.run(switchId, portNumber)
      : statements.upsertPort.run({ switch_id: switchId, port_number: portNumber, label }),

  /**
   * Last authentication on each port of the switch - matched by NAS address
   * and port number from auth_log. Without nas_ip there is nothing to match.
   */
  portActivity(nasIp) {
    if (!nasIp) return [];
    return db
      .prepare(
        `SELECT nas_port AS port, mac, result, created_at
           FROM auth_log l
          WHERE nas_ip = @nas_ip AND nas_port IS NOT NULL
            AND l.id = (SELECT MAX(id) FROM auth_log x
                         WHERE x.nas_ip = l.nas_ip AND x.nas_port = l.nas_port)`
      )
      .all({ nas_ip: nasIp });
  },
};

const authLog = {
  add: (entry) =>
    statements.insertAuthLog.run({
      mac: null,
      raw_user: null,
      source_attr: null,
      nas_ip: null,
      nas_port: null,
      reason: null,
      ...entry,
    }),

  list({ limit = 100, offset = 0, mac = null } = {}) {
    const clause = mac ? 'WHERE mac = @mac' : '';
    const params = mac ? { mac } : {};
    const total = db.prepare(`SELECT COUNT(*) AS n FROM auth_log ${clause}`).get(params).n;
    const items = db
      .prepare(`SELECT * FROM auth_log ${clause} ORDER BY id DESC LIMIT @limit OFFSET @offset`)
      .all({ ...params, limit, offset });
    return { total, items };
  },
};

module.exports = { db, admins, macs, switches, authLog, ensureAdmin };
