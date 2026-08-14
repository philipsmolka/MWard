'use strict';

/**
 * Schema migration tests - a database created by an older version has to open
 * without data loss, and new columns have to be filled from the history.
 *
 *   node scripts/test-migration.js
 */

const { spawnSync } = require('child_process');
const path = require('path');
const os = require('os');
const fs = require('fs');
const Database = require('better-sqlite3');

const { test, eq, ok, summary, section } = require('./test-utils');

const ROOT = path.join(__dirname, '..');
const DB_FILE = path.join(os.tmpdir(), `mward-migration-test-${process.pid}.sqlite`);

/** Schema from before source_attr and the "last seen" columns were added. */
function createLegacyDatabase() {
  cleanup();
  const db = new Database(DB_FILE);
  db.exec(`
    CREATE TABLE admins (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      username TEXT NOT NULL UNIQUE COLLATE NOCASE,
      password_hash TEXT NOT NULL,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE TABLE mac_addresses (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      mac TEXT NOT NULL UNIQUE,
      description TEXT,
      vlan TEXT,
      enabled INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE TABLE auth_log (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      mac TEXT,
      raw_user TEXT,
      nas_ip TEXT,
      nas_port TEXT,
      result TEXT NOT NULL,
      reason TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
  `);

  db.prepare('INSERT INTO admins (username, password_hash) VALUES (?, ?)').run('admin', 'dummy-hash');

  const insertMac = db.prepare(
    'INSERT INTO mac_addresses (mac, description, vlan, enabled) VALUES (?, ?, ?, ?)'
  );
  insertMac.run('AA:BB:CC:DD:EE:FF', 'HP printer in the front office', '20', 1);
  insertMac.run('11:22:33:44:55:66', 'Rejections only', null, 1);
  insertMac.run('99:88:77:66:55:44', null, null, 0);

  const insertLog = db.prepare(`
    INSERT INTO auth_log (mac, raw_user, nas_ip, nas_port, result, reason, created_at)
    VALUES (?, ?, ?, ?, ?, ?, ?)
  `);
  // An older accept, a newer accept from another switch, then a reject -
  // the columns have to take the last ACCEPT, not the last entry overall.
  insertLog.run('AA:BB:CC:DD:EE:FF', 'aabbccddeeff', '10.0.0.1', '1', 'accept', null, '2026-07-01 10:00:00');
  insertLog.run('AA:BB:CC:DD:EE:FF', 'aabbccddeeff', '10.0.0.7', '5', 'accept', null, '2026-07-02 11:30:00');
  insertLog.run('AA:BB:CC:DD:EE:FF', 'aabbccddeeff', '10.0.0.7', '5', 'reject', 'MAC is disabled', '2026-07-03 09:00:00');
  insertLog.run('11:22:33:44:55:66', '112233445566', '10.0.0.2', '9', 'reject', 'MAC is not in the database', '2026-07-02 08:00:00');

  db.close();
}

/** Opening the database through the application runs the migrations. */
function openWithApp() {
  const result = spawnSync(process.execPath, ['-e', "require('./src/db')"], {
    cwd: ROOT,
    encoding: 'utf8',
    env: { ...process.env, DB_FILE, JWT_SECRET: 'test', RADIUS_SECRET: 'test', ADMIN_PASSWORD: '' },
  });
  if (result.status !== 0) {
    throw new Error(`Opening the database failed: ${result.stderr || result.stdout}`);
  }
  return result.stdout;
}

function readDb() {
  const db = new Database(DB_FILE, { readonly: true });
  const macs = db.prepare('SELECT * FROM mac_addresses ORDER BY id').all();
  const columns = db
    .prepare('PRAGMA table_info(mac_addresses)')
    .all()
    .map((c) => c.name);
  const logCount = db.prepare('SELECT COUNT(*) AS n FROM auth_log').get().n;
  db.close();
  return { macs, columns, logCount };
}

function cleanup() {
  for (const suffix of ['', '-wal', '-shm']) {
    try {
      fs.unlinkSync(DB_FILE + suffix);
    } catch {
      /* the file may not exist */
    }
  }
}

async function run() {
  section('Database with the old schema');

  createLegacyDatabase();
  const output = openWithApp();
  const { macs, columns, logCount } = readDb();

  await test('missing columns were added', () => {
    for (const column of ['source_attr']) {
      ok(
        readColumns('auth_log').includes(column),
        `missing column auth_log.${column}`
      );
    }
    for (const column of ['last_seen_at', 'last_nas_ip', 'last_nas_port']) {
      ok(columns.includes(column), `missing column mac_addresses.${column}`);
    }
    ok(output.includes('Migration'), 'no migration message in the log');
  });

  await test('existing data is left untouched', () => {
    eq(macs.length, 3, 'number of MAC addresses');
    eq(macs[0].mac, 'AA:BB:CC:DD:EE:FF', 'address of the first entry');
    eq(macs[0].enabled, 1, 'enabled');
    eq(logCount, 4, 'number of history entries');
  });

  await test('the vlan column and its values are preserved', () => {
    ok(columns.includes('vlan'), 'missing vlan column');
    eq(macs[0].vlan, '20', 'vlan of the first entry');
  });

  await test('description was copied into category and dropped', () => {
    ok(!columns.includes('description'), 'the old description column still exists');
    ok(columns.includes('category'), 'missing category column');
    eq(macs[0].category, 'HP printer in the front office', 'copied text');
    eq(macs[1].category, 'Rejections only', 'copied text of the second entry');
    eq(macs[2].category, null, 'an empty description stays empty');
  });

  await test('"last seen" filled from the last SUCCESSFUL authentication', () => {
    eq(macs[0].last_seen_at, '2026-07-02 11:30:00', 'timestamp');
    eq(macs[0].last_nas_ip, '10.0.0.7', 'NAS address');
    eq(macs[0].last_nas_port, '5', 'NAS port');
  });

  await test('a MAC with rejections only gets no marker', () => {
    eq(macs[1].last_seen_at, null, 'timestamp');
    eq(macs[1].last_nas_ip, null, 'NAS address');
  });

  await test('a MAC without history gets no marker', () => {
    eq(macs[2].last_seen_at, null, 'timestamp');
  });

  section('Reopening');

  await test('a second migration changes and repeats nothing', () => {
    const secondRun = openWithApp();
    ok(!secondRun.includes('Migration'), 'the migration ran again');
    const after = readDb();
    eq(after.macs[0].last_seen_at, '2026-07-02 11:30:00', 'timestamp after reopening');
    eq(after.macs.length, 3, 'number of MAC addresses');
  });
}

function readColumns(table) {
  const db = new Database(DB_FILE, { readonly: true });
  const columns = db
    .prepare(`PRAGMA table_info(${table})`)
    .all()
    .map((c) => c.name);
  db.close();
  return columns;
}

(async () => {
  console.log('Schema migration tests');
  try {
    await run();
  } catch (err) {
    console.error(`\nAborted: ${err.message}`);
    cleanup();
    process.exit(1);
  }
  cleanup();
  process.exit(summary('MIGRATION') ? 0 : 1);
})();
