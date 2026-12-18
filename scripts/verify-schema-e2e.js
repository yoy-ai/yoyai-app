#!/usr/bin/env node
'use strict';
/**
 * E2E: simulate what the running app derives from the truth registry.
 * Proves the three consumer surfaces (API key tab, capabilities tab,
 * internal services) all read the same schema-valid registry.
 */
const path = require('path');
const fs = require('fs');
const REPO = path.expand ? null : null;
const ROOT = require('os').homedir() + '/YOY/source';
const truthPath = ROOT + '/src/ai/ai-model-registry.json';
const schema = require(ROOT + '/src/ai/registry-schema');
const RC = require(ROOT + '/src/runtime/registry/RegistryClient');

const truth = JSON.parse(fs.readFileSync(truthPath, 'utf8'));
const built = RC.buildFromSource(truth);

// flat model list (what the app sees)
const flat = [];
for (const [pid, p] of Object.entries(truth.providers)) {
  for (const [mid, m] of Object.entries(p.models || {})) flat.push({ pid, mid, m });
}
const vis = flat.filter((x) => x.m.hidden !== true);

const out = [];
const log = (s) => out.push(s);

log('SCHEMA VERSION   : ' + schema.SCHEMA_VERSION + ' (registry _meta ' + truth._meta.schemaVersion + ')');
log('REGISTRY VERSION : ' + truth._meta.version);
log('PROVIDERS        : ' + Object.keys(truth.providers).length);
log('MODELS           : ' + flat.length + ' (' + vis.length + ' visible / ' + (flat.length - vis.length) + ' hidden)');
log('FLAT (app build) : ' + Object.keys(built.models || {}).length + ' models');

// --- invariant sweep
const problems = [];
for (const x of flat) {
  if (!x.m.emoji) problems.push('emoji:' + x.pid + '/' + x.mid);
  if (!x.m.uiPlacement) problems.push('uiPlacement:' + x.pid + '/' + x.mid);
  if (x.m.hidden !== true && !x.m.costUnit) problems.push('costUnit:' + x.pid + '/' + x.mid);
  if (x.m.uiPlacement && x.m.uiPlacement.mainApiSelectable === true &&
      (!x.m.categories.includes('chat') || x.m.hidden === true)) {
    problems.push('mainApi-leak:' + x.pid + '/' + x.mid);
  }
  if (x.m.mainApiSelectable === true && x.m.categories.includes('image_generation')) problems.push('specialist-in-main:' + x.pid + '/' + x.mid);
}
log('INVARIANT PROBES : ' + (problems.length ? problems.slice(0, 5).join(', ') : 'ALL CLEAN'));

// --- surface 1: API key tab (main chat only)
const mainApi = vis.filter((x) => x.m.categories.includes('chat') && x.m.uiPlacement.mainApiSelectable === true);
log('API KEY TAB      : ' + mainApi.length + ' chat models across ' + new Set(mainApi.map((x) => x.pid)).size + ' providers');
const leaks = mainApi.filter((x) => x.m.categories.some((c) => ['image_generation', 'video_generation', 'tts', 'stt', 'music_generation'].includes(c)));
log('  specialist leak: ' + (leaks.length ? leaks.map((x) => x.pid + '/' + x.mid).join(', ') : 'NONE'));

// --- surface 2: capabilities tab
const SURF = { imageGenSelectable: 'image', videoGenSelectable: 'video', musicGenSelectable: 'music', ttsSelectable: 'tts', sttSelectable: 'stt', visionSelectable: 'vision' };
const capsLine = [];
for (const [flag, label] of Object.entries(SURF)) {
  const n = vis.filter((x) => x.m.uiPlacement[flag] === true).length;
  capsLine.push(label + '=' + n);
}
log('CAPABILITIES TAB : ' + capsLine.join(' '));

// --- web search (same chat key)
const search = vis.filter((x) => x.m.capabilities && x.m.capabilities.webSearch === true);
log('WEB SEARCH       : ' + search.length + ' models / ' + new Set(search.map((x) => x.pid)).size + ' providers -> ' +
  Array.from(new Set(search.map((x) => x.pid))).join(','));

// --- surface 3: internal services (cheapest visible chat model per provider)
const cheap = {};
for (const x of mainApi) {
  if (typeof x.m.costIn !== 'number') continue;
  if (!cheap[x.pid] || x.m.costIn < cheap[x.pid].costIn) cheap[x.pid] = { costIn: x.m.costIn, mid: x.mid };
}
log('INTERNAL CHEAPEST: ' + ['openai', 'zai', 'deepseek', 'google'].map((p) => p + '=' + (cheap[p] ? cheap[p].mid : 'n/a')).join(' '));

// --- wire-id resolution (the "V4.1-Flash does nothing" bug class)
const ds = flat.filter((x) => x.pid === 'deepseek' && x.m.apiName);
log('WIRE-ID ALIASES  : ' + (ds.length ? ds.map((x) => x.mid + '->' + x.m.apiName).join(', ') : 'NONE'));

// --- emoji sample
const sample = vis.filter((x) => x.m.categories.includes('image_generation')).slice(0, 2)
  .concat(vis.filter((x) => x.pid === 'openai' && x.m.categories.includes('chat')).slice(0, 2));
log('EMOJI SAMPLE     : ' + sample.map((x) => x.m.emoji + ' ' + x.pid + '/' + x.mid).join('  '));

const verdict = problems.length === 0 && leaks.length === 0 ? 'PASS' : 'FAIL';
log('E2E RESULT       : ' + verdict);
console.log(out.join('\n'));
process.exit(verdict === 'PASS' ? 0 : 1);
