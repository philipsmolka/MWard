'use strict';

/** Minimal test runner - no external dependencies. */

const results = [];

async function test(name, fn) {
  try {
    await fn();
    results.push({ name, ok: true });
    console.log(`  ✓ ${name}`);
  } catch (err) {
    results.push({ name, ok: false, err });
    console.log(`  ✗ ${name}`);
    console.log(`      ${err.message}`);
  }
}

function eq(actual, expected, label = 'value') {
  const a = JSON.stringify(actual);
  const e = JSON.stringify(expected);
  if (a !== e) throw new Error(`${label}: expected ${e}, got ${a}`);
}

function ok(condition, message) {
  if (!condition) throw new Error(message || 'condition not met');
}

function summary(title) {
  const failed = results.filter((r) => !r.ok);
  console.log('');
  console.log(`${title}: ${results.length - failed.length}/${results.length} passed`);
  if (failed.length) {
    console.log('Failures:');
    for (const f of failed) console.log(`  - ${f.name}: ${f.err.message}`);
  }
  return failed.length === 0;
}

function section(title) {
  console.log(`\n${title}`);
}

/** Waits until /api/health answers (the server is up). */
async function waitForServer(baseUrl, timeoutMs = 15000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const res = await fetch(`${baseUrl}/api/health`);
      if (res.ok) return true;
    } catch {
      /* not listening yet */
    }
    await new Promise((r) => setTimeout(r, 200));
  }
  throw new Error(`Server at ${baseUrl} did not answer within ${timeoutMs} ms`);
}

module.exports = { test, eq, ok, summary, section, waitForServer, results };
