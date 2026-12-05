/* Offline tests for YerDelta synthetic permit matching logic (web/demo/match.js). */
'use strict';

const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const root = path.resolve(__dirname, '..');
const PermitDemo = require(path.join(root, 'web', 'demo', 'match.js'));

const demoDataCode = fs.readFileSync(path.join(root, 'web', 'demo', 'demo_data.js'), 'utf8');
const sandbox = { window: {} };
vm.runInNewContext(demoDataCode, sandbox);
const demo = sandbox.window.YERDELTA_DEMO;

assert.equal(demo.simulated, true);
assert.equal(demo.synthetic_registry, true);
assert.ok(Array.isArray(demo.sites) && demo.sites.length === 5);
assert.ok(Array.isArray(demo.permits) && demo.permits.length === 4);
assert.ok(demo.permits.every((p) => p.synthetic === true), 'Every demo permit must have synthetic=true');

for (const site of demo.sites) {
  const result = PermitDemo.match(site, demo.permits);
  assert.equal(
    result.status,
    site.expected,
    `Site ${site.site_id}: expected ${site.expected}, got ${result.status}`,
  );
}

// Synthetic safety guard: permits missing synthetic===true must never match.
const nonSynthetic = demo.permits.map((p) => ({ ...p, synthetic: false }));
const forcedNoMatch = PermitDemo.match(demo.sites[0], nonSynthetic);
assert.equal(forcedNoMatch.status, 'NO_MATCH');

console.log(`PASS: ${demo.sites.length} demo permit scenarios + synthetic guard verified.`);
