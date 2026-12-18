#!/usr/bin/env node
'use strict';
const fs = require('fs');
const F = process.argv[2] || 'scripts/registry-complete.js';
let s = fs.readFileSync(F, 'utf8');
let n = 0;
const rep = (a, b) => {
  if (s.indexOf(a) === -1) { console.log('MISS: ' + JSON.stringify(a.slice(0, 60))); return; }
  s = s.replace(a, b); n++;
};

rep(
"  ollama: {\n    name: 'Ollama (local)', baseUrl: 'https://localhost:11434/v1', auth: 'none',\n    website: 'https://ollama.com/', docsUrl: 'https://docs.ollama.com/', pricingUrl: 'https://ollama.com/',\n  },\n};",
"  ollama: {\n    name: 'Ollama (local)', baseUrl: 'https://localhost:11434/v1', auth: 'none',\n    website: 'https://ollama.com/', docsUrl: 'https://docs.ollama.com/', pricingUrl: 'https://ollama.com/',\n  },\n  yi: {\n    name: '01.AI (Yi)', baseUrl: 'https://api.lingyiwanwu.com/v1', auth: 'bearer',\n    website: 'https://www.lingyiwanwu.com/', docsUrl: 'https://platform.lingyiwanwu.com/docs',\n    pricingUrl: 'https://platform.lingyiwanwu.com/docs',\n  },\n  meta: {\n    name: 'Meta Model API', baseUrl: 'https://api.meta.ai/v1', auth: 'bearer',\n    website: 'https://ai.meta.com/', docsUrl: 'https://ai.meta.com/docs/',\n    pricingUrl: 'https://ai.meta.com/api-pricing/',\n  },\n  amazon: {\n    name: 'Amazon Bedrock', baseUrl: 'https://bedrock-runtime.us-east-1.amazonaws.com', auth: 'aws-sigv4',\n    website: 'https://aws.amazon.com/bedrock/', docsUrl: 'https://docs.aws.amazon.com/bedrock/',\n    pricingUrl: 'https://aws.amazon.com/bedrock/pricing/',\n  },\n};"
);

rep(
"    if (m.costTier === 'free') m.costTier = '$';",
"    if (m.costTier === 'free') m.costTier = '$';\n    if (m.costTier !== undefined && schema.COST_TIERS.indexOf(m.costTier) === -1) m.costTier = undefined;"
);

fs.writeFileSync(F, s);
console.log('[patch-v3] replacements applied: ' + n);
