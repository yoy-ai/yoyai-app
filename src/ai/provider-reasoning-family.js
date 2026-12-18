// ai/provider-reasoning-family.js — [AME C568] reasoning + preserved-thinking gate family
//
// Verbatim lift of provider-tuning.js L611-822 (212L, 16 functions):
//   zaiHybridThinkingModel / zaiReasoningEffortModel / grokReasoningEffortModel /
//   mistralReasoningEffortModel / qwenEnableThinkingModel /
//   moonshotReasoningEffortModel / moonshotPreservedThinkingModel /
//   moonshotPreservedThinking / minimaxReasoningEffortModel /
//   minimaxPreservedThinkingModel / groqReasoningEffortModel /
//   cerebrasReasoningEffortModel / requiresThinkReplay / assistantReplayContent /
//   deepseekPreservedThinkingModel / requiresPreservedThinking
//
// This is the per-provider "is this knob in contract?" gate band: each predicate
// answers whether the official wire contract for that provider/model carries the
// field (body.thinking / reasoning_effort / preserved reasoning_content /
// ThinkChunk replay). Behaviour is unchanged — bodies are token-identical to the
// pre-lift source, re-indented only (r43 "whitespace-tolerant after biome
// reflow" precedent; same idiom as applyTimeCadenceFamily).
//
// Deps contract (r121/C554 idiom): ZERO module-scope captures. The single
// external dependency — the PROVIDER_TUNING code registry, still owned by the
// host — arrives as the factory parameter, so nothing is closed over and no
// caller locals are captured.
//
// ctx in:  PROVIDER_TUNING (host-owned code registry)
// ctx out: { 16 pure predicates/helpers } — identical names, identical signatures.

"use strict";

