/**
 * engine-helpers.js - module-scope helper family + deep-reasoning timeout
 * params, extracted from engine.js (AME Cycle 37, 2026-10-18).
 * Zones byte-verbatim from engine.js @ git 6ddfa98a (L31-502 + L1452-1497);
 * lineage + facade contract locked by r43-engine-helpers-split.test.js.
 * All pre-existing catch blocks migrated verbatim (silent-catch ratchet neutral).
 */
const fs = require("fs");
const path = require("path");
const logger = require("../runtime/logger.js");
const {
  _registryCapability,
  _registryApiName,
  modelSupportsTools,
  modelSupportsNativePdf,
  TOOL_PROVIDERS_OPENAI,
  TOOL_PROVIDERS_ANTHROPIC,
  TOOL_PROVIDERS_NATIVE,
} = require("./engine-helpers-capabilities.js");
const { _documentLineBudget, _hasReadyVisionPdf } = require("./engine-helpers-document-lines.js");

function buildEngineUserMessageParts({
  userText,
  attachments,
  routePlan,
  preflight,
  recentAssetHandles = [],
  attachmentManifest = null,
}) {
  const attachmentList = Array.isArray(attachments) ? attachments : [];
  const attachmentManifestText = typeof attachmentManifest === "string" ? attachmentManifest : null;
  // [#327 P0 root cause] routePlan absent (Z2 fallback, direct engine calls):
  // attachments ALREADY carry the normalizer's extraction payload verbatim.
  // Previously this path read only routePlan.normalizedAssets (empty), so the
  // model got a filename placeholder and ZERO file bytes — the "user attaches
  // a file, model answers as if no file exists" family (#53/#327). Healthy
  // path unchanged: non-empty routePlan.normalizedAssets always wins, and the
  // id-dedupe below prevents double-inlining when both lists carry the asset.
  const _planAssets = Array.isArray(routePlan?.normalizedAssets) ? routePlan.normalizedAssets : [];
  const _seenAssetIds = new Set(_planAssets.map((a) => a?.id).filter(Boolean));
  const _fallbackAssets = attachmentList.filter(
    (a) =>
      a && (a.extraction?.text || a.extraction?.transcript || a.assetType) && !(a.id && _seenAssetIds.has(a.id)),
  );
  const normalizedAssets = [..._planAssets, ..._fallbackAssets];
  const assetRoutes = Array.isArray(routePlan?.assetRoutes) ? routePlan.assetRoutes : [];
  const routeByAssetId = new Map();
  for (const route of assetRoutes) {
    if (route?.assetId) routeByAssetId.set(route.assetId, route);
  }

  // Support both raw attachments (type/url) and normalized assets (assetType/transport.url)
  const isImage = (a) => (a.type === "image" || a.assetType === "image") && (a.url || a.transport?.url);
  const imageAttachments = attachmentList.filter(isImage);
  const pdfVisionAttachments = normalizedAssets
    .filter(
      (asset) =>
        asset?.assetType === "pdf" &&
        asset?.extraction?.visionCandidate?.status === "ready" &&
        asset?.extraction?.visionCandidate?.image,
    )
    .map((asset) => {
      const img = asset.extraction.visionCandidate.image;
      return {
        type: "image",
        name: img.name || `${asset.name || "pdf"}-page1.png`,
        filename: img.name || `${asset.name || "pdf"}-page1.png`,
        mimeType: img.mimeType || "image/png",
        url: img.url || img.fileUrl,
        localPath: img.localPath || null,
        fileUrl: img.fileUrl || null,
        sourcePdf: asset.name || asset.id,
      };
    });
  const effectiveImageAttachments = [...imageAttachments, ...pdfVisionAttachments];
  const nonImageAttachments = attachmentList.filter((a) => !isImage(a));
  const imageMode =
    assetRoutes.find((r) => r.assetType === "image")?.mode ||
    (effectiveImageAttachments.length > 0 ? "raw" : "text-only");
  const hasPdfVisionFallback = pdfVisionAttachments.length > 0;
  const forceExtractImages = imageMode === "extract" && !hasPdfVisionFallback;
  const forceHybridImages = imageMode === "hybrid";
  const preflightWantsCompression =
    Array.isArray(preflight?.actions) && preflight.actions.includes("compress-or-extract-images");

  const placeholderLines = [];
  for (const att of nonImageAttachments) {
    placeholderLines.push(
      `[Attached ${att.type || "file"}: ${att.name || att.filename || "file"}${att.mimeType ? ` (${att.mimeType})` : ""}]`,
    );
  }

  const { extractedDocumentLines } = _documentLineBudget({
    normalizedAssets,
    routeByAssetId,
  });
  const hasVisionOnlyPdf = _hasReadyVisionPdf(normalizedAssets);

  // Collect raw-bytes PDFs for native API injection (Claude document type / OpenAI file type)
  const rawPdfDocuments = normalizedAssets
    .filter(
      (asset) =>
        asset?.assetType === "pdf" &&
        asset?.extraction?.visionCandidate?.status === "raw-bytes-only" &&
        asset?.extraction?.visionCandidate?.rawBase64,
    )
    .map((asset) => ({
      name: asset.name || "document.pdf",
      mimeType: "application/pdf",
      rawBase64: asset.extraction.visionCandidate.rawBase64,
    }));

  const visionContent =
    effectiveImageAttachments.length > 0 && !forceExtractImages ? _buildVisionContent({
    userText,
    effectiveImageAttachments,
    forceExtractImages,
    forceHybridImages,
    preflightWantsCompression,
    attachmentManifestText,
    placeholderLines,
    extractedDocumentLines,
    imageMode,
    routePlan,
    preflight,
    hasVisionOnlyPdf,
      rawPdfDocuments,
    })
    : null;
  if (visionContent) return visionContent;

  const textParts = [];
  const recentAssets = Array.isArray(recentAssetHandles) ? recentAssetHandles : [];
  if (attachmentManifestText) textParts.push(attachmentManifestText);
  if (userText) textParts.push(userText);
  if (effectiveImageAttachments.length > 0) {
    textParts.push(
      ...effectiveImageAttachments.map((img) => {
        const imgPath = img.transport?.localPath || img.localPath || null;
        const pathNote = imgPath
          ? ` — LOCAL FILE PATH: ${imgPath} (use this exact path with edit_image / generate_video imageUrl)`
          : "";
        return `[Attached image: ${img.name || img.filename || "image"}${img.sourcePdf ? ` from PDF ${img.sourcePdf}` : ""}${img.mimeType ? ` (${img.mimeType})` : ""}${pathNote} - YOY routed this as extract-only for provider safety.]`;
      }),
    );
  }
  if (placeholderLines.length > 0) {
    textParts.push(placeholderLines.join("\n"));
  }
  const recentDocumentAssets = recentAssets.filter(
    (asset) => asset && (asset.assetType === "pdf" || asset.assetType === "document"),
  );
  if (recentDocumentAssets.length > 0) {
    const groundedLines = recentDocumentAssets.slice(0, 2).map((asset) => {
      const actualPath = asset.transport?.localPath || asset.transport?.fileUrl || asset.transport?.url || null;
      return `- ${asset.name || asset.assetId}: use attached YOY-managed reference ${actualPath || "[missing-path]"}`;
    });
    textParts.push(
      "[YOY ATTACHMENT GROUNDING RULE: If the user refers to a recently attached document/PDF, do NOT invent filenames or Downloads paths. Use the exact YOY-managed attachment reference below first before any read_file call.\n" +
        groundedLines.join("\n") +
        "\n]",
    );
  }
  if (extractedDocumentLines.length > 0) {
    textParts.push(extractedDocumentLines.join("\n\n"));
  }

  return {
    content: textParts.join("\n\n"),
    hasImages: false,
    imageAttachments: [],
    imageMode,
    routePlan,
    preflight,
    visionOnlyPdf: hasVisionOnlyPdf,
    rawPdfDocuments,
    providerFallbackText:
      "[Attached image - this provider cannot view images. YOY routed this away from raw vision for provider safety.]",
  };
}

