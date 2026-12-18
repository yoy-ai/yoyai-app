// api-request.js — extracted from main.js by AME C71
// Pure function: zero module-scope deps (census-verified), 1 lazy require (./ai/registry-loader, same-dir resolvable)
// Zone byte-verbatim @ pin 6c5a3c96
// AME v3 (2026-10-28, window-verified port d5462b00): gateway/proxy/Cloudflare errors return HTML
// or an empty body, so res.json() throws and the caller loses the real HTTP status. Read text
// first, parse defensively, and let the existing "HTTP <status>" branch report the truth.
async function readJsonSafe(res) {
  const raw = await res.text();
  if (!raw) return {};
  try {
    return JSON.parse(raw);
  } catch (e) {
    return { _nonJson: true, _status: res.status, _body: raw.slice(0, 200) };
  }
}

// ─────────────────────────────────────────────────────────────────────────────
// [beat 2026-11-19 · CC104 -> router] performAPIRequest was one 340-line body
// holding 5 provider transports + the provider ladder + 2 tool-shape converters +
// 6 mechanisms duplicated between bands. It is now a thin router over one owner
// per band (_requestGoogle/_requestAnthropic/_requestCohere/_requestMinimax/
// _requestOpenAICompatible), with the shared shapes owned once (see below).
// Zone byte-verbatim pin retired -> sha256 pin (same guarantee, no pretence that
// this zone still descends verbatim from main.js: it no longer does, by design).
// ─────────────────────────────────────────────────────────────────────────────
function _detectProvider(model) {
  let provider = null;
  if (model && (model.startsWith("gpt") || model.startsWith("o3") || model.startsWith("o1"))) provider = "openai";
  else if (model?.startsWith("claude")) provider = "anthropic";
  else if (model?.startsWith("gemini")) provider = "google";
  else if (model?.startsWith("grok")) provider = "x-ai";
  else if (model?.startsWith("qwen")) provider = "qwen";
  else if (model?.startsWith("command")) provider = "cohere";
  else if (
    model &&
    (model.startsWith("llama") ||
      model.startsWith("mixtral") ||
      model.startsWith("gemma") ||
      model.startsWith("deepseek-r1-distill") ||
      model.startsWith("qwen-qwq") ||
      model.startsWith("meta-llama"))
  )
    provider = "groq";
  else if (model?.startsWith("deepseek")) provider = "deepseek";
  else provider = "minimax";
  return provider;
}
// Convert tools to Anthropic format (name, description, input_schema)
function _toAnthropicTools(tools) {
  if (!tools || tools.length === 0) return undefined;
  return tools
    .map((t) => ({
      name: t.function?.name || t.name || "",
      description: t.function?.description || t.description || "",
      input_schema: t.function?.parameters || t.input_schema || { type: "object", properties: {} },
    }))
    .filter((t) => t.name);
}

// Convert tools to OpenAI format (type: function, function: {name, description, parameters})
function _toOpenAITools(tools) {
  if (!tools || tools.length === 0) return undefined;
  return tools
    .map((t) => {
      if (t.type === "function" && t.function) return t;
      return {
        type: "function",
        function: {
          name: t.name || "",
          description: t.description || "",
          parameters: t.input_schema || t.parameters || { type: "object", properties: {} },
        },
      };
    })
    .filter((t) => t.function?.name);
}
// ---- Single owners (each was pasted at 2+ sites before this refactor) ----

// Anthropic-shaped reply: {content:[{type:"text"|"tool_use"}]}. Was pasted verbatim in
// the Claude band AND the MiniMax band, so the two could drift apart silently.
function _readAnthropicContent(data) {
  let reply = "";
  const toolCalls = [];
  if (data.content && Array.isArray(data.content)) {
    for (let i = 0; i < data.content.length; i++) {
      if (data.content[i].type === "text") reply = data.content[i].text;
      else if (data.content[i].type === "tool_use")
        toolCalls.push({ name: data.content[i].name, args: data.content[i].input || {} });
    }
  }
  return { reply, toolCalls };
}

