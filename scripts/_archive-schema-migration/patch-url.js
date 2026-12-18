#!/usr/bin/env node
'use strict';
const fs = require('fs');
const F = process.argv[2] || 'scripts/registry-complete.js';
let s = fs.readFileSync(F, 'utf8');
const anchor = "    const empty = prov[f] === undefined || prov[f] === null || prov[f] === '' || (typeof prov[f] === 'object');";
if (s.indexOf(anchor) === -1) { console.log('MISS anchor'); process.exit(1); }
const add = "    const notHttps = (f === 'baseUrl' || f === 'website' || f === 'docsUrl' || f === 'pricingUrl') && typeof prov[f] === 'string' && prov[f].indexOf('https://') !== 0;";
const replacement = anchor + String.fromCharCode(10) + add + String.fromCharCode(10) + "    const isEmpty = prov[f] === undefined || prov[f] === null || prov[f] === '' || (typeof prov[f] === 'object') || notHttps;";
s = s.replace(anchor, replacement);
s = s.replace("    if (empty && ov[f]) { prov[f] = ov[f]; fixes.push(f + '(override)'); }\n    else if (empty && parent && parent[f]) { prov[f] = parent[f]; fixes.push(f + '(from ' + parentId + ')'); }",
  "    if (isEmpty && ov[f]) { prov[f] = ov[f]; fixes.push(f + '(override)'); }\n    else if (isEmpty && parent && parent[f]) { prov[f] = parent[f]; fixes.push(f + '(from ' + parentId + ')'); }");
fs.writeFileSync(F, s);
console.log('[patch-url] ok');
