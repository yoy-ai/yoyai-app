#!/usr/bin/env node
'use strict';
// Scan the registry for every capability key / risk flag / uiPlacement key actually used
// and report which ones are NOT in the locked schema vocabulary.
const fs = require('fs');
const path = require('path');
const schema = require('../src/ai/registry-schema');
const target = process.argv[2] || path.join(__dirname, '..', 'src', 'ai', 'ai-model-registry.json');
const reg = JSON.parse(fs.readFileSync(target, 'utf8'));

const caps = {}; const risks = {}; const ui = {}; const extra = {};
for (const prov of Object.values(reg.providers || {})) {
  for (const m of Object.values(prov.models || {})) {
    for (const k of Object.keys(m.capabilities || {})) caps[k] = (caps[k] || 0) + 1;
    for (const f of (Array.isArray(m.riskFlags) ? m.riskFlags : [])) risks[f] = (risks[f] || 0) + 1;
    for (const k of Object.keys(m.uiPlacement || {})) ui[k] = (ui[k] || 0) + 1;
    for (const k of Object.keys(m)) extra[k] = (extra[k] || 0) + 1;
  }
}
const unknownCaps = Object.keys(caps).filter((k) => schema.CAPABILITY_KEYS.indexOf(k) === -1);
const unknownRisks = Object.keys(risks).filter((k) => schema.RISK_FLAGS.indexOf(k) === -1);
const unknownUi = Object.keys(ui).filter((k) => schema.UI_PLACEMENT_KEYS.indexOf(k) === -1);
console.log('UNKNOWN_CAPABILITY_KEYS: ' + JSON.stringify(unknownCaps));
console.log('UNKNOWN_RISK_FLAGS: ' + JSON.stringify(unknownRisks));
console.log('UNKNOWN_UI_KEYS: ' + JSON.stringify(unknownUi));
console.log('ALL_CAPABILITY_KEYS(' + Object.keys(caps).length + '): ' + Object.keys(caps).sort().join(','));
console.log('ALL_RISK_FLAGS(' + Object.keys(risks).length + '): ' + Object.keys(risks).sort().join(','));
console.log('ALL_MODEL_FIELDS(' + Object.keys(extra).length + '): ' + Object.keys(extra).sort().join(','));