/**
 * Vision-branch content assembly, single-owner split from
 * buildEngineUserMessageParts (2026-11-16 debt beat). Body byte-verbatim;
 * returns the multimodal result object, or null when no inline images apply.
 */
function _buildVisionContent({
  userText,
  effectiveImageAttachments,
  forceExtractImages,
  forceHybridImages,
  preflightWantsCompression,
  attachmentManifestText,
  placeholderLines,
  extractedDocumentLines,
  imageMode,
  routePlan,
  preflight,
  hasVisionOnlyPdf,
  rawPdfDocuments,
}) {
  const content = [];
  if (userText) content.push({ type: "text", text: userText });
  for (const img of effectiveImageAttachments) {
    const imageLabel = img.name || img.filename || "image";
    const imgUrl = img.transport?.url || img.url || "";
    const imageBytes =
      Number(img.sizeBytes || 0) ||
      (String(imgUrl).startsWith("data:") ? Math.ceil(String(imgUrl).length * 0.75) : 0);
    const imageIsLarge = imageBytes > 50000;

    // BUGFIX: ALWAYS tell the LLM the LOCAL FILE PATH — even in the vision branch.
    // Seeing the image is not enough: the user may ask to EDIT it, which needs the exact path
    // (edit_image / generate_video imageUrl / read_file). Old code never injected the path.
    const imgPath = img.transport?.localPath || img.localPath || null;
    const pathNote = imgPath
      ? ` — LOCAL FILE PATH: ${imgPath} (use this exact path with edit_image / generate_video imageUrl / read_file)`
      : "";

    if (forceHybridImages || preflightWantsCompression || imageIsLarge) {
      content.push({
        type: "text",
        text: `[Attached image: ${imageLabel}${img.sourcePdf ? ` (rendered from PDF ${img.sourcePdf})` : ""}${img.mimeType ? ` (${img.mimeType})` : ""}${pathNote} - YOY routed this as reduced/placeholder vision input due to payload safety.]`,
      });
    } else if (imgPath) {
      // Vision path: keep the image_url payload but ALSO give the LLM the file path as text
      content.push({ type: "text", text: `[Attached image: ${imageLabel}${pathNote}]` });
    }

    // Support both raw attachments (img.url) and normalized assets (img.transport.url)
    let imageUrl = img.transport?.url || img.url;
    // BUGFIX: file:// URLs are NOT fetchable by vision APIs — convert to base64 data URI.
    // Prefer inline data (dataUri), else read the localPath from disk (mirrors relay-helpers pattern).
    if (imageUrl && String(imageUrl).startsWith("file://")) {
      try {
        const fPath = img.transport?.localPath || img.localPath || String(imageUrl).replace(/^file:\/\/+/, "");
        const _buf = require("fs").readFileSync(fPath);
        imageUrl = "data:" + (img.mimeType || "image/jpeg") + ";base64," + _buf.toString("base64");
      } catch (_e) {
        logger?.debug?.("[Engine] Could not read image from disk for vision:", _e.message);
      }
    }
    if (imageUrl) {
      content.push({ type: "image_url", image_url: { url: imageUrl, detail: "low" } });
    }
  }
  if (attachmentManifestText) {
    content.push({ type: "text", text: attachmentManifestText });
  }
  if (placeholderLines.length > 0) {
    content.push({ type: "text", text: placeholderLines.join("\n") });
  }
  if (extractedDocumentLines.length > 0) {
    content.push({ type: "text", text: extractedDocumentLines.join("\n\n") });
  }
  return {
    content,
    hasImages: true,
    imageAttachments: effectiveImageAttachments,
    imageMode,
    routePlan,
    preflight,
    visionOnlyPdf: hasVisionOnlyPdf,
    rawPdfDocuments,
    providerFallbackText:
      "[Attached image - this provider cannot view images. YOY routed this away from raw vision for provider safety.]",
  };
}

