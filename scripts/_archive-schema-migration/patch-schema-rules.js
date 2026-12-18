#!/usr/bin/env node
'use strict';
// Patch registry-schema.js pricing rules:
//  - visible models must declare costUnit (provenance of pricing)
//  - costIn/costOut/costTier required ONLY when pricing is actually verified
//  - costUnit 'unknown' = honest "not yet verified" state (warn, not error)
const fs = require('fs');
const F = process.argv[2] || 'src/ai/registry-schema.js';
let s = fs.readFileSync(F, 'utf8');
let n = 0;
const rep = (a, b) => {
  if (s.indexOf(a) === -1) { console.log('MISS: ' + JSON.stringify(a.slice(0, 70))); return; }
  s = s.replace(a, b); n++;
};

rep(
"const VISIBLE_MODEL_REQUIRED = [\n  'family', 'costTier', 'costIn', 'costOut', 'costUnit',\n  'capabilities', 'strengths', 'advice', 'riskFlags', 'emoji',\n];",
"const VISIBLE_MODEL_REQUIRED = [\n  'family', 'costUnit', 'capabilities', 'strengths', 'advice', 'riskFlags', 'emoji',\n];"
);

rep(
"        if (!isNumber(m.costIn) || !isNumber(m.costOut)) stats.missingPricing++;",
"        if (m.costUnit === 'unknown') {\n          stats.missingPricing++;\n          warn(M + '.costUnit', 'pricing not yet verified by official source (costUnit=unknown)');\n        } else {\n          if (!isNumber(m.costIn)) err(M + '.costIn', 'visible model must declare numeric costIn');\n          if (!isNumber(m.costOut)) err(M + '.costOut', 'visible model must declare numeric costOut');\n          if (m.costTier === undefined) err(M + '.costTier', 'visible model with verified pricing must declare costTier');\n        }"
);

fs.writeFileSync(F, s);
console.log('[patch-schema] replacements applied: ' + n);
