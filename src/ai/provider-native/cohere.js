// provider-native/cohere.js
// Cohere v2 chat adapter family — split verbatim out of src/ai/provider-native.js
// by AME Lane 3 (ai+memory), cycle C629. Band = pre-cut lines 114-317
// (sha256 ebc2571b0db444c6deb4c7f24957418cec20ccd966f000957c9614978431f830).
// Bodies are byte-identical to the pre-cut git blob; the five module-scope
// values the band referenced are explicit injected dependencies (see __inject
// at the foot) — the family never closes over the host module's locals.
// COHERE_V2_URL deliberately stays in the host so this file carries NO provider
// endpoint hostname (llm-routing-guard allowlist covers ai/provider-native.js
// only, not this directory).

// ── Injected dependencies (bound once by the host facade at load) ────────────
let logger; // ../runtime/logger.js
let resolveProviderTimeout; // ./engine-helpers
let COHERE_V2_URL; // endpoint URL (kept in host, injected)
let cleanToolSchema; // shared JSON-schema cleaner
let toOpenAIShape; // shared OpenAI choices normaliser

// ════════════════════════════════════════════════════════════════════════════
// COHERE — v2 chat adapter (messages protocol)
// ════════════════════════════════════════════════════════════════════════════

// ── debt row 4.0 src/ai/provider-native/cohere.js:23 ─ callCohere CC41 ->
// CC<30 via single-owner normalisers: one owner per wire shape, bodies
// verbatim from the inline branches (system/tool share _normFlat).
function _normFlat(m) {
  return m.role === "system"
    ? { role: "system", content: String(m.content || "") }
    : { role: "tool", tool_call_id: m.tool_call_id, content: String(m.content || "") };
}

// user array content -> text layer (v2 /chat has no inline image parts — the
// YOY vision router already gates vision-capable models; Cohere turns are
// text). Empty join -> null so the caller keeps its truthy-text guard.
function _normUserArrayText(content) {
  if (!Array.isArray(content)) return null;
  return (
    content
      .filter((p) => p?.type === "text")
      .map((p) => p.text)
      .join("\n") || null
  );
}

// assistant turns: tool_calls take precedence; a plain text string becomes a
// single text part (v2 assistant content is a content-part array).
function _normAssistant(m) {
  if (Array.isArray(m.tool_calls) && m.tool_calls.length > 0) {
    return {
      role: "assistant",
      content: typeof m.content === "string" && m.content ? [{ type: "text", text: m.content }] : [],
      tool_calls: m.tool_calls.map((tc) => ({
        id: tc.id,
        type: "function",
        function: { name: tc.function?.name, arguments: tc.function?.arguments || "{}" },
      })),
    };
  }
  return { role: "assistant", content: typeof m.content === "string" ? m.content : "" };
}

// error-text owner: Cohere v2 reports errors as {message: "..."} (no `error`
// key) — keep the provider's real text so the engine can classify it instead
// of "HTTP 401".
function _providerErrorMessage(data, status) {
  const real =
    (data && data.error && data.error.message) || (data && typeof data.message === "string" && data.message) || null;
  return real ? { error: { message: real } } : { error: { message: `HTTP ${status}` } };
}

// usage owner: v2 tokens {input,output} -> OpenAI-ish usage triple.
function _normUsage(usage) {
  const tokens = usage?.tokens || null;
  if (!tokens) return null;
  return {
    prompt_tokens: tokens.input_tokens || 0,
    completion_tokens: tokens.output_tokens || 0,
    total_tokens: (tokens.input_tokens || 0) + (tokens.output_tokens || 0),
    cached_tokens: 0,
    raw: usage,
  };
}

// response tool_calls -> OpenAI-ish tool-call entries.
function _normToolCalls(msg) {
  return (msg?.tool_calls || []).map((tc, i) => ({
    id: tc.id || `co_${i + 1}_${tc.function?.name}`,
    type: "function",
    function: {
      name: tc.function?.name,
      arguments:
        typeof tc.function?.arguments === "string"
          ? tc.function.arguments
          : JSON.stringify(tc.function?.arguments || {}),
    },
  }));
}

