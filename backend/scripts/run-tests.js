'use strict';

/**
 * Runs the whole end-to-end suite against an isolated instance:
 * its own database in a temporary directory, different ports, a known password.
 * Your production database and running server are left alone.
 *
 *   npm test
 */

const { spawn } = require('child_process');
const path = require('path');
const os = require('os');
const fs = require('fs');
const crypto = require('crypto');

const ROOT = path.join(__dirname, '..');
const DB_FILE = path.join(os.tmpdir(), `mward-test-${process.pid}.sqlite`);

const HTTP_PORT = process.env.TEST_HTTP_PORT || '3999';
const AUTH_PORT = process.env.TEST_RADIUS_AUTH_PORT || '18120';
const ACCT_PORT = process.env.TEST_RADIUS_ACCT_PORT || '18130';

const env = {
  ...process.env,
  DB_FILE,
  HTTP_HOST: '127.0.0.1',
  HTTP_PORT,
  API_URL: `http://127.0.0.1:${HTTP_PORT}`,
  RADIUS_HOST: '127.0.0.1',
  RADIUS_AUTH_PORT: AUTH_PORT,
  RADIUS_ACCT_PORT: ACCT_PORT,
  RADIUS_SECRET: 'test-shared-secret',
  RADIUS_ACCOUNTING: 'true',
  RADIUS_REQUIRE_MESSAGE_AUTH: 'true',
  RADIUS_STRICT_MAB_PASSWORD: 'false',
  RADIUS_SEND_VLAN: 'true', // exercise both paths: entries with and without a VLAN
  JWT_SECRET: crypto.randomBytes(32).toString('hex'),
  ADMIN_USERNAME: 'admin',
  ADMIN_PASSWORD: 'TestPassword123!',
  BCRYPT_ROUNDS: '8', // faster than the production 12
};

const serverLog = [];
let server = null;

function startServer() {
  server = spawn(process.execPath, ['server.js'], { cwd: ROOT, env });
  server.stdout.on('timestamp', (d) => serverLog.push(d.toString()));
  server.stderr.on('timestamp', (d) => serverLog.push(d.toString()));
  server.on('exit', (code, signal) => {
    if (code !== null && code !== 0 && !stopping) {
      console.error(`\n[runner] Test server exited with code ${code} (${signal || 'no signal'})`);
      console.error(serverLog.join(''));
    }
  });
}

let stopping = false;

function stopServer() {
  stopping = true;
  if (server && !server.killed) server.kill();
}

function cleanupDb() {
  for (const suffix of ['', '-wal', '-shm']) {
    try {
      fs.unlinkSync(DB_FILE + suffix);
    } catch {
      /* the file may not exist */
    }
  }
}

function runSuite(script) {
  return new Promise((resolve) => {
    const child = spawn(process.execPath, [path.join('scripts', script)], {
      cwd: ROOT,
      env,
      stdio: 'inherit',
    });
    child.on('exit', (code) => resolve(code === 0));
  });
}

(async () => {
  console.log(`[runner] Test database: ${DB_FILE}`);
  console.log(`[runner] API :${HTTP_PORT}, RADIUS :${AUTH_PORT}/:${ACCT_PORT}\n`);

  cleanupDb();
  startServer();

  let macOk = false;
  let adminOk = false;
  let migrationOk = false;
  let apiOk = false;
  let radiusOk = false;
  try {
    macOk = await runSuite('test-mac.js');
    console.log('');
    adminOk = await runSuite('test-admin.js');
    console.log('');
    migrationOk = await runSuite('test-migration.js');
    console.log('');
    apiOk = await runSuite('test-api.js');
    console.log('');
    radiusOk = await runSuite('test-radius-suite.js');
  } finally {
    stopServer();
    // Give the server a moment to close the WAL files before deleting the database.
    await new Promise((r) => setTimeout(r, 500));
    cleanupDb();
  }

  const allOk = macOk && adminOk && migrationOk && apiOk && radiusOk;

  console.log('\n=================== SUMMARY ===================');
  console.log(`  MAC      : ${macOk ? 'OK' : 'FAILED'}`);
  console.log(`  ACCOUNT  : ${adminOk ? 'OK' : 'FAILED'}`);
  console.log(`  MIGRATION: ${migrationOk ? 'OK' : 'FAILED'}`);
  console.log(`  API      : ${apiOk ? 'OK' : 'FAILED'}`);
  console.log(`  RADIUS   : ${radiusOk ? 'OK' : 'FAILED'}`);
  console.log('==============================================');

  if (!allOk) {
    console.log('\n--- test server log ---');
    console.log(serverLog.join(''));
  }

  process.exit(allOk ? 0 : 1);
})();

process.on('SIGINT', () => {
  stopServer();
  cleanupDb();
  process.exit(130);
});