// Anthropic-shaped token accounting. Same 2-copy duplication as the reader above.
function _anthropicUsage(usage) {
  return usage
    ? {
        input: usage.input_tokens || 0,
        output: usage.output_tokens || 0,
        total: (usage.input_tokens || 0) + (usage.output_tokens || 0),
        cached: usage.cache_read_input_tokens || 0,
      }
    : null;
}

// The "HTTP <status>" verdict. Was hand-typed at 4 sites (google/anthropic/minimax/openai),
// each free to forget the body fallback and report a bare status.
function _httpError(res, data, extra) {
  return { success: false, error: data.error?.message || extra || "HTTP " + res.status };
}

// Tool-call arguments arrive as a JSON string; a malformed one must not kill the turn.
function _parseArgs(raw) {
  try {
    return JSON.parse(raw || "{}");
  } catch (_) {
    return {};
  }
}

// The transport-failure shape. Was hand-typed in all 5 bands.
function _fail(e) {
  return { success: false, error: e.message };
}

// Default model per OpenAI-compatible provider (was a local inside the monolith).
var defaultModels = {
  openai: "gpt-4.1",
  "x-ai": "grok-3-mini",
  qwen: "qwen-max",
  ollama: "llama3",
  lmstudio: "default",
  groq: "llama-3.3-70b-versatile",
  deepseek: "deepseek-flash",
  "zai-coding": "glm-5.3",
};
async function _requestGoogle(ctx) {
  const { sysMsg, message, model, apiKey } = ctx;

const geminiModel = model || "gemini-2.0-flash";
const geminiEndpoint =
  "https://generativelanguage.googleapis.com/v1beta/models/" + geminiModel + ":generateContent?key=" + apiKey;
try {
  const res = await fetch(geminiEndpoint, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ contents: [{ parts: [{ text: sysMsg + "\n\n" + message }] }] }),
    signal: AbortSignal.timeout(30000),
  });
  const data = await readJsonSafe(res);
  if (!res.ok) return _httpError(res, data);
  const reply = data.candidates?.[0]?.content?.parts?.[0]?.text || "No response";
  // u009: map Gemini usageMetadata into the unified usage shape (input/output/total/cached)
  const geminiUsage = data.usageMetadata
    ? {
        input: data.usageMetadata.promptTokenCount || 0,
        output: data.usageMetadata.candidatesTokenCount || 0,
        total:
          data.usageMetadata.totalTokenCount ||
          (data.usageMetadata.promptTokenCount || 0) + (data.usageMetadata.candidatesTokenCount || 0),
        cached: data.usageMetadata.cachedContentTokenCount || 0,
      }
    : null;
  return { success: true, response: reply, usage: geminiUsage };
} catch (e) {
  return _fail(e);
}
}
async function _requestAnthropic(ctx) {
  const { sysMsg, message, model, apiKey, tools } = ctx;

const claudeModel = model || "claude-sonnet-4-20250514";
const claudeBody = {
  model: claudeModel,
  max_tokens: 4096,
  system: sysMsg,
  messages: [{ role: "user", content: message }],
};
const anthropicTools = _toAnthropicTools(tools);
if (anthropicTools && anthropicTools.length > 0) claudeBody.tools = anthropicTools;
try {
  const res = await fetch("https://api.anthropic.com/v1/messages", {
    method: "POST",
    headers: { "Content-Type": "application/json", "x-api-key": apiKey, "anthropic-version": "2023-06-01" },
    body: JSON.stringify(claudeBody),
    signal: AbortSignal.timeout(30000),
  });
  const data = await readJsonSafe(res);
  if (!res.ok) return _httpError(res, data);
const { reply, toolCalls } = _readAnthropicContent(data);
const claudeUsage = _anthropicUsage(data.usage);
  return {
    success: true,
    response: reply,
    toolCalls: toolCalls.length > 0 ? toolCalls : undefined,
    usage: claudeUsage,
  };
} catch (e) {
  return _fail(e);
}
}
async function _requestCohere(ctx) {
  const { sysMsg, message, model, apiKey } = ctx;

try {
  const res = await fetch("https://api.cohere.ai/v1/chat", {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: "Bearer " + apiKey },
    body: JSON.stringify({ model: model || "command-r-plus", message: message, preamble: sysMsg }),
    signal: AbortSignal.timeout(30000),
  });
  const data = await readJsonSafe(res);
  if (!res.ok) return _httpError(res, data);
  // u009: map Cohere token accounting (meta.tokens, billed_units fallback) into the unified usage shape
  const _ct = data.meta?.tokens || data.meta?.billed_units;
  const cohereUsage = _ct
    ? {
        input: _ct.input_tokens || 0,
        output: _ct.output_tokens || 0,
        total: (_ct.input_tokens || 0) + (_ct.output_tokens || 0),
        cached: 0,
      }
    : null;
  return { success: true, response: data.text || "No response", usage: cohereUsage };
} catch (e) {
  return _fail(e);
}
}
async function _requestMinimax(ctx) {
  const { sysMsg, message, model, apiKey, tools } = ctx;

const mmModel = model || "MiniMax-M2.5";
const mmBody = { model: mmModel, max_tokens: 4096, system: sysMsg, messages: [{ role: "user", content: message }] };
const mmTools = _toAnthropicTools(tools);
if (mmTools && mmTools.length > 0) mmBody.tools = mmTools;
try {
  const res = await fetch("https://api.minimax.io/anthropic/v1/messages", {
    method: "POST",
    headers: { "Content-Type": "application/json", "x-api-key": apiKey, "anthropic-version": "2023-06-01" },
    body: JSON.stringify(mmBody),
    signal: AbortSignal.timeout(30000),
  });
  const data = await readJsonSafe(res);
  if (res.status === 429)
    return {
      success: false,
      error: data.base_resp?.status_msg || "Rate limit exceeded",
      statusCode: 429,
    };
  if (!res.ok)
return _httpError(res, data, data.base_resp?.status_msg);
let { reply, toolCalls } = _readAnthropicContent(data);
  if (!reply && data.reply) reply = data.reply;
const mmUsage = _anthropicUsage(data.usage);
  return {
    success: true,
    response: reply,
    toolCalls: toolCalls.length > 0 ? toolCalls : undefined,
    usage: mmUsage,
  };
} catch (e) {
  return _fail(e);
}
}
async function _requestOpenAICompatible(ctx) {
  const { provider, sysMsg, message, model, apiKey, tools } = ctx;

var defaultModels = {
  openai: "gpt-4.1",
  "x-ai": "grok-3-mini",
  qwen: "qwen-max",
  ollama: "llama3",
  lmstudio: "default",
  groq: "llama-3.3-70b-versatile",
  deepseek: "deepseek-flash",
  "zai-coding": "glm-5.3",
};
// [2026-11-18 Boss] A GLM key was being POSTed to api.openai.com because an unknown provider resolved to the
// OpenAI endpoint, and OpenAI's 401 text was shown to the user as our verdict. Never guess: an unknown
// provider is an error, and the resolver owns the mapping.
var endpoint;
try {
  endpoint = require("./ai/provider-endpoint").resolveChatEndpoint(provider);
} catch (eEnd) {
  return { success: false, error: eEnd.message };
}
var useModel = model || defaultModels[provider] || "gpt-4o";

// the ONLY TRUTH for the exact id each provider API accepts (deepseek,
// stepfun, ...). Do not maintain per-provider hardcoded maps here.
try {
  var _rl = require("./ai/registry-loader");
  var _norm = _rl.getModel && provider ? _rl.getModel(provider, useModel) : null;
  if (!_norm || !_norm.apiName) _norm = _rl.findModel ? _rl.findModel(useModel) : null;
  if (_norm && _norm.apiName) useModel = _norm.apiName;
} catch (_e) {
  // w1110-A92: registry resolve must leave a trail — a broken registry silently sending the
  // raw model id upstream turns into an unexplainable provider 404 "model not found".
  // Fallback semantics preserved: the request still proceeds with useModel as-is.
  console.warn(
    "[api-request] registry resolve failed — sending raw model id:",
    provider + "/" + useModel,
    "| reason:",
    _e && _e.message ? _e.message : String(_e),
  );
}
// Legacy DeepSeek names that predate the registry entries.
if (
  (provider === "deepseek" || provider === "deepseek-cn") &&
  /^deepseek-(chat|reasoner|v4|v4-flash|v4-flash-vision-exp)$/.test(useModel)
) {
  useModel = "deepseek-flash";
}
var messages = [
  { role: "system", content: sysMsg },
  { role: "user", content: message },
];
var body = { model: useModel, messages: messages };
var oaiTools = _toOpenAITools(tools);
if (oaiTools && oaiTools.length > 0) {
  body.tools = oaiTools;
  body.tool_choice = "auto";
  // [U1 m-64380a85 2026-10-23] parallel tool calls for OpenAI models only (see engine.js)
  var _helpers = require("./ai/engine-helpers"); // lazy (same-dir), keeps zero module-scope deps
  if (_helpers.shouldUseParallelToolCalls(provider)) body.parallel_tool_calls = true;
}

console.log("[API] Endpoint:", endpoint, "| Model:", useModel);
try {
  const res = await fetch(endpoint, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: "Bearer " + apiKey },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(30000),
  });
  const data = await readJsonSafe(res);
  if (!res.ok) return _httpError(res, data);
  const choice = data.choices?.[0];
  if (!choice) return { success: false, error: "No response from AI" };
  let toolCalls;
  if (choice.message?.tool_calls && choice.message.tool_calls.length > 0) {
    toolCalls = choice.message.tool_calls.map((tc) => ({
      name: tc.function?.name,
args: _parseArgs(tc.function?.arguments),
    }));
  }
  const oaiUsage = data.usage
    ? {
        input: data.usage.prompt_tokens || 0,
        output: data.usage.completion_tokens || 0,
        total: data.usage.total_tokens || 0,
        cached: data.usage.prompt_tokens_details?.cached_tokens || 0,
      }
    : null;
  return {
    success: true,
    response: choice.message?.content || "",
    toolCalls: toolCalls,
    usage: oaiUsage,
  };
} catch (e) {
  return _fail(e);
}
}
// One dispatch table: adding a provider is a key here plus its band, and no
// other band can be edited by accident. Unknown providers fall through to the
// OpenAI-compatible band (endpoint resolution refuses to guess - see the band).
var BANDS = {
  google: _requestGoogle,
  anthropic: _requestAnthropic,
  "anthropic-claude": _requestAnthropic,
  cohere: _requestCohere,
  minimax: _requestMinimax,
};
async function performAPIRequest(message, apiKey, model, systemMessage, tools = null, provider = null) {
  const sysMsg = systemMessage || "You are YOY. Be friendly and helpful.";

  if (!apiKey || typeof apiKey !== "string") {
    console.log("[API] Key missing or invalid");
    return { success: false, error: "No API key provided" };
  }

  // Auto-detect provider from model name if not explicitly given
  if (!provider) provider = _detectProvider(model);

  console.log("[API] Provider:", provider, "| Model:", model, "| Tools:", tools ? tools.length : 0);

  const band = BANDS[provider] || _requestOpenAICompatible;
  return band({ provider, sysMsg, message, model, apiKey, tools });
}
module.exports = { performAPIRequest };