async function callCohere(apiKey, model, messages, tools, timeout, opts = {}) {
  const mdl = model || "command-r-plus";
  const effTimeout = resolveProviderTimeout(mdl, timeout, { streaming: !!opts.onStream });

  const msgs = [];
  for (const m of messages || []) {
    if (!m) continue;
    if (m.role === "user") {
      if (typeof m.content === "string") {
        msgs.push({ role: "user", content: m.content });
      } else {
        const text = _normUserArrayText(m.content);
        if (text) msgs.push({ role: "user", content: text });
      }
    } else if (m.role === "assistant") {
      msgs.push(_normAssistant(m));
    } else if (m.role === "system" || m.role === "tool") {
      msgs.push(_normFlat(m));
    }
  }

  const body = { model: mdl, messages: msgs, stream: !!opts.onStream };
  // v2 max_tokens defaults to the model maximum when unset — omit (docs).
  const decls = (tools || [])
    .filter((t) => t?.function?.name)
    .map((t) => ({
      name: t.function.name,
      description: t.function.description || "",
      parameters: cleanToolSchema(t.function.parameters || { type: "object", properties: {} }),
    }));
  if (decls.length > 0) body.tools = decls;

  let response;
  try {
    response = await fetch(COHERE_V2_URL, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${apiKey}`,
      },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(effTimeout),
    });
  } catch (e) {
    return { response: { ok: false, status: 0 }, data: { error: { message: e.message } } };
  }

  if (opts.onStream && response.ok && response.body) {
    const r = await streamCohere(response, opts.onStream);
    return {
      response: { ok: true, status: 200 },
      data: toOpenAIShape(r.fullText, r.toolCalls, r.finishReason, r.usage, r.streamComplete),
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
    return { response, data: _providerErrorMessage(data, response.status) };
  }

  const msg = data?.message || null;
  const text = (msg?.content || [])
    .filter((b) => b?.type === "text")
    .map((b) => b.text)
    .join("");
  return {
    response,
    data: toOpenAIShape(text, _normToolCalls(msg), data?.finish_reason || null, _normUsage(data?.usage), true),
  };
}

// v2 SSE chunks carry a `type`: content-delta / tool-call-start / tool-call-delta
// / tool-call-end / message-end. streamComplete == saw message-end.
// CC53 -> single-owner helpers (debt row 5.0 src/ai/provider-native/cohere.js:143):
// each SSE event type owns exactly one _apply* writer over the shared stream state.

// One owner for line filtering + JSON parsing: skip non-data lines; bad JSON is
// bounded-logged at debug and skipped — never aborts the stream.
function _parseSseLine(line) {
  const trimmed = line.trim();
  if (!trimmed.startsWith("data:")) return null;
  try {
    return JSON.parse(trimmed.slice(5).trim());
  } catch (e) {
    logger.debug("[provider-native] cohere SSE chunk skipped (bad JSON): " + e.message);
    return null;
  }
}

// content-delta owns text accumulation.
function _applyContentDelta(json, st) {
  const t = json?.delta?.message?.content?.text;
  if (t) st.push(t);
}

// tool-call-start owns opening a streamed tool call.
function _applyToolCallStart(json, st) {
  // [w2 wire fix 2026-10-23] v2 SSE carries delta.message.tool_calls as
  // a SINGLE object (official docs sample + AsyncAPI V2ChatToolCallStart
  // Event schema) — the old `?.[0]` array read silently dropped every
  // streamed tool call. Wrap single objects; keep array shape defensive.
  const rawTc = json?.delta?.message?.tool_calls;
  const tc = Array.isArray(rawTc) ? rawTc[0] : rawTc || null;
  if (tc?.function?.name) {
    st.toolCalls.push({
      id: tc.id || `co_${st.toolCalls.length + 1}_${tc.function.name}`,
      type: "function",
      function: { name: tc.function.name, arguments: tc.function.arguments || "" },
    });
  }
}

// tool-call-delta owns appending argument fragments to the last open call.
function _applyToolCallDelta(json, st) {
  const rawTc = json?.delta?.message?.tool_calls;
  const tc = Array.isArray(rawTc) ? rawTc[0] : rawTc || null;
  if (tc?.function?.arguments && st.toolCalls.length > 0) {
    st.toolCalls[st.toolCalls.length - 1].function.arguments += tc.function.arguments;
  }
}

// message-end owns finish_reason + usage (sole writer of st.usage /
// st.finishReason / st.sawEnd).
function _applyMessageEnd(json, st) {
  st.sawEnd = true;
  // [w2 wire fix 2026-10-23] message-end carries finish_reason + usage
  // INSIDE delta (ChatMessageEndEventDelta schema) — snake_case key, and
  // usage tokens under delta.usage.tokens (billing: billed_units).
  const d = json?.delta || {};
  const fr = d.finish_reason !== undefined ? d.finish_reason : d.finishReason;
  if (fr) st.finishReason = fr;
  const tok = d.usage?.tokens || d.usage?.billed_units || null;
  if (tok) {
    st.usage = {
      prompt_tokens: tok.input_tokens || 0,
      completion_tokens: tok.output_tokens || 0,
      total_tokens: (tok.input_tokens || 0) + (tok.output_tokens || 0),
      cached_tokens: 0,
      raw: d.usage,
    };
  }
}

const _SSE_APPLY = {
  "content-delta": _applyContentDelta,
  "tool-call-start": _applyToolCallStart,
  "tool-call-delta": _applyToolCallDelta,
  "message-end": _applyMessageEnd,
};

// Map v2 finish enums onto the OpenAI-ish ones toOpenAIShape understands.
function _mapFinishReason(finishReason) {
  return finishReason === "TOOL_CALL" ? "tool_calls" : finishReason === "MAX_TOKENS" ? "MAX_TOKENS" : finishReason;
}

async function streamCohere(response, onChunk) {
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buffer = "";
  let fullText = "";
  const st = {
    toolCalls: [],
    usage: null,
    finishReason: null,
    sawEnd: false,
    push: (text) => {
      fullText += text;
      if (onChunk) onChunk(text);
    },
  };

  while (true) {
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    const lines = buffer.split("\n");
    buffer = lines.pop();
    for (const line of lines) {
      const json = _parseSseLine(line);
      if (!json) continue;
      const apply = _SSE_APPLY[json?.type];
      if (apply) apply(json, st);
    }
  }
  return {
    fullText,
    toolCalls: st.toolCalls,
    usage: st.usage,
    finishReason: _mapFinishReason(st.finishReason),
    streamComplete: st.sawEnd,
  };
}

function __inject(deps) {
  logger = deps.logger;
  resolveProviderTimeout = deps.resolveProviderTimeout;
  COHERE_V2_URL = deps.COHERE_V2_URL;
  cleanToolSchema = deps.cleanToolSchema;
  toOpenAIShape = deps.toOpenAIShape;
}

module.exports = {
  __inject,
  callCohere,
};
