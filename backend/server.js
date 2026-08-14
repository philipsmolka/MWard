'use strict';

const config = require('./src/config');
const { ensureAdmin } = require('./src/db');
const { createApp } = require('./src/app');
const { startAuthServer, startAccountingServer } = require('./src/radius-server');

ensureAdmin();

const app = createApp();
const httpServer = app.listen(config.http.port, config.http.host, () => {
  console.log(`[http] API on http://${config.http.host}:${config.http.port}`);
});

const radiusAuth = startAuthServer();
const radiusAcct = config.radius.enableAccounting ? startAccountingServer() : null;

function shutdown(signal) {
  console.log(`\n[main] ${signal} - shutting down...`);
  httpServer.close();
  radiusAuth.close();
  if (radiusAcct) radiusAcct.close();
  setTimeout(() => process.exit(0), 500).unref();
}

process.on('SIGINT', () => shutdown('SIGINT'));
process.on('SIGTERM', () => shutdown('SIGTERM'));
