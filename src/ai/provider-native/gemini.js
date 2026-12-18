// provider-native/gemini.js
// Gemini native adapter family — split verbatim out of src/ai/provider-native.js
// by AME Lane 3 (ai+memory), cycle C628. Band = pre-cut lines 97-354
// (sha256 e3a0aa32f9ad4d1d8bc6f834ab08a870e3a63821607a17bf9e8c6de7c851597f).
// Bodies are byte-identical to the pre-cut git blob; the seven module-scope
// values the band referenced are explicit injected dependencies (see __inject
// at the foot) — the family never closes over the host module's locals.
// GOOGLE_BASE deliberately stays in the host so this file carries NO provider
// endpoint hostname (llm-routing-guard allowlist covers ai/provider-native.js
// only, not this directory).

// ── Injected dependencies (bound once by the host facade at load) ────────────
let logger; // ../runtime/logger.js
let resolveProviderTimeout; // ./engine-helpers
let GOOGLE_BASE; // endpoint base (kept in host, injected)
let registryEntry; // registry lookup (ONLY TRUTH)
let registryMaxOutput; // registry maxOutput w/ fallback
let cleanToolSchema; // shared JSON-schema cleaner
let toOpenAIShape; // shared OpenAI choices normaliser

// [W7 2026-11-04] Gemini implicit-cache split helper source. Lives in
// its own pure module (not host-local), so a direct require respects
// the family's no-host-closure rule. Mirrors the OpenAI-compat lane's
// U4/W3 split (provider-adapters.js).
const { computePromptCacheSplit } = require("../prompt-cache-split");

// ════════════════════════════════════════════════════════════════════════════
// GEMINI (google) — native generateContent adapter
// ════════════════════════════════════════════════════════════════════════════

// OpenAI image_url value (http(s) or data: URI) → Gemini inlineData part.
// REST inlineData requires base64 — arbitrary http images are fetched and
// inlined (fileUri is reserved for Files-API/YouTube resources).
async function _geminiImagePart(imageUrl) {
  try {
    const u = String(imageUrl || "");
    if (u.startsWith("data:")) {
      const m = /^data:([^;]+);base64,([\s\S]*)$/.exec(u);
      if (m) return { inlineData: { mimeType: m[1], data: m[2] } };
      return null;
    }
    if (/^https?:\/\//i.test(u)) {
      const res = await fetch(u, { signal: AbortSignal.timeout(10000) });
      if (!res.ok) return null;
      const buf = Buffer.from(await res.arrayBuffer());
      const mime = (res.headers.get("content-type") || "image/png").split(";")[0];
      return { inlineData: { mimeType: mime, data: buf.toString("base64") } };
    }
  } catch (e) {
    // Image unavailable — the text layer already describes the attachment.
    logger.debug("[provider-native] gemini image part skipped: " + e.message);
  }
  return null;
}

function toGeminiToolDeclarations(tools) {
  const decls = (tools || [])
    .filter((t) => t?.function?.name)
    .map((t) => ({
      name: t.function.name,
      description: t.function.description || "",
      parameters: cleanToolSchema(t.function.parameters || { type: "object", properties: {} }),
    }));
  return decls.length > 0 ? [{ functionDeclarations: decls }] : undefined;
}

// Reasoning-capable Gemini models only, tool turns only: cap thinking so the
// agent loop stays decisive (same rationale as OpenAI reasoning_effort medium).
// Registry is the ONLY TRUTH for "reasoning-capable".
function geminiThinkingConfig(model, hasTools) {
  const entry = registryEntry(model);
  const reasoning = entry && entry.capabilities && entry.capabilities.reasoning === true;
  if (!reasoning || !hasTools) return undefined;
  // 2.5-pro rejects budgets < 128 and cannot disable thinking; 1024 is safe
  // on both pro and flash thinking variants.
  return { thinkingConfig: { thinkingBudget: /pro/i.test(String(model)) ? 1024 : 512, includeThoughts: false } };
}

// Single owner: assistant tool_call id→name index, consumed by tool-result
// replies (Gemini functionResponse needs the name; OpenAI shape only carries id).
function _geminiToolCallNameIndex(messages) {
  const idToName = new Map();
  for (const m of messages || []) {
    if (m?.role === "assistant" && Array.isArray(m.tool_calls)) {
      for (const tc of m.tool_calls) {
        if (tc?.id && tc.function?.name) idToName.set(tc.id, tc.function.name);
      }
    }
  }
  return idToName;
}

// Single owner: user content (string | OpenAI parts[]) → Gemini parts.
// NOTE: a string content always yields a text part — even "" — matching the
// historical wire shape; only the array form filters empty text parts.
async function _geminiUserParts(content) {
  const parts = [];
  if (typeof content === "string") {
    parts.push({ text: content });
  } else if (Array.isArray(content)) {
    for (const p of content) {
      if (p?.type === "text" && p.text) parts.push({ text: p.text });
      else if (p?.type === "image_url" && p.image_url?.url) {
        const img = await _geminiImagePart(p.image_url.url);
        if (img) parts.push(img);
      }
    }
  }
  return parts;
}

