'use strict';

/**
 * Tests of the administrator account configured on server start.
 *
 *   node scripts/test-admin.js
 *
 * Every step runs in its own process (fresh module cache, fresh environment),
 * because that is exactly what a server restart looks like. The database is temporary.
 */

const { spawnSync } = require('child_process');
const path = require('path');
const os = require('os');
const fs = require('fs');
const bcrypt = require('bcryptjs');
const Database = require('better-sqlite3');

const { test, eq, ok, summary, section } = require('./test-utils');

const ROOT = path.join(__dirname, '..');
const DB_FILE = path.join(os.tmpdir(), `mward-admin-test-${process.pid}.sqlite`);

/** Runs ensureAdmin in a separate process - the equivalent of one server start. */
function startServerOnce(env = {}) {
  const result = spawnSync(
    process.execPath,
    ['-e', "require('./src/db').ensureAdmin()"],
    {
      cwd: ROOT,
      encoding: 'utf8',
      env: {
        ...process.env,
        DB_FILE,
        BCRYPT_ROUNDS: '8',
        JWT_SECRET: 'test',
        RADIUS_SECRET: 'test',
        ADMIN_USERNAME: 'admin',
        ADMIN_PASSWORD: '',
        ...env,
      },
    },
  );
  if (result.status !== 0) {
    throw new Error(`ensureAdmin failed: ${result.stderr || result.stdout}`);
  }
  return result.stdout;
}

function readAdmin() {
  const db = new Database(DB_FILE, { readonly: true });
  const row = db.prepare('SELECT * FROM admins ORDER BY id LIMIT 1').get();
  const count = db.prepare('SELECT COUNT(*) AS n FROM admins').get().n;
  db.close();
  return { row, count };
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
  section('First start');

  await test('ADMIN_PASSWORD creates the account with that password', async () => {
    const output = startServerOnce({ ADMIN_PASSWORD: 'FirstPassword123' });
    const { row, count } = readAdmin();
    eq(count, 1, 'number of accounts');
    eq(row.username, 'admin', 'login');
    ok(bcrypt.compareSync('FirstPassword123', row.password_hash), 'password does not match the hash');
    ok(output.includes('Administrator account created'), 'missing account creation message');
    ok(!output.includes('FirstPassword123'), 'the configured password must not reach the log');
  });

  section('Subsequent starts');

  await test('changing ADMIN_PASSWORD replaces the password', async () => {
    const output = startServerOnce({ ADMIN_PASSWORD: 'SecondPassword456' });
    const { row, count } = readAdmin();
    eq(count, 1, 'number of accounts - a second one must not appear');
    ok(bcrypt.compareSync('SecondPassword456', row.password_hash), 'the new password was not stored');
    ok(!bcrypt.compareSync('FirstPassword123', row.password_hash), 'the old password still works');
    ok(output.includes('password'), 'no message about the password update');
  });

  await test('the same ADMIN_PASSWORD changes nothing', async () => {
    const before = readAdmin().row;
    const output = startServerOnce({ ADMIN_PASSWORD: 'SecondPassword456' });
    const after = readAdmin().row;
    eq(after.updated_at, before.updated_at, 'the row was updated needlessly');
    ok(!output.includes('updated'), 'needless password change message');
  });

  await test('no ADMIN_PASSWORD leaves the account untouched', async () => {
    const before = readAdmin().row;
    startServerOnce({ ADMIN_PASSWORD: '' });
    const after = readAdmin().row;
    eq(after.password_hash, before.password_hash, 'the hash changed');
    ok(bcrypt.compareSync('SecondPassword456', after.password_hash), 'the password stopped working');
  });

  await test('changing ADMIN_USERNAME renames the existing account', async () => {
    startServerOnce({ ADMIN_USERNAME: 'operator', ADMIN_PASSWORD: 'SecondPassword456' });
    const { row, count } = readAdmin();
    eq(count, 1, 'number of accounts');
    eq(row.username, 'operator', 'login');
    ok(bcrypt.compareSync('SecondPassword456', row.password_hash), 'the password stopped working');
  });

  section('Start without ADMIN_PASSWORD on an empty database');

  await test('a password is generated and printed once', async () => {
    cleanup();
    const output = startServerOnce({ ADMIN_PASSWORD: '' });

    const match = output.match(/password:\s*(\S+)/);
    ok(match, 'no generated password in the log');
    const generated = match[1];
    ok(generated.length >= 12, `the generated password is too short: ${generated.length} characters`);

    const { row } = readAdmin();
    ok(bcrypt.compareSync(generated, row.password_hash), 'the printed password does not match the database');

    // A second start must neither print the password again nor change it.
    const second = startServerOnce({ ADMIN_PASSWORD: '' });
    ok(!second.includes('password:'), 'the password was printed on a later start');
    ok(bcrypt.compareSync(generated, readAdmin().row.password_hash), 'the password changed after a restart');
  });
}

(async () => {
  console.log('Administrator account tests');
  cleanup();
  try {
    await run();
  } catch (err) {
    console.error(`\nAborted: ${err.message}`);
    cleanup();
    process.exit(1);
  }
  cleanup();
  process.exit(summary('ADMIN ACCOUNT') ? 0 : 1);
})();