function buildReasoningFamily(PROVIDER_TUNING) {
  /**
   * Hybrid-thinking GLM model gate [W5b]: GLM-4.5 and every later generation
   * (4.6/4.7/5.x incl. v/flash/flashx/turbo variants) accept the official
   * body.thinking switch. Legacy GLM-4-series and z1 reasoners do NOT — the
   * param is out of contract there.
   */
  function zaiHybridThinkingModel(model) {
    return typeof model === "string" && /^glm-(?:[5-9]|4\.[5-9])/.test(model);
  }

  /**
   * Grok reasoning-effort gate [W5c]: reasoning_effort is contract on
   * /v1/chat/completions only for grok-4.5/4.6/4.7 (official reasoning
   * guide). grok-3/grok-2/grok-4(.0/.1/.20)/code-fast/build are out of
   * contract — sending it there is an unknown-param 400 risk. Future grok-5+
   * assumed in contract (same forward-open policy as zaiHybridThinkingModel).
   */
  function grokReasoningEffortModel(model) {
    return typeof model === "string" && /^grok-(?:[5-9]|4\.[5-9])/.test(model);
  }

  /**
   * Mistral reasoning-effort gate [W5d]: per the official reasoning guide
   * (retrieved 2026-10-23) the reasoning_effort parameter is supported on
   * mistral-small-latest, mistral-medium-3-5 (— 3-5-26-04), and
   * mistral-large-4-0+. mistral-large-3 / large-2407 / small-2503 / small-4 /
   * nemo / ministral / codestral / devstral / pixtral / open-* have no
   * documented contract for the field (additionalProperties:false request —
   * unknown params are a hard 400). The DEPRECATED magistral-* native
   * reasoners never see it either (they were deprecated before the
   * reasoning_effort parameter existed; docs.mistral.ai native-reasoning).
   * Forward-open: future mistral-large-5+ / medium-4+ are assumed in contract.
   */
  /**
   * [W6 m-579173a6] Z.AI reasoning_effort is contract ONLY on GLM-5.2+ (docs:
   * "only supported by GLM-5.2 and above"). GLM-5.3/5.3-flash/flashx accept it
   * natively; GLM-5.1 and older are outside the contract — param stays absent.
   */
  function zaiReasoningEffortModel(model) {
    return typeof model === "string" && /^glm-(5\.[2-9]|[6-9])/.test(model);
  }

  function mistralReasoningEffortModel(model) {
    if (typeof model !== "string") return false;
    if (/^mistral-small-latest/.test(model)) return true;
    if (/^mistral-medium-3-5/.test(model)) return true;
    if (/^mistral-large-(?:[5-9]|4-0)/.test(model)) return true;
    return false;
  }

  /**
   * Qwen enable_thinking gate [W5e]: the switch is contract for every hybrid
   * thinking model in the registry — commercial qwen-max/plus/turbo/flash and
   * the qwen3.x families default thinking ON (a real override), the qwen3-*
   * OSS ids default OFF (a no-op stabiliser against a future default flip;
   * official batch docs already mandate explicit enable_thinking on hybrid
   * models). Thinking-ONLY models can never disable it (qwq-*, qvq-* —
   * out of contract), and qwen-4-* has no official contract page yet
   * (Qwen 4 confirmed in training 2026-09-22, unreleased — W6 revisit).
   */
  function qwenEnableThinkingModel(model) {
    if (typeof model !== "string") return false;
    if (/^(?:qwq|qvq)/.test(model)) return false; // thinking-only reasoners
    if (/^qwen-4/.test(model)) return false; // unshipped generation, no docs
    return true;
  }

  /**
   * Kimi reasoning-effort gate [W5f]: reasoning_effort is a kimi-k3-ONLY field
   * (official parameter reference: kimi-k2.6 / kimi-k2.7-code "Not supported";
   * moonshot-v1-* / kimi-k2-era predate it). Forward-open for kimi-k3.*
   * snapshots and variants.
   */
  function moonshotReasoningEffortModel(model) {
    return typeof model === "string" && /^kimi-k3/.test(model);
  }

  /**
   * Kimi Preserved-Thinking gate [W5f]: kimi-k3 (always on) and the
   * kimi-k2.7-code series (incl. -highspeed — same model, output speed only)
   * REQUIRE historical reasoning_content passed back as-is. kimi-k2.6 does NOT
   * (thinking.keep defaults null → drop contract); kimi-k2.5/k2-era and
   * moonshot-v1-* predate Preserved Thinking.
   */
  function moonshotPreservedThinkingModel(model) {
    if (typeof model !== "string") return false;
    if (/^kimi-k3/.test(model)) return true;
    return /^kimi-k2\.7-code/.test(model);
  }

  /** True when this provider/model pair requires Preserved-Thinking history. */
  function moonshotPreservedThinking(provider, model) {
    // [P3-34] The `preservedThinking` marker is now shared by several providers
    // (moonshot + deepseek V4), so the gate must name its own provider instead of
    // trusting any provider that sets the flag.
    if (provider !== "moonshot" && provider !== "moonshot-cn") return false;
    const t = PROVIDER_TUNING[provider];
    return !!(t && t.preservedThinking && moonshotPreservedThinkingModel(model));
  }

  /**
   * MiniMax reasoning-effort gate [W5g]: reasoning_effort has a real contract
   * ONLY on MiniMax-M3.1-Flash (official chat-completions page: "仅
   * MiniMax-M3.1-Flash 支持真正的思考深度调节，其他模型会忽略该字段" — every other
   * model IGNORES the field). Forward-open for future M3.1* snapshots.
   */
  function minimaxReasoningEffortModel(model) {
    return typeof model === "string" && /^MiniMax-M3\.1/.test(model);
  }

  /**
   * MiniMax Interleaved-Thinking gate [W5g]: the official tool-use guide
   * ("工具使用 & 交错思维链") documents the replay-the-complete-assistant-message
   * contract on MiniMax-M3.1-Flash (the Agentic Model). MiniMax-M3 plain has
   * adaptive thinking but no published replay contract; the M2.x series is
   * RETIRED (官方模型 FAQ 历史模型表: M2.7/M2.5/M2.1/M2/M1/Text-01 已下线).
   * Forward-open for M3.1* snapshots.
   */
  function minimaxPreservedThinkingModel(model) {
    return typeof model === "string" && /^MiniMax-M3\.1/.test(model);
  }

  /**
   * Groq reasoning-effort gate [W5h]: console.groq.com/docs/reasoning
   * documents reasoning_effort ONLY for openai/gpt-oss-20b +
   * openai/gpt-oss-120b (registry ids keep the openai/ vendor prefix).
   * Qwen 3.8 27B / Muse Spark Open / MiniMax M2.7 on groq accept the field
   * too but are NOT in the registry today (W6 matrix note) — forward-open
   * for openai/gpt-oss* snapshots only.
   */
  function groqReasoningEffortModel(model) {
    return typeof model === "string" && /^openai\/gpt-oss/.test(model);
  }

  /**
   * Cerebras reasoning-effort gate [W5h]: inference-docs.cerebras.ai
   * /capabilities/reasoning documents effort on gpt-oss-120b/20b (default
   * medium, cannot disable) and qwen-3.8-27b (default high = Qwen-native
   * xhigh, can disable via "none"). llama3.1-8b + qwen-3-235b-a22b are
   * non-reasoning — out of contract. Registry ids carry no vendor prefix.
   */
  function cerebrasReasoningEffortModel(model) {
    if (typeof model !== "string") return false;
    if (/^gpt-oss/.test(model)) return true;
    return /^qwen-3\.8-27b/.test(model);
  }

  /**
   * Preserved-Thinking predicate [W5f→W5g generalization]: true when the
   * provider/model pair requires historical reasoning_content passed back
   * AS-IS (kimi-k3 / kimi-k2.7-code / MiniMax-M3.1-Flash — official
   * replay-the-full-message contracts; the OPPOSITE of the DeepSeek/GLM/Qwen
   * never-feed-back contract, where feeding CoT back is rejected/degrades).
   */
  /**
   * [W6 m-579173a6] Mistral official multi-turn guidance (docs.mistral.ai/
   * capabilities/reasoning/, retrieved 2026-10-23): "always replay the full
   * assistant message (including ThinkChunk) back into the message history.
   * Dropping the reasoning trace across turns degrades model performance."
   * The official sample annotates: "This preserves ThinkChunk so the model can
   * see its own reasoning trace in subsequent turns." This is the OPPOSITE of
   * the DeepSeek/GLM/Kimi-preserves-via-reasoning_content contracts.
   */
  function requiresThinkReplay(provider) {
    return provider === "mistral";
  }

  /**
   * [W6] Build the assistant replay `content` for a provider's tool-loop
   * history. Default shape (every provider except Mistral) stays byte-
   * identical to the historical contract: text-only string. Mistral keeps
   * ThinkChunk[]+TextChunk[] per its official multi-turn guidance.
   *
   * @param {string} rawContent  assistant message content AS RECEIVED (string
   *   or ContentChunk[]) — returned untouched for mistral.
   * @param {string} normalized  normalizeContentChunks(rawContent).content
   */
  function assistantReplayContent(provider, rawContent, normalized) {
    if (requiresThinkReplay(provider)) return rawContent;
    return typeof normalized === "string" ? normalized : normalized || "";
    // (normalized is already a string from normalizeContentChunks().content —
    // the typeof guard just documents the contract.)
  }

  /**
   * DeepSeek V4 Preserved-Thinking gate [P3-34]: deepseek-flash and the
   * deepseek-v4* family carry thinking mode by default, and the API REQUIRES
   * every historical reasoning_content back once a request carries `tools`.
   * Pre-V4 ids (deepseek-chat / deepseek-reasoner / V3 snapshots) predate the
   * contract and still reject a fed-back CoT — they stay on the strip path.
   */
  function deepseekPreservedThinkingModel(model) {
    if (typeof model !== "string") return false;
    return /^deepseek-(?:flash|v4)/.test(model);
  }

  function requiresPreservedThinking(provider, model) {
    if (provider === "moonshot" || provider === "moonshot-cn") {
      return moonshotPreservedThinking(provider, model);
    }
    if (provider === "deepseek" || provider === "deepseek-cn") {
      const t = PROVIDER_TUNING[provider];
      return !!(t && t.preservedThinking && deepseekPreservedThinkingModel(model));
    }
    // (no other provider sets preservedThinking today — moonshot/minimax/deepseek
    // are each gated by their own provider name above)
    if (provider === "minimax" || provider === "minimax-cn") {
      const t = PROVIDER_TUNING[provider];
      return !!(t && t.preservedThinking && minimaxPreservedThinkingModel(model));
    }
    return false;
  }

  return {
    zaiHybridThinkingModel,
    zaiReasoningEffortModel,
    grokReasoningEffortModel,
    mistralReasoningEffortModel,
    qwenEnableThinkingModel,
    moonshotReasoningEffortModel,
    moonshotPreservedThinkingModel,
    moonshotPreservedThinking,
    minimaxReasoningEffortModel,
    minimaxPreservedThinkingModel,
    groqReasoningEffortModel,
    cerebrasReasoningEffortModel,
    requiresThinkReplay,
    assistantReplayContent,
    deepseekPreservedThinkingModel,
    requiresPreservedThinking,
  };
}

module.exports = { buildReasoningFamily };