// ─── Token stats file logger ───────────────────────────────────────────────
// Writes one JSONL line per AI call to %APPDATA%\yoyai\qa\token-stats\YYYY-MM-DD.jsonl
// Zero impact on response quality — fire-and-forget, errors are swallowed.
const _tokenStatsDir = (() => {
  try {
    const appData = process.env.APPDATA || require("os").homedir();
    const dir = require("path").join(appData, "yoyai", "qa", "token-stats");
    require("fs").mkdirSync(dir, { recursive: true });
    return dir;
  } catch (e) {
    return null;
  }
})();

// [LaneB 2026-11-09] §5: module-level counter — warn-once for the hot write path.
let tokenStatsWriteFailures = 0;

function _logTokenStats(stats) {
  if (!_tokenStatsDir) return;
  try {
    const today = new Date().toISOString().slice(0, 10);
    const file = require("path").join(_tokenStatsDir, today + ".jsonl");
    const line = JSON.stringify({ ts: Date.now(), ...stats }) + "\n";
    require("fs").appendFileSync(file, line, "utf8");
  } catch (e) {
    /* fail-open — never break AI call for logging. [LaneB 2026-11-09] §5:
       warn ONCE per process (hot path, fires on every AI response); repeated
       silent write failures would silently under-count quota attribution. */
    tokenStatsWriteFailures += 1;
    if (tokenStatsWriteFailures === 1) {
      console.warn(
        `[token-stats] write failed (${e && e.message}) — quota attribution may be under-counted until fixed; further failures stay silent.`,
      );
    }
  }
}
// ─────────────────────────────────────────────────────────────────────────────
// TOKEN-OPT (2026-10-17): per-provider cache-hit aggregation — reads today's
// (or given day's) JSONL and returns cache efficiency per provider+model so we
// can see WHO is leaking cache, not just a global number.
// A provider call averaging fewer than this many prompt tokens cannot cache
// at all (every vendor's minimum cacheable block is 1k-4k tokens), so those
// turns must not be counted as "below 80% hit rate" — they are simply too
// small to have a cache in the first place.
const CACHE_MIN_MEASURABLE_TOKENS = 20000;

