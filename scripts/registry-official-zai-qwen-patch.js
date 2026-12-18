const fs = require('fs');
const path = require('path');

const file = path.join(__dirname, '..', 'src', 'ai', 'ai-model-registry.json');
const registry = JSON.parse(fs.readFileSync(file, 'utf8'));
const now = '2026-09-18';
const official = {
  zai: 'https://docs.z.ai/guides/llm/glm-5.3',
  zaiFlash: 'https://docs.z.ai/guides/vlm/glm-5.3-flash',
  zaiPricing: 'https://docs.z.ai/guides/overview/pricing',
  qwenMax: 'https://www.alibabacloud.com/help/en/model-studio/qwen3-8-max',
  qwenFlash: 'https://www.alibabacloud.com/help/en/model-studio/qwen3-8-flash',
  qwenPricing: 'https://www.alibabacloud.com/help/en/model-studio/model-pricing'
};

const zai = registry.providers.zai;
if (!zai || !zai.models) throw new Error('zai provider missing');
const glm = zai.models['glm-5.3'];
glm.source = official.zai;
glm.lastVerified = now;
glm.contextWindow = 1000000;
glm.maxOutput = 131072;
glm.capabilities = { ...(glm.capabilities || {}), textIn: true, imageIn: false, videoIn: false, visionChat: false, reasoning: true, toolCalling: true, webSearch: true };
glm.advice = { ...(glm.advice || {}), summary: 'Z.AI flagship reasoning model for complex coding and agent work.', userHint: 'Use GLM-5.3 for demanding text-only reasoning and coding.' };

const flash = zai.models['glm-5.3-flash'];
Object.assign(flash, {
  label: 'GLM-5.3 Flash', family: 'glm-5', costTier: '$', costIn: 0.15, costOut: 0.5, costUnit: 'per_1m_tokens', contextWindow: 1000000, maxOutput: 131072, lastVerified: now, source: official.zaiFlash,
  strengths: ['multimodal', 'speed', 'coding', 'agent workflows'],
  advice: { summary: 'Low-cost native multimodal GLM model for visual coding and agent workflows.', recommendedFor: ['Website work', 'Image and video understanding', 'Fast agent tasks'], avoidFor: ['Image generation'], userHint: 'Best Z.AI choice when speed and vision matter.' },
  riskFlags: []
});
flash.capabilities = { textIn: true, imageIn: true, pdfIn: true, audioIn: false, videoIn: true, toolCalling: true, imageGeneration: false, videoGeneration: false, reasoning: true, writing: true, coding: true, visionChat: true, webSearch: true };
flash.uiPlacement = { mainApiSelectable: true, imageGenSelectable: false, videoGenSelectable: false, musicGenSelectable: false, ttsSelectable: false, sttSelectable: false, visionSelectable: true, capabilitiesSelectable: true };

const flashX = zai.models['glm-5.3-flashx'] || { ...flash };
Object.assign(flashX, { label: 'GLM-5.3 FlashX', costTier: '$$', costIn: 0.37, costOut: 1.25, lastVerified: now, source: official.zaiFlash, riskFlags: ['restricted'] });
flashX.capabilities = { ...flash.capabilities };
flashX.advice = { ...flash.advice, summary: 'Faster GLM-5.3 Flash variant for low-latency multimodal workflows.' };
zai.models['glm-5.3-flashx'] = flashX;
zai.docsUrl = 'https://docs.z.ai';
zai.pricingUrl = official.zaiPricing;

const qwen = registry.providers.qwen;
if (!qwen || !qwen.models) throw new Error('qwen provider missing');
qwen.baseUrl = 'https://{WorkspaceId}.ap-southeast-1.maas.aliyuncs.com/compatible-mode/v1';
qwen.docsUrl = 'https://www.alibabacloud.com/help/en/model-studio/compatibility-of-openai-with-dashscope';
qwen.pricingUrl = official.qwenPricing;

const qMax = qwen.models['qwen3.8-max'];
Object.assign(qMax, {
  label: 'Qwen3.8 Max', family: 'qwen3', costTier: '$$', costIn: 2, costOut: 6, costUnit: 'per_1m_tokens', contextWindow: 1000000, maxOutput: 131072, lastVerified: now, source: official.qwenMax,
  strengths: ['frontier coding', 'long-horizon agents', 'vision', 'office productivity'],
  advice: { summary: 'Qwen flagship multimodal model for long-horizon coding and professional workflows.', recommendedFor: ['Complex coding', 'Long documents and videos', 'Business workflows'], avoidFor: ['Lowest-cost high-volume tasks'], userHint: 'Use Qwen3.8 Max for demanding multimodal work.' },
  riskFlags: []
});
qMax.capabilities = { textIn: true, imageIn: true, pdfIn: true, audioIn: false, videoIn: true, toolCalling: true, imageGeneration: false, videoGeneration: false, reasoning: true, writing: true, coding: true, visionChat: true, webSearch: true };
qMax.uiPlacement = { mainApiSelectable: true, imageGenSelectable: false, videoGenSelectable: false, musicGenSelectable: false, ttsSelectable: false, sttSelectable: false, visionSelectable: true, capabilitiesSelectable: true };

qwen.models['qwen3.8-flash'] = {
  label: 'Qwen3.8 Flash', emoji: '⚡', family: 'qwen3', categories: ['chat', 'vision'], chatRole: 'primary',
  uiPlacement: { mainApiSelectable: true, imageGenSelectable: false, videoGenSelectable: false, musicGenSelectable: false, ttsSelectable: false, sttSelectable: false, visionSelectable: true, capabilitiesSelectable: true },
  costTier: '$', costIn: 0.15, costOut: 0.47, costUnit: 'per_1m_tokens', contextWindow: 1000000, maxOutput: 131072,
  capabilities: { textIn: true, imageIn: true, pdfIn: true, audioIn: false, videoIn: true, toolCalling: true, imageGeneration: false, videoGeneration: false, reasoning: true, writing: true, coding: true, visionChat: true, webSearch: true },
  strengths: ['multimodal', 'speed', 'coding', 'agent workflows'],
  advice: { summary: 'Fast Qwen multimodal model with 1M context for coding and agent workflows.', recommendedFor: ['Everyday multimodal chat', 'High-concurrency agents', 'Long documents and videos'], avoidFor: ['Image or video generation'], userHint: 'Best Qwen value when speed and vision matter.' },
  riskFlags: [], lastVerified: now, source: official.qwenFlash
};
registry._meta.version = '5.9.1';
registry._meta.updated = now;
registry._meta.updatedAt = new Date().toISOString();
registry._meta.lastCompleted = now;
registry._meta.description += ' | v5.9.1: official Z.AI and Alibaba Model Studio audit for GLM-5.3/Flash/FlashX and Qwen3.8 Max/Flash.';
fs.writeFileSync(file, JSON.stringify(registry, null, 2) + '\n');
console.log('patched', file, 'version', registry._meta.version);