// Single owner: assistant turn → Gemini model parts (text + functionCall replay).
function _geminiAssistantParts(m) {
  const parts = [];
  if (typeof m.content === "string" && m.content) parts.push({ text: m.content });
  for (const tc of m.tool_calls || []) {
    let args = {};
    try {
      args = JSON.parse(tc.function?.arguments || "{}");
    } catch (e) {
      logger.debug("[provider-native] unparsable tool arguments on replay: " + e.message);
    }
    parts.push({ functionCall: { name: tc.function?.name, args } });
  }
  return parts;
}

// Single owner: role:"tool" result → Gemini functionResponse content entry.
// Documented function-response shape: role "user" + functionResponse part.
function _geminiToolResponsePart(m, idToName) {
  const name = idToName.get(m.tool_call_id) || "unknown_tool";
  let response;
  try {
    response = { result: JSON.parse(m.content) };
  } catch (e) {
    logger.debug("[provider-native] tool result was not JSON, sending raw text: " + e.message);
    response = { result: String(m.content) };
  }
  return { role: "user", parts: [{ functionResponse: { name, response } }] };
}

// OpenAI-shaped msgs → GenerateContentRequest contents[]. Stateless per call:
// function names for tool results are recovered from the stored assistant
// tool_calls (id→name map), so round 2+ — after engine.js pushes role:"tool"
// results in OpenAI shape — converts cleanly with zero hidden state.
async function toGeminiContents(messages) {
  const idToName = _geminiToolCallNameIndex(messages);
  const contents = [];
  for (const m of messages || []) {
    if (!m || m.role === "system") continue; // → systemInstruction, handled separately
    if (m.role === "user") {
      const parts = await _geminiUserParts(m.content);
      if (parts.length > 0) contents.push({ role: "user", parts });
    } else if (m.role === "assistant") {
      const parts = _geminiAssistantParts(m);
      if (parts.length > 0) contents.push({ role: "model", parts });
    } else if (m.role === "tool") {
      contents.push(_geminiToolResponsePart(m, idToName));
    }
  }
  return contents;
}

function _geminiUsage(usageMeta) {
  if (!usageMeta) return null;
  return {
    prompt_tokens: usageMeta.promptTokenCount || 0,
    completion_tokens: (usageMeta.candidatesTokenCount || 0) + (usageMeta.thoughtsTokenCount || 0),
    total_tokens:
      usageMeta.totalTokenCount || (usageMeta.promptTokenCount || 0) + (usageMeta.candidatesTokenCount || 0),
    // Gemini's implicit context cache reports here; promptTokenCount already
    // INCLUDES cached tokens (docs) → inputIncludesCache stays true.
    cached_tokens: usageMeta.cachedContentTokenCount || 0,
    raw: usageMeta,
  };
}

// [W7 2026-11-04] Gemini implicit-cache split — pure, exported for tests.
// Returns { systemInstruction, contents }:
//   - systemInstruction = byte-stable static prefix (Gemini implicit cache
//     keys on the literal top-of-prompt bytes; enabled by default per
//     ai.google.dev/gemini-api/docs/caching).
//   - contents = the per-turn dynamic tail rides INSIDE the last user
//     turn's parts (text part prepended) — same reading order as the
//     OpenAI-compat lane's "static system -> history -> dynamic -> query",
//     with ZERO role-alternation risk (no synthetic extra turns).
//   - No dynamic heading present -> byte-identical wire (u4 guarantee).
function applyGeminiCacheSplit(systemTexts, contents) {
  const joined = (systemTexts || []).join("\n\n");
  if (!joined) return { systemInstruction: undefined, contents };
  const split = computePromptCacheSplit(joined);
  if (split.splitAt <= 0) {
    return { systemInstruction: { parts: [{ text: joined }] }, contents };
  }
  let next = contents;
  if (Array.isArray(contents) && contents.length > 0) {
    const last = contents[contents.length - 1];
    if (last && last.role === "user" && Array.isArray(last.parts)) {
      next = contents.slice(0, -1).concat([{ role: "user", parts: [{ text: split.tail }, ...last.parts] }]);
    } else {
      next = contents.concat([{ role: "user", parts: [{ text: split.tail }] }]);
    }
  } else {
    next = [{ role: "user", parts: [{ text: split.tail }] }];
  }
  return { systemInstruction: { parts: [{ text: split.prefix }] }, contents: next };
}

