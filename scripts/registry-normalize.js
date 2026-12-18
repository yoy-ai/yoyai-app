#!/usr/bin/env node
'use strict';
/**
 * YOY AI Model Registry - normalizer
 * Applies the locked schema (v1) to a registry file:
 *   - stamps _meta.schemaVersion
 *   - renames legacy fields (_hiddenReason -> hiddenReason, released -> releaseDate, ...)
 *   - canonicalises category aliases (image -> image_generation, audio-gen -> music_generation)
 *   - fills costUnit, derives emoji, repairs uiPlacement surface flags
 *   - collapses legacy visible:false -> hidden:true
 *   - writes a stable key order for readable diffs
 *
 * Usage:
 *   node scripts/registry-normalize.js [path]           # dry run (report only)
 *   node scripts/registry-normalize.js [path] --write   # write + timestamped backup
 */
const fs = require('fs');
const path = require('path');
const schema = require('../src/ai/registry-schema');

const args = process.argv.slice(2);
const write = args.includes('--write');
const target = args.find((a) => !a.startsWith('--')) ||
  path.join(__dirname, '..', 'src', 'ai', 'ai-model-registry.json');

const raw = JSON.parse(fs.readFileSync(target, 'utf8'));
const reg = schema.normalizeRegistry(raw);

const before = schema.validateRegistry(raw);
const after = schema.validateRegistry(reg);

const diff = (a, b) => before.stats[a] !== after.stats[b || a]
  ? before.stats[a] + ' -> ' + after.stats[b || a] : String(before.stats[a]);

console.log('[normalize] target        : ' + target);
console.log('[normalize] schemaVersion : ' + before.stats.schemaVersion + ' -> ' + after.stats.schemaVersion);
console.log('[normalize] models        : ' + before.stats.models + ' (visible ' + before.stats.visible + ')');
console.log('[normalize] missingEmoji  : ' + diff('missingEmoji'));
console.log('[normalize] errors        : ' + before.errors.length + ' -> ' + after.errors.length);
console.log('[normalize] warnings      : ' + before.warnings.length + ' -> ' + after.warnings.length);

const byMsg = {};
for (const e of after.errors) {
  const k = e.msg.replace(/"[^"]*"/g, '"..."');
  byMsg[k] = (byMsg[k] || 0) + 1;
}
console.log('[normalize] remaining error types:');
for (const [k, v] of Object.entries(byMsg).sort((x, y) => y[1] - x[1]).slice(0, 12)) {
  console.log('   ' + v + ' x ' + k);
}
const sample = after.errors.slice(0, 15).map((e) => e.path);
if (sample.length) console.log('[normalize] first error paths: ' + sample.join(', '));

if (write) {
  const bak = target + '.bak-' + Date.now();
  fs.writeFileSync(bak, JSON.stringify(raw, null, 2) + '\n');
  fs.writeFileSync(target, JSON.stringify(reg, null, 2) + '\n');
  console.log('[normalize] WROTE ' + target);
  console.log('[normalize] BACKUP ' + bak);
} else {
  console.log('[normalize] dry run - pass --write to apply');
}
process.exit(after.errors.length ? 1 : 0);