function getTokenStatsSummary(dayISO = null) {
  try {
    if (!_tokenStatsDir) return null;
    const fs = require("fs");
    const path = require("path");
    const day = dayISO || new Date().toISOString().slice(0, 10);
    const file = path.join(_tokenStatsDir, day + ".jsonl");
    if (!fs.existsSync(file)) return { day, entries: 0, providers: {} };
    const lines = fs.readFileSync(file, "utf8").split("\n").filter(Boolean);
    // [LaneB 2026-11-09] §5: corrupt JSONL lines were silently skipped —
    // token stats feed quota accounting; under-counting must be visible.
    let corruptLineErrors = 0;
    const byProv = {};
    for (const ln of lines) {
      let e;
      try {
        e = JSON.parse(ln);
      } catch (_) {
        // [LaneB 2026-11-09] §5: counted, warn-once after loop (was bare continue).
        corruptLineErrors += 1;
        continue;
      }
      const p = e.provider || "unknown";
      const m = e.model || "unknown";
      const key = p + "/" + m;
      if (!byProv[key])
        byProv[key] = { provider: p, model: m, calls: 0, prompt: 0, cached: 0, cacheWrite: 0, output: 0 };
      const b = byProv[key];
      b.calls += 1;
      b.prompt += e.prompt_tokens || 0;
      // [W6 m-579173a6 2026-10-23] cached > prompt is physically impossible
      // (a hit is a SUBSET of the input) yet MiniMax telemetry produced
      // prompt_tokens:10 / cached_tokens:157 -> the old raw division reported
      // a 523% "hit rate". Count the line as an ANOMALY so the bad upstream
      // number is visible instead of silently inflating the provider's
      // efficiency, and let the clamp below keep the percentage sane.
      const _cachedLine = e.cached_tokens || 0;
      if (_cachedLine > (e.prompt_tokens || 0)) b.anomalies = (b.anomalies || 0) + 1;
      b.cached += _cachedLine;
      b.cacheWrite += e.cache_write_tokens || 0;
      b.output += e.completion_tokens || 0;
    }
    const providers = {};
    for (const [k, v] of Object.entries(byProv)) {
      // Clamp to 0..100 — a hit can never exceed the input it is a subset of.
      const raw = v.prompt > 0 ? Math.round((v.cached / v.prompt) * 100) : 0;
      v.cacheHitPct = Math.max(0, Math.min(100, raw));
      v.cacheHitPctRaw = raw; // pre-clamp value; >100 signals upstream bad data
      v.below80 = v.prompt >= CACHE_MIN_MEASURABLE_TOKENS && v.cacheHitPct < 80;
      providers[k] = v;
    }
    // [LaneB 2026-11-09] §5: warn-once — corrupt lines under-count tokens.
    if (corruptLineErrors > 0) {
      console.warn(
        `[getTokenStatsSummary] ${corruptLineErrors} corrupt line(s) skipped in ${file} — token totals may be under-counted`,
      );
    }
    return { day, entries: lines.length, providers };
  } catch (_) {
    return null;
  }
}

