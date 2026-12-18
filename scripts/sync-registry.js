#!/usr/bin/env node
'use strict';
/**
 * YOY AI Model Registry - sync all runtime copies + rebuild the runtime cache.
 *
 * THE #1 HISTORICAL BUG: the app reads a *workspace* copy (or a <7-day cache)
 * BEFORE the bundled file, so editing only src/ai/ made "updates that never
 * applied". This script makes every copy byte-identical, or fails loudly.
 *
 * Usage: node scripts/sync-registry.js [--dry]
 */
const fs = require('fs');
const path = require('path');
const os = require('os');
const crypto = require('crypto');
const schema = require('../src/ai/registry-schema');

const dry = process.argv.includes('--dry');
const TRUTH = path.join(__dirname, '..', 'src', 'ai', 'ai-model-registry.json');
const raw = fs.readFileSync(TRUTH, 'utf8');
const md5 = (s) => crypto.createHash('md5').update(s).digest('hex');
const truthHash = md5(raw);

// ---- gate: never propagate a schema-invalid registry -----------------------
let registry;
try { registry = JSON.parse(raw); } catch (e) {
  console.error('[sync] ABORT - truth registry is not valid JSON: ' + e.message);
  process.exit(1);
}
const check = schema.validateRegistry(registry);
if (!check.valid) {
  console.error('[sync] ABORT - truth registry fails schema v1 (' + check.errors.length + ' errors). Run validate-registry.js.');
  for (const e of check.errors.slice(0, 10)) console.error('   ERR ' + e.path + ' :: ' + e.msg);
  process.exit(1);
}

// ---- gate 2: never propagate an UNDECLARED uiPlacement key -----------------
// registry-schema.js reports this class as a WARNING, so `check.valid` above stays
// true and this script would copy the drift into every runtime copy the app reads
// — src/ai-model-registry.json (the legacy duplicate), ~/YOY/workspace/ and every
// HQ agent workspace — then print RESULT: OK and exit 0.
// scripts/validate-registry.js already refuses this class, but its own remediation
// message tells people to run `npm run registry:sync`, so sync was the bypass.
// Shared policy (src/ai/registry-fatal-warnings.js) so the two gates cannot diverge.
const { fatalPlacementWarnings } = require('../src/ai/registry-fatal-warnings');
const fatalPlacement = fatalPlacementWarnings(check.warnings);
if (fatalPlacement.length) {
  console.error('[sync] ABORT - truth registry carries ' + fatalPlacement.length + ' undeclared uiPlacement key(s); refusing to propagate.');
  for (const f of fatalPlacement.slice(0, 10)) {
    console.error('   ERR ' + f.path + ' :: ' + f.msg + ' (map it to mainApiSelectable / capabilitiesSelectable, then re-run)');
  }
  console.error('[sync] Nothing was written. Run npm run registry:validate for the full report.');
  process.exit(1);
}

let dataDir = null;
try { dataDir = require('../src/runtime/paths').getDataDir(); } catch (_) {}

const targets = new Set();
const add = (p) => { if (p) targets.add(p); };

add(path.join(__dirname, '..', 'src', 'ai-model-registry.json'));  // legacy duplicate inside src/
add(path.join(os.homedir(), 'YOY', 'workspace', 'ai-model-registry.json'));
if (dataDir) add(path.join(dataDir, 'workspace', 'ai-model-registry.json'));

// every HQ agent copy: ~/YOY/<Agent>/workspace/
try {
  for (const name of fs.readdirSync(path.join(os.homedir(), 'YOY'))) {
    const p = path.join(os.homedir(), 'YOY', name, 'workspace');
    try { if (fs.statSync(p).isDirectory()) add(path.join(p, 'ai-model-registry.json')); } catch (_) {}
  }
} catch (_) {}

// ghost Windows-style cache dir (created on macOS by an old cache-path bug)
add(path.join(os.homedir(), 'AppData', 'Roaming', 'yoyai', 'cache', 'registry.json'));

const results = [];
for (const t of targets) {
  const dir = path.dirname(t);
  if (!fs.existsSync(dir)) {
    results.push({ file: t, status: 'dir-missing (skipped)' });
    continue;
  }
  let current = null;
  try { current = fs.readFileSync(t, 'utf8'); } catch (_) {}
  if (current !== null && md5(current) === truthHash) {
    results.push({ file: t, status: 'already in sync' });
    continue;
  }
  if (dry) { results.push({ file: t, status: 'WOULD WRITE' }); continue; }
  try {
    fs.writeFileSync(t, raw);
    results.push({ file: t, status: 'written' });
  } catch (e) {
    results.push({ file: t, status: 'FAILED ' + e.message });
  }
}

// ---- rebuild the runtime cache from the truth registry ---------------------
let cacheLine = 'skipped (RegistryClient unavailable)';
try {
  const RC = require('../src/runtime/registry/RegistryClient');
  const built = RC.buildFromSource(registry);
  const cacheDir = dataDir ? path.join(dataDir, 'cache') : null;
  if (cacheDir && built) {
    fs.mkdirSync(cacheDir, { recursive: true });
    const payload = Object.assign({}, built, { builtAt: new Date().toISOString(), builtFrom: TRUTH });
    const out = path.join(cacheDir, 'registry.json');
    if (!dry) fs.writeFileSync(out, JSON.stringify(payload));
    const modelCount = Object.keys(built.models || {}).length;
    cacheLine = (dry ? 'WOULD REBUILD ' : 'rebuilt ') + out + ' (' + modelCount + ' models)';
  } else {
    cacheLine = 'built payload empty - skipped';
  }
} catch (e) {
  cacheLine = 'cache rebuild failed: ' + e.message;
}

console.log('[sync] truth            : ' + TRUTH);
console.log('[sync] truth md5        : ' + truthHash);
console.log('[sync] schema           : v' + check.stats.schemaVersion + ' OK (' + check.stats.providers + ' providers / ' + check.stats.models + ' models / ' + check.stats.visible + ' visible)');
for (const r of results) console.log('[sync] ' + r.status.padEnd(22) + ' ' + r.file);
console.log('[sync] cache            : ' + cacheLine);
const failed = results.filter((r) => r.status.indexOf('FAILED') === 0).length;
console.log('[sync] RESULT           : ' + (failed ? 'FAIL (' + failed + ')' : 'OK'));
process.exit(failed ? 1 : 0);
