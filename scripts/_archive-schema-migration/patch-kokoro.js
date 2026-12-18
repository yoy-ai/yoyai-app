#!/usr/bin/env node
'use strict';
const fs = require('fs');
const F = process.argv[2] || 'scripts/registry-complete.js';
let s = fs.readFileSync(F, 'utf8');
const anchor = 'const parentProviderId = (pid) =>';
if (s.indexOf(anchor) === -1) { console.log('MISS anchor'); process.exit(1); }
if (s.indexOf('kokoro: {') !== -1) { console.log('already patched'); process.exit(0); }
const entry = [
  '  kokoro: {',
  "    name: 'Kokoro (local ONNX TTS)', baseUrl: 'https://localhost:8880/v1', auth: 'none',",
  "    website: 'https://huggingface.co/hexgrad/Kokoro-82M',",
  "    docsUrl: 'https://huggingface.co/hexgrad/Kokoro-82M',",
  "    pricingUrl: 'https://huggingface.co/hexgrad/Kokoro-82M'",
  '  },',
  '',
  '',
].join('\n');
s = s.replace(anchor, entry + anchor);
fs.writeFileSync(F, s);
console.log('[patch-kokoro] applied');