// Provider endpoint map
const ENDPOINTS = {
  minimax: "https://api.minimax.io/v1/chat/completions",
  openai: "https://api.openai.com/v1/chat/completions",
  anthropic: "https://api.anthropic.com/v1/messages",
  google: null,
  "x-ai": "https://api.x.ai/v1/chat/completions",
  qwen: "https://dashscope.aliyuncs.com/compatible-mode/v1/chat/completions",
  cohere: "https://api.cohere.ai/v1/chat",
  ollama: "http://localhost:11434/v1/chat/completions",
  lmstudio: "http://localhost:1234/v1/chat/completions",
  deepseek: "https://api.deepseek.com/v1/chat/completions",
  groq: "https://api.groq.com/openai/v1/chat/completions",
  // [W5h m-579173a6] cerebras/together were MISSING from the endpoint map —
  // every request fell back to api.openai.com (a dead wire: the user's
  // cerebras/together key can never authenticate there). Official URLs:
  // inference-docs.cerebras.ai API reference curl examples +
  // docs.together.ai prompt-caching/reasoning pages (read 2026-10-23).
  cerebras: "https://api.cerebras.ai/v1/chat/completions",
  together: "https://api.together.ai/v1/chat/completions",
  mistral: "https://api.mistral.ai/v1/chat/completions",
  perplexity: "https://api.perplexity.ai/chat/completions",
  // Coding plan providers — subscription quota endpoints
  "zai-coding": "https://api.z.ai/api/coding/paas/v4/chat/completions",
  zai: "https://api.z.ai/api/paas/v4/chat/completions",
  zhipu: "https://api.z.ai/api/paas/v4/chat/completions",
  "qwen-coding": "https://coding-intl.dashscope.aliyuncs.com/v1/chat/completions",
  moonshot: "https://api.moonshot.ai/v1/chat/completions",
  // China-specific providers (separate dropdown entries)
  "zai-cn": "https://open.bigmodel.cn/api/paas/v4/chat/completions",
  "qwen-cn": "https://dashscope.aliyuncs.com/compatible-mode/v1/chat/completions",
  "minimax-cn": "https://api.minimaxi.com/v1/chat/completions",
  "moonshot-cn": "https://api.moonshot.cn/v1/chat/completions",
  "deepseek-cn": "https://api.deepseek.com/v1/chat/completions",
  doubao: "https://ark.cn-beijing.volces.com/api/v3/chat/completions",
  ernie: "https://qianfan.baidubce.com/v2/chat/completions",
  hunyuan: "https://api.hunyuan.cloud.tencent.com/v1/chat/completions",
  // [W5i m-579173a6] stepfun-plan was MISSING from ENDPOINTS — every request
  // silently fell back to api.openai.com = dead wire (same class as the W5h
  // cerebras/together bug). Official Step Plan base URL (providers-data L127):
  "stepfun-plan": "https://api.stepfun.ai/step_plan/v1/chat/completions",
  // [W5l m-579173a6, restored W6 2026-10-23] amazon (Bedrock) — official
  // OpenAI-compatible endpoint. Wire probe 2026-10-23: POST
  // bedrock-runtime.us-east-1.amazonaws.com/openai/v1/chat/completions speaks
  // OpenAI error shapes (401 permission_denied_error) => bearer Bedrock API key,
  // SigV4/native /invoke NOT needed on this layer.
  amazon: "https://bedrock-runtime.us-east-1.amazonaws.com/openai/v1/chat/completions",
  // [W6 m-579173a6] openrouter was MISSING from ENDPOINTS — dead wire #5.
  // w6-cache-gate had already flipped it to auto cache mode (expecting chat
  // traffic), but every request silently fell back to api.openai.com.
  // Official base: openrouter.ai/docs (OpenAI-compatible /api/v1).
  openrouter: "https://openrouter.ai/api/v1/chat/completions",
};

// China domestic endpoints — used when user selects "China" region
const CHINA_ENDPOINTS = {
  minimax: "https://api.minimaxi.com/v1/chat/completions",
  qwen: "https://dashscope.aliyuncs.com/compatible-mode/v1/chat/completions",
  "zai-coding": "https://open.bigmodel.cn/api/coding/paas/v4/chat/completions",
  zai: "https://open.bigmodel.cn/api/paas/v4/chat/completions",
  zhipu: "https://open.bigmodel.cn/api/paas/v4/chat/completions",
  "qwen-coding": "https://coding.dashscope.aliyuncs.com/v1/chat/completions",
  moonshot: "https://api.moonshot.cn/v1/chat/completions",
};

// Get endpoint with region awareness
function getEndpointForProvider(provider, region) {
  if (region === "china" && CHINA_ENDPOINTS[provider]) {
    return CHINA_ENDPOINTS[provider];
  }
  return ENDPOINTS[provider] || ENDPOINTS.openai;
}

const MAX_TOOL_ROUNDS = 50; // Bumped from 15 — fallback path only (SDK agent uses Infinity)

