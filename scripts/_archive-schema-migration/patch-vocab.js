#!/usr/bin/env node
'use strict';
const fs = require('fs');
const F = process.argv[2] || 'src/ai/registry-schema.js';
let s = fs.readFileSync(F, 'utf8');
let n = 0;
const rep = (a, b) => {
  if (s.indexOf(a) === -1) { console.log('MISS: ' + JSON.stringify(a.slice(0, 55))); return; }
  s = s.replace(a, b); n++;
};
const NL = String.fromCharCode(10);

// A) capability vocabulary additions
rep(
  "  'reasoning', 'writing', 'coding', 'visionChat', 'webSearch'," + NL + "];",
  "  'reasoning', 'writing', 'coding', 'visionChat', 'webSearch'," + NL +
  "  'structuredOutput', 'jsonMode', 'streaming', 'batchApi', 'multilingual'," + NL +
  "  'videoOut', 'audioSync', 'voiceCloning'," + NL + "];"
);

// B) risk flag additions
rep(
  "  'restricted', 'quota-limited', 'china-only', 'non-existent', 'unverified'," + NL + "];",
  "  'restricted', 'quota-limited', 'china-only', 'non-existent', 'unverified'," + NL +
  "  'legacy', 'beta', 'rate-limited'," + NL + "];"
);

// C) field rename sourceUrl -> source
rep(
  "  released: 'releaseDate'," + NL + "};",
  "  released: 'releaseDate'," + NL + "  sourceUrl: 'source'," + NL + "};"
);

// D) alias tables + normalisers, inserted before the emoji section
rep(
  "// -- Deterministic emoji rule",
  "// Alias tables: legacy key spellings -> canonical vocabulary" + NL +
  "const CAPABILITY_ALIASES = { toolUse: 'toolCalling', imageGen: 'imageGeneration', vision: 'visionChat' };" + NL +
  "const RISK_ALIASES = { 'watch-rate-limits': 'rate-limited', 'rate-limit': 'rate-limited' };" + NL + NL +
  "function normalizeCapabilities(caps) {" + NL +
  "  const out = {};" + NL +
  "  for (const k of Object.keys(caps || {})) {" + NL +
  "    const key = CAPABILITY_ALIASES[k] || k;" + NL +
  "    if (CAPABILITY_KEYS.indexOf(key) === -1) { out[k] = !!caps[k]; continue; }" + NL +
  "    out[key] = out[key] === true ? true : !!caps[k];" + NL +
  "  }" + NL +
  "  return out;" + NL +
  "}" + NL + NL +
  "function normalizeRiskFlags(flags) {" + NL +
  "  const out = [];" + NL +
  "  for (const f of (Array.isArray(flags) ? flags : [])) {" + NL +
  "    if (f === 'specialized') continue;" + NL +
  "    let key = RISK_ALIASES[f] || f;" + NL +
  "    if (typeof key === 'string' && key.indexOf('deprecated-') === 0) key = 'deprecated';" + NL +
  "    if (out.indexOf(key) === -1) out.push(key);" + NL +
  "  }" + NL +
  "  return out;" + NL +
  "}" + NL + NL +
  "// -- Deterministic emoji rule"
);

// E) wire the normalisers into normalizeModel
rep(
  "  out.uiPlacement = normalizeUiPlacement(out.uiPlacement, out.categories, out.capabilities);",
  "  if (out.capabilities) out.capabilities = normalizeCapabilities(out.capabilities);" + NL +
  "  if (out.riskFlags) out.riskFlags = normalizeRiskFlags(out.riskFlags);" + NL +
  "  out.uiPlacement = normalizeUiPlacement(out.uiPlacement, out.categories, out.capabilities);"
);

fs.writeFileSync(F, s);
console.log('[patch-vocab] replacements applied: ' + n);
