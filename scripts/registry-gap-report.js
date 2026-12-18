#!/usr/bin/env node
'use strict';
const fs = require('fs');
const path = require('path');
const schema = require('../src/ai/registry-schema');
const target = process.argv[2] || path.join(__dirname, '..', 'src', 'ai', 'ai-model-registry.json');
const reg = schema.normalizeRegistry(JSON.parse(fs.readFileSync(target, 'utf8')));
const r = schema.validateRegistry(reg);
const perModel = {};
const perProvider = {};
for (const e of r.errors) {
  const m = e.path.match(/^providers\.([^.]+)\.models\.([^.]+)\.([^.]+)$/);
  if (m) {
    const key = m[1] + '/' + m[2];
    perModel[key] = perModel[key] || [];
    perModel[key].push(m[3]);
  } else {
    perProvider[e.path] = e.msg;
  }
}
const entries = Object.entries(perModel).sort((a, b) => b[1].length - a[1].length);
const freq = {};
entries.forEach(([, f]) => f.forEach((x) => { freq[x] = (freq[x] || 0) + 1; }));
console.log('MODELS_WITH_GAPS: ' + entries.length);
console.log('FIELD_FREQ: ' + JSON.stringify(freq));
console.log('--- per model ---');
for (const [k, f] of entries) console.log(k + '  [' + Array.from(new Set(f)).join(',') + ']');
console.log('--- provider level (' + Object.keys(perProvider).length + ') ---');
for (const [k, v] of Object.entries(perProvider)) console.log(k + ' :: ' + v);