// ── Deep-reasoning model helpers (2026-10-09 GPT-6 tool-call stall fix) ────
// Evidence chain: processMessage default timeout=60s + AbortSignal.timeout at
// the fetch (line ~960) -> GPT-6 silent thinking phase exceeded 60s on
// tool-call turns -> abort -> agent.js classified it as an environmental
// failure (infinite retry) -> every retry restarted reasoning from zero ->
// user saw "talks about the fix but never edits code". GLM/DeepSeek emit
// first tokens in seconds, so they never hit the cap.
const DEEP_REASONING_TIMEOUT_MS = 300000;

function isDeepReasoningModel(model) {
  return /^(gpt-[5-9]|o[1-9](-mini|-pro)?|deepseek-r(easoner|[0-9])|glm-[a-z0-9.]*-thinking)/i.test(
    String(model || "").trim(),
  );
}

const STREAMING_TURN_TIMEOUT_MS = 300000;

// ── ABORT CAP vs STREAM CAP (2026-10-11 DeepSeek mid-task stall fix) ───────
// AbortSignal.timeout() caps the WHOLE request, not just time-to-first-token.
// DeepSeek/GLM stream their first token in seconds (which is why the comment
// above assumed they "never hit the cap"), but a full agentic turn — multiple
// tool calls, file writes, verification — routinely runs past 60s. The 60s
// ceiling therefore cut long streamed turns mid-sentence, and because >50 chars
// had already reached the user, relay.js suppressed the interruption notice:
// the user saw 6-7 lines then silence and had to type "please continue".
// OpenAI models were immune because gpt-[5-9] matched isDeepReasoningModel()
// and got 300s. Any model that is streaming an interactive turn now gets the
// same ceiling; non-streaming single-shot calls keep the tight 60s cap.
function resolveProviderTimeout(model, timeout, options) {
  const current = timeout ?? 0;
  const opts = options || {};
  if (isDeepReasoningModel(model) && current < DEEP_REASONING_TIMEOUT_MS) {
    return DEEP_REASONING_TIMEOUT_MS;
  }
  if (opts.streaming && current < STREAMING_TURN_TIMEOUT_MS) {
    return STREAMING_TURN_TIMEOUT_MS;
  }
  // [p26-u002] A tool-carrying turn is an agentic turn regardless of whether it
  // streams. Giving it the 60s single-shot cap is what cut non-streaming turns
  // (autoloop / refine-loop / onStream:null callers) mid-sentence.
  if ((opts.toolCount || 0) > 0 && current < STREAMING_TURN_TIMEOUT_MS) {
    return STREAMING_TURN_TIMEOUT_MS;
  }
  return timeout;
}

function buildReasoningParams(provider, model, toolCount) {
  if (provider === "openai" && isDeepReasoningModel(model) && toolCount > 0) {
    return { reasoning_effort: "medium" };
  }
  return {};
}

// ── P3-76 (2026-10-29) — gpt-5.6 tool-turn effort quirk ─────────────────────
// Provider 400, live wire (David 2026-10-29 15:15): "Function tools with
// reasoning_effort are not supported for gpt-5.6-luna in /v1/chat/completions.
// To use function tools, use /v1/responses or set reasoning_effort to 'none'."
// The legacy builder above (r43 zone 2, byte-verbatim) injects "medium" for
// every gpt-5..9 reasoning model on tool turns, so OUR OWN parameter killed the
// turn the moment the cascade reached the last key. The provider's own guidance
// is explicit: on chat/completions with tools, effort must be 'none'.
// Scoped to gpt-5.6 (luna/sol/terra — the only ids that returned this 400);
// o-series / gpt-6 keep "medium" (verified supported combo).
// Applied as a post-step so the pinned lineage zone stays untouched.
function applyReasoningEffortQuirks(provider, model, toolCount, params) {
  const out = params && typeof params === "object" ? { ...params } : {};
  if (provider !== "openai" || !(toolCount > 0)) return out;
  if (!/^gpt-5\.6/i.test(String(model || "").trim())) return out;
  if (out.reasoning_effort) out.reasoning_effort = "none";
  return out;
}

// Composed wire params — the ONLY entry engine.js needs (keeps engine.js at its
// 52KB red line: one call, no inline quirk block).
function resolveReasoningParams(provider, model, toolCount) {
  return applyReasoningEffortQuirks(provider, model, toolCount, buildReasoningParams(provider, model, toolCount));
}

