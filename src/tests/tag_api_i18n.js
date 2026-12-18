const fs = require("fs");
const path = require("path");

const htmlFile = path.join(__dirname, "..", "renderer", "index.html");
let html = fs.readFileSync(htmlFile, "utf8");

const replacements = [
  // Summary text
  [
    "❓ What is an API key and why do I need one?",
    '<span data-i18n="api_what_is_key">❓ What is an API key and why do I need one?</span>',
  ],
  // Explanation block
  [
    "<b>🤖 Think of YOY like a body without a brain.</b> \n                  YOY needs to connect to an AI service to think and answer your questions.",
    '<b data-i18n="api_explain_brain">🤖 Think of YOY like a body without a brain.</b> \n                  <span data-i18n="api_explain_brain_desc">YOY needs to connect to an AI service to think and answer your questions.</span>',
  ],
  [
    "<b>🔑 An API key is like a password.</b> \n                  You get it from an AI provider (like MiniMax, OpenAI, or Google). \n                  It lets YOY use their AI brains.",
    '<b data-i18n="api_explain_password">🔑 An API key is like a password.</b> \n                  <span data-i18n="api_explain_password_desc">You get it from an AI provider (like MiniMax, OpenAI, or Google). \n                  It lets YOY use their AI brains.</span>',
  ],
  ["<b>🆓 Don't want to pay?</b>", '<b data-i18n="api_free_title">🆓 Don\'t want to pay?</b>'],
  [
    "<li><b>MiniMax</b> — Generous free tier, great for coding</li>",
    '<li data-i18n="api_free_minimax"><b>MiniMax</b> — Generous free tier, great for coding</li>',
  ],
  [
    "<li><b>Google Gemini</b> — Good free option</li>",
    '<li data-i18n="api_free_gemini"><b>Google Gemini</b> — Good free option</li>',
  ],
  [
    "<b>🔒 Is it safe?</b><br>\n                Yes! Your API key is stored only on YOUR computer. YOY never sends it anywhere else.",
    '<b data-i18n="api_safe_title">🔒 Is it safe?</b><br>\n                <span data-i18n="api_safe_desc">Yes! Your API key is stored only on YOUR computer. YOY never sends it anywhere else.</span>',
  ],
  // API Key label
  [
    "<label>🔑 Your API Key — Get one from the provider below. It's free to start!</label>",
    '<label data-i18n="api_key_label">🔑 Your API Key — Get one from the provider below. It\'s free to start!</label>',
  ],
  // Placeholders
  [
    'placeholder="Paste your API key here (e.g., sk-abc123...)"',
    'data-i18n-placeholder="api_key_placeholder" placeholder="Paste your API key here (e.g., sk-abc123...)"',
  ],
  [
    "placeholder=\"Give this a name (e.g., 'My ChatGPT')\"",
    'data-i18n-placeholder="api_key_name_placeholder" placeholder="Give this a name (e.g., \'My ChatGPT\')"',
  ],
  // Provider dropdown
  [
    '<option value="">Choose your AI provider ↓</option>',
    '<option value="" data-i18n="api_choose_provider">Choose your AI provider ↓</option>',
  ],
  [
    '<option value="minimax">🌟 MiniMax — Fast, affordable, great for coding (RECOMMENDED!)</option>',
    '<option value="minimax" data-i18n="api_provider_minimax">🌟 MiniMax — Fast, affordable, great for coding (RECOMMENDED!)</option>',
  ],
  [
    '<option value="openai">🔵 OpenAI (ChatGPT) — Most popular, versatile</option>',
    '<option value="openai" data-i18n="api_provider_openai">🔵 OpenAI (ChatGPT) — Most popular, versatile</option>',
  ],
  [
    '<option value="anthropic">🟣 Anthropic (Claude) — Excellent at reasoning</option>',
    '<option value="anthropic" data-i18n="api_provider_anthropic">🟣 Anthropic (Claude) — Excellent at reasoning</option>',
  ],
  [
    '<option value="google">🟡 Google Gemini — Good free tier</option>',
    '<option value="google" data-i18n="api_provider_google">🟡 Google Gemini — Good free tier</option>',
  ],
  [
    '<option value="cohere">🟠 Cohere — Fast, good for business</option>',
    '<option value="cohere" data-i18n="api_provider_cohere">🟠 Cohere — Fast, good for business</option>',
  ],
  [
    '<option value="azure">🔷 Azure OpenAI — For business users</option>',
    '<option value="azure" data-i18n="api_provider_azure">🔷 Azure OpenAI — For business users</option>',
  ],
  [
    '<option value="anthropic-claude">🟣 Claude (Direct) — Advanced reasoning</option>',
    '<option value="anthropic-claude" data-i18n="api_provider_claude_direct">🟣 Claude (Direct) — Advanced reasoning</option>',
  ],
  [
    '<option value="ollama">💻 Ollama (Local) — Run AI on YOUR computer (advanced)</option>',
    '<option value="ollama" data-i18n="api_provider_ollama">💻 Ollama (Local) — Run AI on YOUR computer (advanced)</option>',
  ],
  [
    '<option value="lmstudio">🖥️ LM Studio — Run AI locally (advanced)</option>',
    '<option value="lmstudio" data-i18n="api_provider_lmstudio">🖥️ LM Studio — Run AI locally (advanced)</option>',
  ],
  [
    '<option value="custom">🔧 Custom — For developers only</option>',
    '<option value="custom" data-i18n="api_provider_custom">🔧 Custom — For developers only</option>',
  ],
  // Model dropdown default
  [
    '<option value="">Pick a brain (recommended first) →</option>',
    '<option value="" data-i18n="api_pick_model">Pick a brain (recommended first) →</option>',
  ],
  // Custom provider form
  [
    "<strong>⚠️ Developers only!</strong> If you're not sure what this means, just choose a provider above.",
    '<strong data-i18n="api_dev_only_title">⚠️ Developers only!</strong> <span data-i18n="api_dev_only_desc">If you\'re not sure what this means, just choose a provider above.</span>',
  ],
  ["<label>API Endpoint URL:</label>", '<label data-i18n="api_custom_endpoint">API Endpoint URL:</label>'],
  ["<label>API Key Header Name:</label>", '<label data-i18n="api_custom_header">API Key Header Name:</label>'],
  ["<label>API Key Prefix:</label>", '<label data-i18n="api_custom_prefix">API Key Prefix:</label>'],
  ["<label>Model Name:</label>", '<label data-i18n="api_custom_model">Model Name:</label>'],
  // Routing auto options
  [
    '<option value="auto">🤖 Auto — Let YOY decide (Recommended)</option>\n                  <option value="" disabled>Saved API keys will appear here</option>\n                </select>\n              </div>\n              <div class="form-group">\n                <label data-i18n="api_route_analytics">',
    '<option value="auto" data-i18n="api_route_auto">🤖 Auto — Let YOY decide (Recommended)</option>\n                  <option value="" disabled data-i18n="api_route_saved_keys">Saved API keys will appear here</option>\n                </select>\n              </div>\n              <div class="form-group">\n                <label data-i18n="api_route_analytics">',
  ],
  // Get API keys section
  ["🔑 Get API keys:", '<span data-i18n="api_get_keys">🔑 Get API keys:</span>'],
];

let count = 0;
for (const [find, replace] of replacements) {
  if (html.includes(find)) {
    html = html.replace(find, replace);
    count++;
  } else {
    console.log("NOT FOUND:", find.substring(0, 60));
  }
}

fs.writeFileSync(htmlFile, html, "utf8");
console.log(`Done! Applied ${count}/${replacements.length} replacements.`);
