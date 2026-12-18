#!/usr/bin/env node
'use strict';
/**
 * YOY AI Model Registry - schema validator CLI
 * Usage: node scripts/validate-registry.js [path-to-registry.json]
 * Exit code 1 = registry violates the locked schema (must NOT be published).
 */
const fs = require('fs');
const path = require('path');
const schema = require('../src/ai/registry-schema');

const target = process.argv[2] || path.join(__dirname, '..', 'src', 'ai', 'ai-model-registry.json');
let registry;
try {
  registry = JSON.parse(fs.readFileSync(target, 'utf8'));
} catch (e) {
  console.error('[registry-schema] cannot read/parse ' + target + ': ' + e.message);
  process.exit(1);
}

const r = schema.validateRegistry(registry);

// [2026-12-13] Unknown uiPlacement keys are FATAL, not advisory.
// The declared vocabulary is schema.UI_PLACEMENT_KEYS. Any other key is read by
// NO runtime, so the intent it records is inert AND the declared flag is left
// UNSPECIFIED — which api-keys-models.js reads as "allowed" (its gate is
// `uiPlacement?.mainApiSelectable !== false`).
// Measured 2026-12-13 on c47a505c7: the registry carried the retired pair
// { "capabilities": true, "chat": false } on 15 models; this CLI printed 30
// "unknown uiPlacement key" WARNs and then said RESULT: PASS / exit 0, so
// registry:sync, scripts/registry-weekly.sh and publish-registry.yml could all
// publish the drift. Only THIS class is promoted — emoji/pricing warnings stay
// advisory so the gate does not turn into fail-on-any-warning.
// Shared fatal-warning policy — the SAME predicate scripts/sync-registry.js uses,
// so the publish gate and the propagation step can never disagree again.
const { partitionWarnings } = require('../src/ai/registry-fatal-warnings');
const { fatal: fatalPlacement, advisory } = partitionWarnings(r.warnings);

const s = r.stats;
console.log('[registry-schema] target        : ' + target);
console.log('[registry-schema] schemaVersion : ' + s.schemaVersion + ' (expected ' + schema.SCHEMA_VERSION + ')');
console.log('[registry-schema] providers     : ' + s.providers);
console.log('[registry-schema] models        : ' + s.models + ' (visible ' + s.visible + ' / hidden ' + s.hidden + ')');
console.log('[registry-schema] categories    : ' + JSON.stringify(s.byCategory));
console.log('[registry-schema] consistency   : missingEmoji=' + s.missingEmoji + ' missingPricing=' + s.missingPricing + ' missingSource=' + s.missingSource);
console.log('[registry-schema] errors        : ' + r.errors.length);
console.log('[registry-schema] warnings      : ' + r.warnings.length + ' (fatal uiPlacement: ' + fatalPlacement.length + ')');
const maxErr = Number(process.env.YOY_REG_MAX || 40);
for (const e of r.errors.slice(0, maxErr)) console.log('  ERR  ' + e.path + ' :: ' + e.msg);
if (r.errors.length > maxErr) console.log('  ... +' + (r.errors.length - maxErr) + ' more errors');
for (const f of fatalPlacement.slice(0, maxErr)) {
  console.log('  ERR  ' + f.path + ' :: ' + f.msg +
    ' (undeclared key; map it to mainApiSelectable / capabilitiesSelectable in src/ai/ai-model-registry.json, then npm run registry:sync)');
}
if (fatalPlacement.length > maxErr) console.log('  ... +' + (fatalPlacement.length - maxErr) + ' more undeclared uiPlacement keys');
for (const w of advisory.slice(0, 20)) console.log('  WARN ' + w.path + ' :: ' + w.msg);
if (advisory.length > 20) console.log('  ... +' + (advisory.length - 20) + ' more warnings');
const ok = r.valid && fatalPlacement.length === 0;
console.log('RESULT: ' + (ok ? 'PASS' : 'FAIL'));
process.exit(ok ? 0 : 1);