// Mutating convenience used by engine.js body assembly (keeps engine.js at its
// 52KB red line — a shorter call than the raw builder it replaces).
function applyReasoningParams(body, provider, model, toolCount) {
  Object.assign(body, resolveReasoningParams(provider, model, toolCount));
  return body;
}

// [U1 m-64380a85 2026-10-23] Parallel tool calls for OpenAI models only.
// GPT models default to sequential tool execution → multi-step agent loops
// stall ("talks, then stops doing"). GLM/DeepSeek/compat providers: untouched
// (unknown params may 400 on non-OpenAI endpoints).
// [2026-10-23 all-provider audit] Anthropic thinking cap — current-generation
// Claude reasoning models: capped extended thinking on TOOL turns keeps agent
// loops decisive (mirrors the OpenAI reasoning_effort=medium cap, m-64380a85
// P1). Wire facts verified 2026-10-23 (platform.claude.com/docs Thinking):
// thinking:{type:"enabled",budget_tokens:N}; budget_tokens <1024 invalid;
// max_tokens MUST exceed budget_tokens -> 16384 when active; temperature must
// be 1 (YOY sends none — safe); SSE thinking deltas are unknown event types
// and our streamAnthropic parser skips them (safe). Gated to claude-4/5-era
// models — older generations 400 on the field, so the registry reasoning
// flag alone is not a sufficient gate.
const ANTHROPIC_THINKING_TOOL_BUDGET = 2048;
function buildAnthropicThinking(model, hasTools) {
  if (!hasTools) return null;
  const m = String(model || "");
  if (!/claude-(4|5)|claude-opus|claude-sonnet-[45]|claude-haiku-[45]/i.test(m)) return null;
  const reg = _registryCapability(model, "reasoning");
  if (reg === false) return null;
  return { thinking: { type: "enabled", budget_tokens: ANTHROPIC_THINKING_TOOL_BUDGET }, max_tokens: 16384 };
}

// [W4 m-579173a6 2026-10-23] Anthropic 1-hour cache TTL. YOY's agent cadence
// (heartbeat ~10 min, conversation gaps regularly > 5 min) NEVER hits the
// default 5m cache — every gap re-wrote the system+tools prefix at full price.
// ttl:"1h" is GA on the Messages API (verified 2026-10-23 vs AWS Bedrock
// prompt-caching docs + Anthropic docs; no beta header needed) — write cost
// 2x base but reads stay 0.1x, a clear win at this cadence. Legacy pre-4-era
// models support ONLY the 5-minute TTL (sending ttl 400s there per AWS
// "models that support only the 5-minute TTL, omit the ttl field") → same
// model-era gate as the thinking cap keeps them on plain ephemeral.
const ANTHROPIC_CACHE_TTL_1H = /claude-(4|5)|claude-opus|claude-sonnet-[45]|claude-haiku-[45]/i;
function anthropicCacheControl(model) {
  return ANTHROPIC_CACHE_TTL_1H.test(String(model || "")) ? { type: "ephemeral", ttl: "1h" } : { type: "ephemeral" };
}

function shouldUseParallelToolCalls(provider) {
  return provider === "openai";
}

// [U2 m-64380a85 2026-10-23] Anti-stall: GPT reasoning models sometimes answer
// in prose instead of calling tools mid-task ("talks, then stops doing").
// After 2 consecutive no-tool-call turns, inject a continuation nudge.
const ANTI_STALL_MAX_CONSECUTIVE = 2;
const ANTI_STALL_NUDGE_TEXT =
  "Continue: proceed with the task using the available tools. Do not stop to summarize or ask for permission unless the task is complete.";
function shouldInjectAntiStallNudge(provider, consecutiveNoToolTurns) {
  return provider === "openai" && consecutiveNoToolTurns < ANTI_STALL_MAX_CONSECUTIVE;
}

/**
 * [u5 B2 — m-64380a85] Stream smoother — coalesce token deltas into time frames.
 *
 * WHY: relay's onStream forwarded EVERY provider delta as its own
 * webContents.send IPC. Reasoning models emit hundreds of tiny deltas per
 * second, so the renderer absorbed hundreds of IPC messages/sec — the visible
 * stutter source on GPT-family turns. Coalescing into ~30ms frames caps IPC at
 * ~33 msg/sec regardless of token rate.
 *
 * Contract:
 *   - FIRST token frame passes straight through (TTFT unchanged, isFirst=true).
 *   - Later tokens buffer; a frame flushes at frameMs or maxBufferChars
 *     (whichever first) so long runs never add more than frameMs latency.
 *   - flush() is idempotent and MUST be called before the final stream-done
 *     IPC so no buffered text is lost.
 *
 * @param {function(string, boolean): void} emit called with (frameText, isFirst)
 * @param {{frameMs?: number, maxBufferChars?: number}} [opts]
 */
