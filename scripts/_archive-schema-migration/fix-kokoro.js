#!/usr/bin/env node
'use strict';
const fs = require('fs');
const F = process.argv[2] || 'scripts/registry-complete.js';
let s = fs.readFileSync(F, 'utf8');

// 1) remove the misplaced kokoro block (it landed outside the object literal)
const before = s.length;
s = s.replace(/\n\s*kokoro: \{[\s\S]*?\n\s*\},\n\n\n(?=const parentProviderId)/, '\n');
if (s.length === before) console.log('[fix-kokoro] nothing removed (already clean?)');

// 2) insert kokoro INSIDE the overrides object, right after the amazon entry
const anchor = "    pricingUrl: 'https://aws.amazon.com/bedrock/pricing/'\n  },\n};";
if (s.indexOf(anchor) === -1) { console.log('[fix-kokoro] MISS amazon anchor'); process.exit(1); }
const block = [
  "    pricingUrl: 'https://aws.amazon.com/bedrock/pricing/'",
  '  },',
  '  kokoro: {',
  "    name: 'Kokoro (local ONNX TTS)', baseUrl: 'https://localhost:8880/v1', auth: 'none',",
  "    website: 'https://huggingface.co/hexgrad/Kokoro-82M',",
  "    docsUrl: 'https://huggingface.co/hexgrad/Kokoro-82M',",
  "    pricingUrl: 'https://huggingface.co/hexgrad/Kokoro-82M'",
  '  },',
  '};',
].join('\n');
s = s.replace(anchor, block);
fs.writeFileSync(F, s);
console.log('[fix-kokoro] ok');
