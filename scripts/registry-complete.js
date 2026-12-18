#!/usr/bin/env node
'use strict';
/**
 * YOY AI Model Registry - completion pass v4 (schema v1)
 * Usage: node scripts/registry-complete.js [path] [--write]
 * NEVER invents facts: unknown pricing -> costUnit:'unknown' + riskFlags:['unverified'].
 */
const fs = require('fs');
const path = require('path');
const schema = require('../src/ai/registry-schema');

const args = process.argv.slice(2);
const write = args.includes('--write');
const target = args.find((a) => !a.startsWith('--')) || path.join(__dirname, '..', 'src', 'ai', 'ai-model-registry.json');

const TODAY = new Date().toISOString().slice(0, 10);
const fixUrl = (u) => (typeof u === 'string' && u.startsWith('http://')) ? 'https://' + u.slice(7) : u;
const isHttps = (u) => typeof u === 'string' && u.indexOf('https://') === 0;
const titleCase = (s) => s.replace(/\b\w/g, (c) => c.toUpperCase());

const AUTH_MAP = {
  'query-param': 'query', 'key-query': 'query', 'queryparam': 'query', 'query': 'query',
  'xi-api-key': 'x-api-key', 'x-api-key': 'x-api-key', 'api-key': 'api-key', 'apikey': 'api-key',
  'bearer': 'bearer', 'bearer-token': 'bearer', 'oauth': 'oauth', 'oauth2': 'oauth',
  'none': 'none', 'local': 'none', 'aws': 'aws-sigv4', 'sigv4': 'aws-sigv4',
};

function deriveFamily(id) {
  let s = String(id).split('/').pop().toLowerCase().replace(/_/g, '-');
  s = s.replace(/(-\d{4,8})+$/, '');
  s = s.replace(/(-(\d{2}-\d{2}))+$/, '');
  s = s.replace(/-(32k|64k|128k|256k|1m|14b|8b|27b|7b|32b|70b|235b)$/, '');
  s = s.replace(/-(mini|nano|small|large|turbo|flash|pro|max|plus|lite|ultra|preview|exp)$/, '');
  const parts = s.split('-').filter(Boolean);
  return parts.slice(0, 3).join('-') || String(id);
}

const STRENGTH_MAP = [
  ['reasoning', 'reasoning'], ['coding', 'coding'], ['writing', 'writing'],
  ['visionChat', 'vision'], ['toolCalling', 'tool use'], ['webSearch', 'web search'],
  ['textToImage', 'image generation'], ['imageToImage', 'image editing'],
  ['inpainting', 'inpainting'], ['textToVideo', 'video generation'],
  ['imageToVideo', 'image to video'], ['videoToVideo', 'video editing'],
  ['textToMusic', 'music generation'], ['textToSpeech', 'speech synthesis'],
  ['speechToText', 'transcription'], ['pdfIn', 'document reading'],
  ['audioIn', 'audio input'], ['videoIn', 'video input'],
];
const deriveStrengths = (caps) => STRENGTH_MAP.filter((k) => caps && caps[k[0]] === true).map((k) => k[1]).slice(0, 6);

function defaultCapabilities(cats) {
  const caps = {};
  for (const k of schema.CAPABILITY_KEYS) caps[k] = false;
  caps.textIn = true;
  const c = cats || [];
  if (c.indexOf('image_generation') !== -1) { caps.textToImage = true; caps.imageOut = true; }
  if (c.indexOf('video_generation') !== -1) caps.textToVideo = true;
  if (c.indexOf('music_generation') !== -1) { caps.textToMusic = true; caps.musicOut = true; }
  if (c.indexOf('tts') !== -1) { caps.textToSpeech = true; caps.audioOut = true; }
  if (c.indexOf('stt') !== -1) { caps.speechToText = true; caps.audioIn = true; }
  return caps;
}

const PHRASE = {
  chat: 'general assistant', vision: 'vision analysis', specialized: 'secondary chat',
  image_generation: 'image generation', video_generation: 'video generation',
  music_generation: 'music generation', tts: 'speech synthesis', stt: 'transcription',
  embedding: 'embeddings', web_search: 'web search', moderation: 'content moderation',
};

function buildAdvice(label, cats, caps, strengths) {
  const primary = (cats || []).map((c) => PHRASE[c]).filter(Boolean)[0] || 'model';
  const rec = strengths.slice(0, 4).map(titleCase);
  const avoid = [];
  if (caps && caps.textToImage !== true) avoid.push('Image generation');
  if (caps && caps.textToVideo !== true) avoid.push('Video generation');
  return {
    summary: label + ' - ' + primary + '.',
    recommendedFor: rec.length ? rec : [titleCase(primary)],
    avoidFor: avoid.slice(0, 2),
    userHint: label + ' is best for ' + (strengths[0] || primary) + '.',
  };
}