function createStreamSmoother(emit, opts) {
  if (typeof emit !== "function") {
    throw new TypeError("createStreamSmoother: emit must be a function");
  }
  const frameMs = Math.max(1, (opts && opts.frameMs) || 30);
  const maxBufferChars = Math.max(1, (opts && opts.maxBufferChars) || 4096);
  let pending = "";
  let emitted = false;
  let timer = null;

  function flush() {
    if (timer) {
      clearTimeout(timer);
      timer = null;
    }
    if (!pending) return false;
    const first = !emitted;
    emitted = true;
    const text = pending;
    pending = "";
    emit(text, first);
    return true;
  }

  function push(text) {
    if (!text) return;
    if (!emitted && !timer) {
      // First frame: emit immediately so time-to-first-token is untouched.
      emitted = true;
      emit(text, true);
      return;
    }
    pending += text;
    if (pending.length >= maxBufferChars) {
      flush();
      return;
    }
    if (!timer) {
      timer = setTimeout(() => {
        timer = null;
        flush();
      }, frameMs);
    }
  }

  return { push, flush };
}

/**
 * [u5 B2 — m-64380a85] Compact oversized history messages before the engine call.
 *
 * WHY: the chatroom pipeline forwards the last 21 history entries verbatim
 * (`_requestHistoryRef.slice(-21, -1)`), with NO volume cap. A single huge
 * turn (attachment dump, tool output paste) then rides along in EVERY later
 * prompt — inflating prefill latency and token cost turn after turn, and
 * busting any byte-stable cache prefix downstream.
 *
 * Behaviour mirrors GraduatedSummarizer's tail-marker doctrine: keep head+tail,
 * mark the cut. Only string contents over maxMsgChars are touched; short
 * messages, array (attachment) contents and non-message entries pass through
 * untouched — zero risk to normal turns.
 *
 * @param {Array} history messages array
 * @param {{maxMsgChars?: number, headChars?: number, tailChars?: number}} [opts]
 */
function compactHistoryForEngine(history, opts) {
  if (!Array.isArray(history)) return [];
  const maxMsgChars = Math.max(1, (opts && opts.maxMsgChars) || 6000);
  const headChars = Math.max(1, (opts && opts.headChars) || 3200);
  const tailChars = Math.max(1, (opts && opts.tailChars) || 1600);
  return history.map((msg) => {
    if (!msg || typeof msg !== "object") return msg;
    const content = msg.content;
    if (typeof content !== "string" || content.length <= maxMsgChars) return msg;
    const cut = content.length - headChars - tailChars;
    const marker = `\n[... ${cut} chars compacted by YOY history guard ...]\n`;
    return {
      ...msg,
      content: content.slice(0, headChars) + marker + content.slice(content.length - tailChars),
    };
  });
}

module.exports = {
  buildEngineUserMessageParts,
  _logTokenStats,
  getTokenStatsSummary,
  getEndpointForProvider,
  modelSupportsTools,
  modelSupportsNativePdf,
  _registryApiName,
  ENDPOINTS,
  TOOL_PROVIDERS_OPENAI,
  TOOL_PROVIDERS_ANTHROPIC,
  MAX_TOOL_ROUNDS,
  isDeepReasoningModel,
  resolveProviderTimeout,
  buildReasoningParams,
  applyReasoningEffortQuirks,
  resolveReasoningParams,
  applyReasoningParams,
  shouldUseParallelToolCalls,
  buildAnthropicThinking,
  anthropicCacheControl,
  TOOL_PROVIDERS_NATIVE,
  ANTHROPIC_THINKING_TOOL_BUDGET,
  shouldInjectAntiStallNudge,
  createStreamSmoother,
  compactHistoryForEngine,
  ANTI_STALL_MAX_CONSECUTIVE,
  ANTI_STALL_NUDGE_TEXT,
  _documentLineBudget,
  _hasReadyVisionPdf,
  DEEP_REASONING_TIMEOUT_MS,
  STREAMING_TURN_TIMEOUT_MS,
};