async function callGemini(apiKey, model, messages, tools, timeout, opts = {}) {
  const mdl = model || "gemini-2.0-flash";
  const effTimeout = resolveProviderTimeout(mdl, timeout, { streaming: !!opts.onStream });

  const systemTexts = (messages || [])
    .filter((m) => m?.role === "system")
    .map((m) => (typeof m.content === "string" ? m.content : ""))
    .filter(Boolean);
  const contents = await toGeminiContents(messages);

  // [W7 2026-11-04] Implicit-cache split (was: full system stacked here —
  // prefix mutated every turn, implicit cache could never hit).
  const { systemInstruction, contents: splitContents } = applyGeminiCacheSplit(systemTexts, contents);
  const body = { contents: splitContents };
  if (systemInstruction) body.systemInstruction = systemInstruction;
  const decls = toGeminiToolDeclarations(tools);
  if (decls) body.tools = decls;
  const maxOut = registryMaxOutput(mdl, 0);
  if (maxOut > 0) body.generationConfig = { maxOutputTokens: maxOut };
  const think = geminiThinkingConfig(mdl, (tools || []).length > 0);
  if (think) Object.assign(body.generationConfig || (body.generationConfig = {}), think);

  const method = opts.onStream ? "streamGenerateContent?alt=sse" : "generateContent";
  const endpoint = `${GOOGLE_BASE}/models/${mdl}:${method}${opts.onStream ? "&" : "?"}key=${encodeURIComponent(apiKey)}`;

  let response;
  try {
    response = await fetch(endpoint, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(effTimeout),
    });
  } catch (e) {
    return { response: { ok: false, status: 0 }, data: { error: { message: e.message } } };
  }

  if (opts.onStream && response.ok && response.body) {
    const r = await streamGemini(response, opts.onStream);
    return {
      response: { ok: true, status: 200 },
      data: toOpenAIShape(r.fullText, r.toolCalls, r.finishReason, _geminiUsage(r.usage), r.streamComplete),
    };
  }

  let data;
  try {
    data = await response.json();
  } catch (e) {
    logger.warn("[provider-native] non-JSON response body: " + e.message);
    data = { error: { message: "non-JSON response: " + e.message } };
  }
  if (!response.ok) {
    return { response, data: data && data.error ? data : { error: { message: `HTTP ${response.status}` } } };
  }

  const cand = data?.candidates?.[0];
  const parts = cand?.content?.parts || [];
  let text = "";
  const toolCalls = [];
  let ti = 0;
  for (const p of parts) {
    if (p?.text) text += p.text;
    if (p?.functionCall?.name) toolCalls.push(_geminiToolCall(++ti, p.functionCall));
  }
  return {
    response,
    data: toOpenAIShape(text, toolCalls, cand?.finishReason || null, _geminiUsage(data?.usageMetadata), true),
  };
}

// SSE: "data: {chunk}" — each chunk is a GenerateContentResponse; usageMetadata
// arrives on the final chunk. streamComplete == false mirrors streamOpenAI's
// transport-cut semantics (no STOP finishReason seen).

// Single owner: Gemini functionCall part → OpenAI tool_call entry (was 2
// hand-copied assemblies: candidate walk in callGemini + SSE chunk walk here).
function _geminiToolCall(seq, fc) {
  return {
    id: `fc_${seq}_${fc.name}`,
    type: "function",
    function: { name: fc.name, arguments: JSON.stringify(fc.args || {}) },
  };
}

// Single owner: one SSE line → parsed payload, null when not a data: line or
// bad JSON (debug-logged, chunk skipped — historical wire behaviour).
function _geminiSseJson(line) {
  const trimmed = line.trim();
  if (!trimmed.startsWith("data:")) return null;
  try {
    return JSON.parse(trimmed.slice(5).trim());
  } catch (e) {
    logger.debug("[provider-native] gemini SSE chunk skipped (bad JSON): " + e.message);
    return null;
  }
}

// Single owner: fold one GenerateContentResponse chunk into the stream state.
function _geminiConsumeSseChunk(json, st, onChunk) {
  if (json?.usageMetadata) st.usage = json.usageMetadata;
  const cand = json?.candidates?.[0];
  if (!cand) return;
  if (cand.finishReason) {
    st.finishReason = cand.finishReason;
    if (cand.finishReason === "STOP") st.sawStop = true;
  }
  for (const p of cand.content?.parts || []) {
    if (p?.text) {
      st.fullText += p.text;
      if (onChunk) onChunk(p.text);
    }
    if (p?.functionCall?.name) st.toolCalls.push(_geminiToolCall(++st.ti, p.functionCall));
  }
}

async function streamGemini(response, onChunk) {
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  const st = { fullText: "", toolCalls: [], usage: null, finishReason: null, sawStop: false, ti: 0 };
  let buffer = "";
  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    const lines = buffer.split("\n");
    buffer = lines.pop();
    for (const line of lines) {
      const json = _geminiSseJson(line);
      if (json) _geminiConsumeSseChunk(json, st, onChunk);
    }
  }
  return { fullText: st.fullText, toolCalls: st.toolCalls, usage: st.usage, finishReason: st.finishReason, streamComplete: st.sawStop };
}

function __inject(deps) {
  logger = deps.logger;
  resolveProviderTimeout = deps.resolveProviderTimeout;
  GOOGLE_BASE = deps.GOOGLE_BASE;
  registryEntry = deps.registryEntry;
  registryMaxOutput = deps.registryMaxOutput;
  cleanToolSchema = deps.cleanToolSchema;
  toOpenAIShape = deps.toOpenAIShape;
}

module.exports = {
  __inject,
  callGemini,
  geminiThinkingConfig,
  applyGeminiCacheSplit,
};