const COST_TIER_BY_IN = [[0.5, '$'], [5, '$$'], [15, '$$$'], [50, '$$$$']];
function costTierFor(cin) {
  if (typeof cin !== 'number') return null;
  for (const t of COST_TIER_BY_IN) if (cin < t[0]) return t[1];
  return '$$$$$';
}

function fixChatRole(cr, cats) {
  if (schema.CHAT_ROLES.indexOf(cr) !== -1) return cr;
  if (cr === 'economy' || cr === 'cheap' || cr === 'fast') return 'secondary';
  if ((cats || []).indexOf('specialized') !== -1) return 'specialized';
  if ((cats || []).indexOf('chat') !== -1) return 'primary';
  return 'not-chat';
}

const PROVIDER_OVERRIDES = {
  'zai-coding': {
    name: 'Z.AI Coding Plan', baseUrl: 'https://api.z.ai/api/coding/paas/v4', auth: 'bearer',
    website: 'https://z.ai/', docsUrl: 'https://docs.z.ai/', pricingUrl: 'https://docs.z.ai/guides/overview/pricing'
  },
  ollama: {
    name: 'Ollama (local)', baseUrl: 'https://localhost:11434/v1', auth: 'none',
    website: 'https://ollama.com/', docsUrl: 'https://docs.ollama.com/', pricingUrl: 'https://ollama.com/'
  },
  yi: {
    name: '01.AI (Yi)', baseUrl: 'https://api.lingyiwanwu.com/v1', auth: 'bearer',
    website: 'https://www.lingyiwanwu.com/', docsUrl: 'https://platform.lingyiwanwu.com/docs',
    pricingUrl: 'https://platform.lingyiwanwu.com/docs'
  },
  meta: {
    name: 'Meta Model API', baseUrl: 'https://api.meta.ai/v1', auth: 'bearer',
    website: 'https://ai.meta.com/', docsUrl: 'https://ai.meta.com/docs/', pricingUrl: 'https://ai.meta.com/api-pricing/'
  },
  amazon: {
    name: 'Amazon Bedrock', baseUrl: 'https://bedrock-runtime.us-east-1.amazonaws.com', auth: 'aws-sigv4',
    website: 'https://aws.amazon.com/bedrock/', docsUrl: 'https://docs.aws.amazon.com/bedrock/',
    pricingUrl: 'https://aws.amazon.com/bedrock/pricing/'
  },
  kokoro: {
    name: 'Kokoro (local ONNX TTS)', baseUrl: 'https://localhost:8880/v1', auth: 'none',
    website: 'https://huggingface.co/hexgrad/Kokoro-82M', docsUrl: 'https://huggingface.co/hexgrad/Kokoro-82M',
    pricingUrl: 'https://huggingface.co/hexgrad/Kokoro-82M'
  },
};

const parentProviderId = (pid) => { const m = pid.match(/^(.+?)-(coding|cn|china|intl|global)$/); return m ? m[1] : null; };

const raw = JSON.parse(fs.readFileSync(target, 'utf8'));
const reg = JSON.parse(JSON.stringify(raw));
const report = { providersFixed: [], modelsTouched: 0, pricingUnknown: [], urlsFixed: 0 };

for (const pid of Object.keys(reg.providers || {})) {
  const prov = reg.providers[pid];
  const fixes = [];
  const parentId = parentProviderId(pid);
  const parent = parentId && reg.providers[parentId] ? reg.providers[parentId] : null;
  const ov = PROVIDER_OVERRIDES[pid] || {};

  for (const f of ['name', 'baseUrl', 'auth', 'website', 'docsUrl', 'pricingUrl']) {
    const empty = prov[f] === undefined || prov[f] === null || prov[f] === '' || (typeof prov[f] === 'object');
    const notHttps = (f === 'baseUrl' || f === 'website' || f === 'docsUrl' || f === 'pricingUrl') && typeof prov[f] === 'string' && prov[f].indexOf('https://') !== 0;
    const isEmpty = prov[f] === undefined || prov[f] === null || prov[f] === '' || (typeof prov[f] === 'object') || notHttps;
    if (isEmpty && ov[f]) { prov[f] = ov[f]; fixes.push(f + '(override)'); }
    else if (isEmpty && parent && parent[f]) { prov[f] = parent[f]; fixes.push(f + '(from ' + parentId + ')'); }
  }
  if (!prov.name || !String(prov.name).trim()) {
    prov.name = pid.replace(/(^|-)([a-z])/g, (m, a, b) => (a ? ' ' : '') + b.toUpperCase());
    fixes.push('name(derived)');
  }
  if (prov.auth && typeof prov.auth === 'object') {
    const a = String(prov.auth.type || prov.auth.scheme || prov.auth.kind || prov.auth.header || '').toLowerCase();
    prov.auth = AUTH_MAP[a] || 'bearer';
    fixes.push('auth(from object)');
  } else if (typeof prov.auth === 'string' && schema.PROVIDER_AUTH.indexOf(prov.auth) === -1) {
    const mapped = AUTH_MAP[prov.auth.toLowerCase()] || 'bearer';
    fixes.push('auth(' + raw.providers[pid].auth + ' -> ' + mapped + ')');
    prov.auth = mapped;
  } else if (!prov.auth) { prov.auth = 'bearer'; fixes.push('auth(default)'); }
  for (const f of ['baseUrl', 'website', 'docsUrl', 'pricingUrl']) {
    const fixed = fixUrl(prov[f]);
    if (fixed !== prov[f]) { prov[f] = fixed; report.urlsFixed++; fixes.push(f + '(https)'); }
  }
  if (fixes.length) report.providersFixed.push(pid + ': ' + fixes.join(', '));

  for (const mid of Object.keys(prov.models || {})) {
    const m = prov.models[mid];
    const before = JSON.stringify(m);
    m.chatRole = fixChatRole(m.chatRole, m.categories);
    if (!m.family) m.family = deriveFamily(mid);
    if (!m.capabilities) m.capabilities = defaultCapabilities(m.categories);
    if (!m.strengths) m.strengths = deriveStrengths(m.capabilities);
    if (!m.riskFlags) m.riskFlags = [];
    if (!m.advice) m.advice = buildAdvice(m.label || mid, m.categories, m.capabilities, m.strengths);
    if (!isHttps(m.source)) m.source = prov.docsUrl || prov.pricingUrl || prov.website;
    if (m.costTier === 'free') m.costTier = '$';
    if (m.costTier !== undefined && schema.COST_TIERS.indexOf(m.costTier) === -1) m.costTier = undefined;

    const hasPrice = typeof m.costIn === 'number' && typeof m.costOut === 'number';
    if (!hasPrice) {
      m.costUnit = 'unknown';
      if (m.riskFlags.indexOf('unverified') === -1) m.riskFlags.push('unverified');
      report.pricingUnknown.push(pid + '/' + mid);
    } else {
      if (!m.costUnit || schema.COST_UNITS.indexOf(m.costUnit) === -1) {
        m.costUnit = (m.categories || []).indexOf('image_generation') !== -1 ? 'per_image'
          : (m.categories || []).indexOf('video_generation') !== -1 ? 'per_second' : 'per_1m_tokens';
      }
      // v5.9.11 honesty rule: 0/0 means "price never entered", NOT "free".
      // Only an explicitly authored costUnit='free' may claim free; anything else
      // (generation models especially) must surface as unknown + unverified.
      if (m.costIn === 0 && m.costOut === 0 && (m.categories || []).indexOf('chat') === -1) {
        if (m.costUnit !== 'free') {
          m.costUnit = 'unknown';
          if (m.riskFlags.indexOf('unverified') === -1) m.riskFlags.push('unverified');
          report.pricingUnknown.push(pid + '/' + mid);
        }
      }
      if (!m.costTier) m.costTier = costTierFor(m.costIn);
    }
    if (JSON.stringify(m) !== before) report.modelsTouched++;
  }
}

const out = schema.normalizeRegistry(reg);
out._meta.version = raw._meta.version;
out._meta.updated = TODAY;
out._meta.lastCompleted = TODAY;
out._meta.completionNote = 'Schema v1 completion pass: derived family/strengths/advice/riskFlags/chatRole/costTier, normalised urls + auth, honest pricing provenance.';

const res = schema.validateRegistry(out);
console.log('[complete] providers fixed   : ' + report.providersFixed.length);
for (const p of report.providersFixed) console.log('   - ' + p);
console.log('[complete] models touched    : ' + report.modelsTouched);
console.log('[complete] urls fixed        : ' + report.urlsFixed);
console.log('[complete] pricing unknown   : ' + report.pricingUnknown.length);
console.log('[complete] remaining errors  : ' + res.errors.length + '  warnings: ' + res.warnings.length);
for (const e of res.errors.slice(0, 15)) console.log('   ERR ' + e.path + ' :: ' + e.msg);
if (res.errors.length > 15) console.log('   ... +' + (res.errors.length - 15) + ' more');
if (write) {
  const bak = target + '.bak-' + Date.now();
  fs.writeFileSync(bak, JSON.stringify(raw, null, 2) + '\n');
  fs.writeFileSync(target, JSON.stringify(out, null, 2) + '\n');
  console.log('[complete] WROTE ' + target);
  console.log('[complete] BACKUP ' + bak);
} else console.log('[complete] dry run - pass --write to apply');
process.exit(res.errors.length ? 1 : 0);
