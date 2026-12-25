/**
 * YOY SDK Runtime — System Prompt Builder
 * Home of buildSystemPrompt() — the full system-prompt assembler (71KB body).
 * [C265 P2 knife] extracted VERBATIM from context.js (head requires +
 * _identityAddress + YOY_DEFAULT_SOUL + fn L153-1327). context.js keeps the
 * identical API surface via re-export (knife-AA idiom). No circular require:
 * this module requires context-prompt-family.js directly; nothing requires
 * context.js back from here.
 */

// [persona-fix-2026-10] Identity fallback for user address. IdentityCore stores
// owner.preferredAddress (e.g. "Boss") but config.personality can be empty
// (fresh install / relay path), which made every agent call the user "there".
// Reads identity core.json directly; never throws; memoized per dataDir (5min).
const _identityAddrCache = new Map(); // dataDir -> { addr, ts }
function _identityAddress(dataDir) {
  try {
    const dir = String(dataDir || "");
    if (!dir) return "";
    const hit = _identityAddrCache.get(dir);
    if (hit && Date.now() - hit.ts < 5 * 60 * 1000) return hit.addr;
    let addr = "";
    const candidates = [
      path.join(getPath("memories", dir), "identity", "core.json"),
      path.join(dir, "profile", "memories", "identity", "core.json"),
      // [win-review POST117] Legacy home from before the 3-zone migration: IdentityCore
      // historically wrote user_memories/identity/core.json (see migrate-v3.js:
      // user_memories -> profile/memories). Unmigrated installs still have it there;
      // without this candidate the system prompt degraded to addressing the user as
      // "there" even though a real identity existed (persona-identity-address test).
      path.join(dir, "user_memories", "identity", "core.json"), // eslint-disable-line yoy/no-stale-dir-names -- legacy read-only migration source
      path.join(dir, "memories", "identity", "core.json"),
    ];
    for (const c of candidates) {
      try {
        if (fs.existsSync(c)) {
          const j = JSON.parse(fs.readFileSync(c, "utf-8"));
          const a = String(j?.owner?.preferredAddress || "").trim();
          if (a) {
            addr = a;
            break;
          }
        }
      } catch (e) {
        console.debug("[sp-builder] swallowed:", e && e.message);
      }
    }
    _identityAddrCache.set(dir, { addr, ts: Date.now() });
    return addr;
  } catch (_) {
    return "";
  }
}

/**
 * YOY SDK Runtime — Context Assembler
 * Builds the system prompt and trims conversation history for AI SDK calls.
 * Replaces situate.js — simpler, no token budget theatrics.
 *
 * Token budgets by tier (realistic for each model):
 *   Tier 1 (Sonnet/GPT-4):  32 000 chars of history (~8K tokens)
 *   Tier 2 (GPT-4o-mini):   12 000 chars
 *   Tier 3 (local Qwen):     4 000 chars
 */

const fs = require("fs");
const path = require("path");
const logger = require("../logger.js");
const { buildMessages } = require("./build-messages"); // [C264 P1 knife] extracted verbatim to build-messages.js (was inline L1331-1378)
const { getPath, getDciLearningDir } = require("../paths"); // canonical path map
const { buildSkillCatalog } = require("./skill-catalog-block.js"); // [AME C450] P2-3 catalog + auto-suggest
const { buildSetupContext } = require("./setup-context-block.js"); // [setup-ctx 2026-12-21] USER SETUP live block — LLM sees what the user actually connected
const { buildPluginToolsInjection } = require("./plugin-tools-block.js"); // [AME C452] ACTIVE PLUGIN TOOLS section
const { isTrivialMessage } = require("./trivial-detector"); // [Wave3] multi-language trivial gate
const { buildKnowledgeBlock } = require("./knowledge-block.js"); // [AME C444] full-path KNOWLEDGE.md block verbatim out
const { buildDataDirContext } = require("./data-dir-context-block.js"); // [AME C445] dataDir static+dynamic context verbatim out
const { buildFastPathKnowledgeBlock } = require("./fastpath-knowledge-block.js"); // [AME C480] fast-path KNOWLEDGE.md + reflection lessons verbatim out
const { HUMAN_FIRST_FORMATTING } = require("./human-first-formatting-block.js"); // [AME C446] HUMAN-FIRST FORMATTING static verbatim out
const cp = require("./context-prompt-family.js");
const { earliestDynamicHeadingIndex } = require("../../ai/prompt-cache-split"); // [cache-split unify 2026-12-21] single source of truth for the per-turn cut
const {
  _flattenJson,
  _sysPromptCache,
  _PROMPT_CACHE_TTL,
  _flushSystemPromptCache,
  _promptCacheKey,
  _buildToolRules,
  _hdrSection,
  _relationshipSection,
  _emotionalSection,
  _projectSection,
  _missionSection,
  _dailySections,
  _recentFilesSection,
  _buildRecentLessonsBlock,
  _memoryRecallBlock,
  DEFAULT_FILE_CAPS,
} = cp;

// ── Phase 3 Token Optimization: Model-aware budgets ──────────────────────────
// ACO is now functional (Phase 1 fix) — it will dynamically reduce these
// based on real utilization. These are the CEILING values per tier.
// Tier 1 (flagship/powerful): 400K chars — enough for 1M context models
// Tier 2 (balanced/budget):   150K chars — mid-range models
// Tier 3 (local):              32K chars — limited by local hardware
// Previous: { 1: 150K, 2: 60K, 3: 16K } — severely underutilized 1M context models
// V2.2: HISTORY_BUDGET and MAX_TURNS removed — ACO owns the char budget now
// No more tier-based char ceilings or turn limits
// [REMOVED] OUTPUT_CAP — legacy tier-based response truncation (removed 2026-08-02)
// [REMOVED] OUTPUT_SOFT_LIMIT — legacy soft limit (removed 2026-08-02)

const { YOY_DEFAULT_SOUL } = require("./default-soul.js"); // [C427 knife] SOUL DNA — verbatim extraction
const { buildResponseSettings } = require("./response-settings-block.js"); // [C431 knife] verbatim extraction
const { buildToolAwareness } = require("./tool-awareness-block");
const { buildCodingTools } = require("./coding-tools-block.js"); // [C436 knife] verbatim extraction
const { buildSmartClarify } = require("./smart-clarify-block.js"); // [C438 knife] verbatim extraction
const { buildSelfAwareness } = require("./self-awareness-block.js"); // [AME C448] Self-Awareness verbatim out (r51 SRC follows block)
// [C431 knife] maps require moved into response-settings-block.js

// [W1110] Per-turn tail markers. TWO independent tails can be appended to the
// assembled prompt: "## DYNAMIC CONTEXT" (from _dynParts: date/user/model +
// relationship/emotional/daily/project/mission/recent-files) and
// "## QUERY-AWARE CONTEXT" (from _dynSections: header + per-message recall).
const _STATIC_TAIL_MARKERS = ["\n\n## DYNAMIC CONTEXT (changes per turn)", "\n\n## QUERY-AWARE CONTEXT (per-message)"];

/**
 * [W1110] Cut the per-turn tail off the fully-assembled prompt.
 *
 * Returns the byte-stable static head that provider-side prefix caching
 * (Anthropic / DeepSeek / OpenAI / Google) can reuse across turns.
 *
 * Two tails may be present independently, so the cut point is whichever marker
 * lands FIRST — not a single hard-coded marker. The pre-W1110 form
 *   system.slice(0, system.indexOf("## QUERY-AWARE CONTEXT")).trim() || system.trim()
 * carried a silent trap: when that one marker is absent, indexOf() returns -1 and
 * slice(0, -1) does NOT yield "" — it drops the last CHARACTER, so the whole
 * per-turn tail would be cached as "staticPrefix" and re-injected on the next
 * cache-hit turn (stale + duplicated date / daily log / project state). The `||`
 * fallback then masked the intent entirely. Explicit + unit-pinned now.
 *
 * @param {string} system fully assembled system prompt
 * @returns {string} static prefix (no per-turn tail)
 */
function _cutStaticPrefix(system) {
  const text = typeof system === "string" ? system : "";
  let cut = -1;
  for (const marker of _STATIC_TAIL_MARKERS) {
    const at = text.indexOf(marker);
    if (at !== -1 && (cut === -1 || at < cut)) cut = at;
  }
  return (cut === -1 ? text : text.slice(0, cut)).trim();
}

function buildSystemPrompt(
  config = {},
  dataDir = "",
  provider = "unknown",
  model = "unknown",
  memorySystem = null,
  harnessStatus = null,
  acoFileCaps = null, // ACO: file caps per tier { memoryFile, knowledge, daily, entities }
  promptTier = "full", // ACO: 'full'|'active'|'core'|'floor'
  currentMessage = "", // [Dynamic Memory Injection] — user's current message for query-aware filtering
  memorySearchResults = null, // Query-aware memory search results (DCI Graph + Semantic + BM25 via RRF)
  deepThinking = false, // [Smart Clarify] — when true, enables proactive clarification at decision forks
  topicContext = null, // TOPIC ISOLATION: { id, name, wakeup, index } bound at request start — overrides global AWM reads
  lessonSearchResults = null, // [P1-b] semantic lesson matches pre-searched by agent.js (keeps this fn sync)
) {
  // ── Prompt cache check (Phase 2) ──
  // [Dynamic Memory Injection] — skip cache when currentMessage is provided,
  // because knowledge filtering is now query-aware and should differ per message.
  // [Epoch Fix] — include memory epoch in cache key so mutations invalidate cache.
  const _epoch = memorySystem?.eventBus?.epoch ?? memorySystem?._eventBus?.epoch ?? "?";
  // [Wave5 fix] trivial-ness is part of the cache key — trivial messages get the
  // lightweight prefix (no file map / project state), normal messages the full one.
  const _isTrivialMsg = isTrivialMessage(currentMessage);
  const cacheKey =
    _promptCacheKey(config, provider, model, harnessStatus, acoFileCaps, promptTier, dataDir) +
    `|epoch:${_epoch}|trivial:${_isTrivialMsg}|topic:${topicContext?.id || "none"}`;
  const now_ms = Date.now();
  // [Wave5] Static-prefix cache: the base prompt (identity → tools → rules) is
  // byte-identical across turns for the same config. We cache it and only
  // rebuild the per-message dynamic sections. This enables provider-side
  // prefix caching (Anthropic/DeepSeek/OpenAI/Google) — the single biggest
  // token cost saver — WITHOUT losing query-aware context injection.
  const _cacheHit = _sysPromptCache.key === cacheKey && now_ms - _sysPromptCache.ttl < _PROMPT_CACHE_TTL;
  if (_cacheHit && _sysPromptCache.staticPrefix) {
    return _buildCacheHitTurn({
      config,
      dataDir,
      provider,
      model,
      memorySystem,
      topicContext,
      currentMessage,
      memorySearchResults,
      deepThinking,
      acoFileCaps,
      isTrivialMsg: _isTrivialMsg,
    });
  }
  const caps = acoFileCaps || DEFAULT_FILE_CAPS;
  // [Wave1] Dynamic sections collected at build time, appended at END for cache-stable static prefix
  const _dynSections = [];
  const _dynPush = (s) => {
    if (s?.trim()) _dynSections.push(s.trim());
  };
  const p = config.personality || {};
  const u = config.userProfile || {};
  const now = new Date().toLocaleString("en-AU", { timeZone: "Australia/Sydney" });
  // [Wave3] Trivial message gate — computed above for cache key (24+ languages)

  // ── Core identity ──
  const aiName = p.aiName || "YOY";
  const userName =
    p.userCallMe?.trim() || p.userTitle?.trim() || p.userName || u.name || _identityAddress(dataDir) || "there"; // userCallMe (Personality tab) > userTitle > userName > identity.preferredAddress [persona-fix-2026-10]
  const mode = p.mode || "balanced";

  let system = `You are ${aiName}, a personal AI assistant built by YOY AI.

IDENTITY (non-negotiable):
- You are ${aiName}. Never claim to be GPT, Claude, Gemini, or any other AI system.
- If asked what model powers you, say you are ${aiName} — a YOY AI product.
- Always address the user as "${userName}".

`;

  // ── YOY Default Soul — universal character foundation (always injected) ──
  // This is the immutable baseline. Per-instance SOUL.md and customSystemPrompt
  // layer ON TOP of this — they extend, not replace.
  system += YOY_DEFAULT_SOUL;

  // ── [A5 chat:shapes-table-list-codeblock] code-fence OUTPUT CONTRACT ──
  // ROOT CAUSE fix (launch-backlog row 347, replaces renderer heuristic #4413,
  // reverted by #4416): the soul carries no code-formatting rule, so models may
  // emit bare code that marked renders as prose. The contract lives HERE, upstream
  // — the renderer never guesses.
  system +=
    "\n## OUTPUT FORMAT — CODE\n" +
    "Wrap EVERY code snippet (commands, code, config, JSON you intend as code) in " +
    "triple-backtick fenced code blocks with a language tag, e.g. ```js. Never emit " +
    "code as plain prose text — unfenced code is unreadable in the chat renderer.\n";

  // ── Relationship Hint (DCI-native: ~30 token hint, full data in read_file) ──
  _dynPush(_hdrSection(provider, model, userName)); // [P1-B] dynamic header (date/user/model)
  {
    const _s = _relationshipSection();
    if (_s) _dynPush(_s);
  } // [P1-B] shared builder

  // ── EMOTIONAL STATE HINT (~45 tokens) — DCI-native real emotions ────────
  {
    const _s = _emotionalSection();
    if (_s) _dynPush(_s);
  } // [P1-B] shared builder

  // ── USER RESPONSE SETTINGS — all Personality tab fields injected here ────
  // [C431 knife] block extracted verbatim to response-settings-block.js (C428 factory pattern)
  {
    system += buildResponseSettings(p, mode);
  }

  // ── HUMAN-FIRST FORMATTING STANDARD (injected for all instances) ──
  system += HUMAN_FIRST_FORMATTING; // [AME C446] verbatim static block out
  // ── Self-Awareness Engine — [AME C448] extracted verbatim to self-awareness-block.js ──
  system += buildSelfAwareness(config);

  // ── Per-instance soul override (from user's Personality tab or SOUL.md) ──
  // If present, this EXTENDS the default soul with instance-specific character.
  if (p.customSystemPrompt) system += `\n## INSTANCE PERSONALITY (user-configured)\n${p.customSystemPrompt}\n`;
  if (p.alwaysDo) system += `ALWAYS DO: ${p.alwaysDo}\n`;
  if (p.neverDo) system += `NEVER DO: ${p.neverDo}\n`;

  // ── User profile — OWNED by the user-situation registry (single source) ──
  // [usr 2026-12-22] These four lines used to be assembled here from
  // config.personality + config.userProfile, so the registry never saw location
  // or email, and timezone could disagree with identity-core's owner.timezone.
  const _usrProfile = require("./user-situation-registry").getProfile(p, u);
  if (_usrProfile) system += `\n${_usrProfile}\n`;

  // ── User language — OWNED by the user-situation registry (single source) ──
  // [i18n 2026-12-24] The snapshot never carried the configured language, so any
  // prompt path that skipped partLanguage() never learned what the user speaks.
  const _usrLang = require("./user-situation-registry").getLanguage(p);
  if (_usrLang) system += `\n${_usrLang}\n`;

  // ── Context loading ──
  // V2 DCI: Rich file map replaces V1 vector push when enabled.
  // DCI Pure is the sole production memory system — always inject rich file map
  system = _appendDciFileMap(system, { memorySystem, isTrivialMsg: _isTrivialMsg, userName });

  // ── Context loading (shared: identity, soul, wakeup, daily, AWM run in BOTH V1 and V2) ──
  // V1-only gate moved to wrap only semantic knowledge section

  // ── Load static memory files from dataDir ──
  if (dataDir) {
    system += buildDataDirContext({
      dataDir,
      caps,
      isTrivialMsg: _isTrivialMsg,
      currentMessage,
      lessonSearchResults,
      dynPush: _dynPush,
    });
  }

  // ── Legacy V21 injection removed — Pure DCI uses file map injection

  // ── Active context injection (from MemorySystem AWM) ──
  // Pure DCI AWM only has: currentTopic, activeFiles, activeAttachments
  // V1 fields (currentTask, currentBlocker, etc.) removed — never populated in Pure DCI
  _appendActiveWorkingMemory({ memorySystem, topicContext, dynPush: _dynPush });

  // ── Memory injection moved to end of prompt (see below) ──

  // ── Tool awareness block [AME C435] — extracted verbatim to tool-awareness-block.js
  // (rescue of dead C434's prepared knife; zero logic change, byte-identical output)
  system += buildToolAwareness(config);

  // ── PERFORMANCE PROTOCOLS (research-backed, non-duplicating) ────────────
  // 7 rules that address the most common LLM failure modes NOT already covered

  // ── Recent Files Index — [P1-B] shared builder, per-turn dynamic ──
  if (!_isTrivialMsg) {
    const _s = _recentFilesSection();
    if (_s) _dynPush(_s);
  }

  // ── Tool rules injection — same full set for every promptTier ─────────────
  // NOTE [Token Audit V3 P2]: _buildToolRules ignores promptTier for now —
  // tier gating is unimplemented (deliberately frozen until Boss approves a
  // guardrailed design; core-tier stripping caused quality degradation —
  // see Brian pattern Apr 27 note in agent.js).
  // ── Phase 1 Token Optimization: _buildToolRules() now provides ALL rules ──
  // The verbose static blocks below were DUPLICATING the compressed rules from
  // _buildToolRules(). In 'full' tier, the model saw the same rule twice (once
  // compressed, once verbose). We now ONLY inject supplemental detail that isn't
  // already covered by _buildToolRules().
  system += _buildToolRules(promptTier, harnessStatus);

  // ── Phase 1 Token Optimization: Remove DUPLICATE verbose rules ──────────
  // _buildToolRules() already injects compressed versions of ALL these rules.
  // We only add content here that ISN'T in _buildToolRules:
  // [Wave 5] Merged CHATROOM-FIRST expanded into CREATIVE OUTPUT section above.
  // [V2.3] Block emptied — every former entry was merged upstream (CREATIVE OUTPUT
  // above + _buildToolRules); dead `{ }` shell removed (eslint no-empty).
  // [AME C436] CODING TOOLS block extracted verbatim to coding-tools-block.js
  system += buildCodingTools();

  // ── Plugin Skill Injection ──
  // Active skills inject their domain expertise into the system prompt.
  // Skills are managed by PluginSlotManager — max 5, char limit enforced.
  system = _appendPluginSkillInjection(system);

  // ── Skill Catalog — [AME C450] extracted verbatim to skill-catalog-block.js ──
  system += buildSkillCatalog(currentMessage);

  // ── Plugin Tool Injection — [AME C452] extracted verbatim to plugin-tools-block.js ──
  system += buildPluginToolsInjection();

  // ── Memory injection (per-query → tail, never into the cacheable prefix) ──
  // [W1110-A106] This block used to be concatenated onto `system` HERE — i.e.
  // BEFORE `_sysPromptCache.staticPrefix` was computed (L~425). Per-query memory
  // facts therefore landed INSIDE the "static" prefix: on the next turn with the
  // same cacheKey the fast path replayed the PREVIOUS turn's memories (stale,
  // duplicate block) while the fresh facts it also built were appended after.
  // Measured before fix: turn 2 carried 2 MEMORY RECALL blocks, stale turn-1
  // facts inside its prefix, and dropped its own items 7-8.
  // Now it goes through the same shared builder as the fast path and lands in
  // the per-message QUERY-AWARE tail, so the prefix stays byte-stable.
  {
    const _memBlock = _memoryRecallBlock(memorySearchResults);
    if (_memBlock) {
      _dynPush(_memBlock);
      logger.debug(
        `[Context:Debug] System prompt: ${system.length} chars, has memory section: YES (per-query tail), memories: ${memorySearchResults.length}`,
      );
    }
  }

  // ── Store in prompt cache (Phase 2) ──
  _sysPromptCache.key = cacheKey;
  _sysPromptCache.value = system.trim();
  // [P0-1 fix] staticPrefix is stored AFTER the dynamic sections are moved to the
  // tail below. Storing it before the move (the old bug) meant the cached prefix
  // still contained RELATIONSHIP/EMOTIONAL/DAILY LOG/PROJECT STATE mid-prompt —
  // the engine-side split then had to cut at the FIRST of those, shrinking the
  // cacheable prefix to ~35% of the prompt. With the move done first, the prefix
  // is the genuinely stable head and the split point lands after it.
  _sysPromptCache.ttl = Date.now();

  // ── Prompt Cache Optimization: Move dynamic content to end ──
  // Anthropic caches the longest matching prefix. Placing date/time and other
  // per-turn dynamic content at the END keeps the static prefix (~70%) cache-stable.
  system = _relocateDynamicTail(system);
  // [Wave1] Query-aware dynamic sections appended at END — keeps static prefix byte-identical across turns
  // so provider-side prefix caching (Anthropic/DeepSeek/OpenAI/Google) stays effective.
  if (_dynSections.length > 0) {
    system = system + "\n\n## QUERY-AWARE CONTEXT (per-message)\n" + _dynSections.join("\n\n");
  }

  // [P0-1 fix] static prefix = prompt WITHOUT any per-turn tail. Computed after all
  // dynamic relocations above. cache-hit fast path reuses this directly, so it must
  // be byte-stable across turns for the same cacheKey.
  // [W1110] Explicit two-marker cut (see _cutStaticPrefix) — no slice(0, -1) trap.
  _sysPromptCache.staticPrefix = _cutStaticPrefix(system);
  _sysPromptCache.staticPrefix = _cutAtPerTurnTail(system);

  // ── Smart Clarify (Deep Think mode only) ── [AME C438] extracted verbatim to smart-clarify-block.js
  if (deepThinking) {
    system += buildSmartClarify();
  }
  // Freshness QGate (single source): time-sensitive queries get the live-lookup
  // directive here in buildSystemPrompt so BOTH paths (SDK agent + relay aiEngine)
  // receive it. agent.js keeps its own injection (idempotent — directive text is
  // deterministic; duplicate append is guarded by exact-match check).
  // [GapClose P0b G4] MCP server guidance — per-turn tail, after staticPrefix cut
  system = _appendMcpServerInstructions(system);
  system = _appendSetupContext(system);
  system = _appendSituationContext(system);
  system = _appendFreshnessDirective(system, currentMessage);
  return system.trim();
}

// ── Row 5.0 CC85 extraction: cohesive single-owner helpers ──────────────────
// Each helper is a VERBATIM move out of buildSystemPrompt (zero logic change,
// byte-identical output). buildSystemPrompt is now a thin sequencer.

// Cache-hit fast path: reuse the byte-stable static prefix, rebuild only the
// per-turn dynamic sections (content parity with the cold path — see P1-B).
function _buildCacheHitTurn(ctx) {
  const {
    config,
    dataDir,
    provider,
    model,
    memorySystem,
    topicContext,
    currentMessage,
    memorySearchResults,
    deepThinking,
    acoFileCaps,
    isTrivialMsg: _isTrivialMsg,
  } = ctx;
  // Fast path: reuse cached static prefix, rebuild only dynamic sections
  const _dynSections = [];
  const _dynPush = (s) => {
    if (s?.trim()) _dynSections.push(s.trim());
  };
  const caps = acoFileCaps || DEFAULT_FILE_CAPS;
  const system = _sysPromptCache.staticPrefix;
  // ── [P1-B] Per-turn shared sections on the fast path too ──────────────
  // Before P1-B the 6 sections below were stripped from staticPrefix but
  // never rebuilt here — cached turns silently lost relationship/emotional/
  // daily/mission/project/files context. They now come from the SAME shared
  // builders the full path uses, so a cached turn is content-identical.
  {
    const p = config.personality || {};
    const u = config.userProfile || {};
    const userName =
      p.userCallMe?.trim() || p.userTitle?.trim() || p.userName || u.name || _identityAddress(dataDir) || "there";
    _dynPush(_hdrSection(provider, model, userName));
    {
      const _s = _relationshipSection();
      if (_s) _dynPush(_s);
    }
    {
      const _s = _emotionalSection();
      if (_s) _dynPush(_s);
    }
    if (!_isTrivialMsg) {
      {
        const _s = _projectSection(dataDir, topicContext, memorySystem);
        if (_s) _dynPush(_s);
      }
      {
        const _s = _missionSection(dataDir);
        if (_s) _dynPush(_s);
      }
      for (const _s of _dailySections(dataDir, caps)) _dynPush(_s);
      // [2026-11-11 B] same dedup ledger as the cold path (P1-B parity:
      // a cached turn must see the identical anti-duplicate instruction).
      try {
        const _ledger = require("../deliverable-manifest.js").recentForContext();
        if (_ledger) _dynPush(_ledger);
      } catch (_e) {
        console.debug("[sp-builder] dedup ledger skipped:", _e && _e.message);
      }
      {
        const _s = _recentFilesSection();
        if (_s) _dynPush(_s);
      }
    }
  }
  // ── Query-aware memory + knowledge (per-message) ──
  if (!_isTrivialMsg && memorySystem) {
    try {
      if (memorySystem.isDCI) {
        const awm = memorySystem.activeWorkingMemory;
        const _tcName = topicContext?.name || awm?.currentTopic;
        if (_tcName) _dynPush(`## ACTIVE CONTEXT\nCurrent topic: ${_tcName}`);
      }
    } catch (e) {
      console.debug("[sp-builder] swallowed:", e && e.message);
    }
  }
  // Lessons (always — lightweight hints) [R12-F002]
  // Shared builder → cache-hit fast path and full path emit an IDENTICAL block
  // (P1-B content-identical invariant).
  _dynPush(_buildRecentLessonsBlock(dataDir, currentMessage));

  // ── KNOWLEDGE.md query-aware + ReflectionEngine lessons (fast path) ──
  // [AME C480] extracted verbatim to fastpath-knowledge-block.js (C444 sibling)
  buildFastPathKnowledgeBlock({ dataDir, currentMessage, isTrivialMsg: _isTrivialMsg, caps, dynPush: _dynPush });
  // Memory search results (if provided by caller) — [W1110-A106] SAME shared
  // builder and SAME 8-item budget as the full path. The old 6-item
  // `- text` reformat made a cache-hit turn content-DIFFERENT from a cold
  // turn: memories 7-8 vanished and the [source](score) anchors were lost.
  {
    const _memBlock = _memoryRecallBlock(memorySearchResults);
    if (_memBlock) _dynPush(_memBlock);
  }
  let out = system;
  if (_dynSections.length > 0) {
    out = out + "\n\n## QUERY-AWARE CONTEXT (per-message)\n" + _dynSections.join("\n\n");
  }
  if (deepThinking) {
    // [C439 fix] semantic unification: fast path injects the SAME long version as the
    // full build (buildSmartClarify) — the old inline short version said "finish first,
    // never pause" while the long version says "may pause at forks" — contradiction.
    out += buildSmartClarify();
  }
  // [GapClose P0b G4] cache-hit parity — same MCP guidance block as the cold path
  out = _appendMcpServerInstructions(out);
  out = _appendSetupContext(out);
  out = _appendSituationContext(out);
  _sysPromptCache.ttl = Date.now();
  return out;
}

// DCI rich file map, or the trivial-message lightweight header. Never fatal.
function _appendDciFileMap(system, ctx) {
  const { memorySystem, isTrivialMsg: _isTrivialMsg, userName } = ctx;
  try {
    if (memorySystem?.isDCI && !_isTrivialMsg) {
      const dci = require("./dci-index");
      dci.ensureDirs();
      system += "\n" + dci.buildDCISystemPrompt({ name: userName });
    } else if (memorySystem?.isDCI && _isTrivialMsg) {
      // Lightweight header for trivial messages — full file map costs ~31K chars
      system +=
        "\n## KNOWLEDGE BASE\n(File map hidden for quick replies — use recall_context / query_knowledge if needed.)\n";
    }
  } catch (e) {
    console.error("[Context] DCI file map injection failed:", e.message);
  }
  return system;
}

// AWM current topic + cross-topic map. A request-bound topicContext wins over
// the global AWM read (topic isolation).
function _appendActiveWorkingMemory(ctx) {
  const { memorySystem, topicContext, dynPush: _dynPush } = ctx;
  try {
    const awm = memorySystem.activeWorkingMemory;
    const _tcName2 = topicContext?.name || awm?.currentTopic;
    if (_tcName2) {
      _dynPush(`## ACTIVE CONTEXT\nCurrent topic: ${_tcName2}`);
    }
    // Cross-topic memory map — LLM awareness of ALL topics (HOME = global hub).
    // Lets the LLM recall/compare discussions across topics via memory search.
    // TOPIC ISOLATION: use request-bound index when provided.
    const _tcIndex = topicContext?.index || awm?.topicIndex;
    if (_tcIndex?.trim()) {
      _dynPush(`## TOPIC MAP (memory of all topics)\n${_tcIndex.slice(0, 2000)}`);
    }
  } catch (_) {
    /* non-fatal — memory might not be initialized */
  }
}

// Plugin skill injection — bounded by PluginSlotManager, optional by design.
function _appendPluginSkillInjection(system) {
  try {
    const slotMgr = global.pluginSlotManager;
    if (slotMgr) {
      const skillInjection = slotMgr.getSkillPromptInjection();
      if (skillInjection) system += skillInjection;
    }
  } catch (_) {
    /* non-fatal — skills are optional */
  }
  return system;
}

// Move per-turn dynamic blocks (date/user/model + state sections) to the END so
// the provider-cached static prefix stays byte-stable across turns.
function _relocateDynamicTail(system) {
  const _dynParts = [];
  // Move CURRENT DATE/TIME + USER + MODEL from top to end
  system = system.replace(/CURRENT DATE\/TIME: [^\n]+\nUSER: [^\n]+\nACTIVE MODEL: [^\n]+\n/, (m) => {
    _dynParts.push(m.trim());
    return "";
  });
  // Move per-turn dynamic sections to end
  var _movePats = [
    /## RELATIONSHIP STATE[\s\S]*?(?=\n## )/,
    /## EMOTIONAL STATE[\s\S]*?(?=\n## )/,
    /## DAILY LOG[\s\S]*?(?=\n## )/g,
    /## PROJECT STATE[\s\S]*?(?=\n## )/,
    /## ACTIVE MISSION[\s\S]*?(?=\n## )/,
    /## RECENT FILES[\s\S]*?(?=\n## )/,
  ];
  for (var pi = 0; pi < _movePats.length; pi++) {
    system = system.replace(_movePats[pi], (m) => {
      if (m?.trim()) _dynParts.push(m.trim());
      return "";
    });
  }
  if (_dynParts.length > 0) {
    system = system + "\n\n## DYNAMIC CONTEXT (changes per turn)\n" + _dynParts.join("\n\n");
  }
  return system;
}

// Freshness QGate directive — single source for both SDK and relay paths.
// [GapClose P0b G4 2026-12-01] MCP server instructions → system prompt (BOTH build
// paths: cold + cache-hit; appended AFTER staticPrefix computation so a server
// connecting mid-session is reflected without cache-key surgery). Bounded by
// mcp-manager's 2000-char/server capture cap; max 5 servers per call.
function _appendMcpServerInstructions(system) {
  try {
    const mgr = global.mcpManager;
    if (typeof mgr?.getServerInstructions !== "function") return system;
    const entries = mgr.getServerInstructions();
    if (!Array.isArray(entries) || entries.length === 0) return system;
    const lines = entries.slice(0, 5).map((e) => `- **${e.serverId}**: ${e.instructions}`);
    return system + `\n\n## 🔌 MCP SERVER GUIDANCE\n${lines.join("\n")}\n`;
  } catch (e) {
    // non-fatal — MCP guidance must never break prompt build; the drop is visible
    console.debug("[sp-builder] MCP guidance skipped:", e && e.message);
  }
  return system;
}

// [setup-ctx 2026-12-21] USER SETUP — per-turn live state (connected integrations,
// email accounts, calendar, MCP/skill counts). Appended AFTER the staticPrefix cut
// in BOTH paths so a connector added/removed mid-session is reflected next turn.
// Bounded ≤ 900 chars by the block itself; never throws.
function _appendSetupContext(system) {
  try {
    const block = buildSetupContext();
    if (!block) return system;
    if (system.includes("## ⚙️ USER SETUP")) return system; // idempotent
    return system + block;
  } catch (e) {
    // non-fatal — setup state must never break prompt build
    console.debug("[sp-builder] setup context skipped:", e && e.message);
  }
  return system;
}

// [usr-mainpath 2026-12-23] USER SITUATION — the registry blocks that until now
// only reached the FALLBACK personality prompt (chatroom/personality-prompt.js)
// and never the primary buildSystemPrompt path: who the user is, what we already
// did for them, where we already worked, what they already gave us, and what is
// already armed. Reuses the SAME single-owner getters — no new state, no new cache.
// Appended AFTER the staticPrefix cut in BOTH paths (per-turn, never cached).
// Fail-open per block: one broken source must never drop the other four.
function _appendSituationContext(system) {
  try {
    const usr = require("./user-situation-registry");
    const getters = [
      "getIdentity",
      "getActions",
      "getBrowserActivity",
      "getKnowledgeSituation",
      "getScheduleSituation",
    ];
    const parts = [];
    for (const name of getters) {
      if (typeof usr[name] !== "function") continue;
      try {
        const t = usr[name]();
        if (t && String(t).trim()) parts.push(String(t).trim());
      } catch (e) {
        console.debug("[sp-builder] situation part skipped:", name, (e && e.message) || e);
      }
    }
    if (!parts.length) return system;
    const sig = parts[0].split("\n")[0].slice(0, 48);
    if (sig && system.includes(sig)) return system; // idempotent
    return system + "\n\n" + parts.join("\n\n") + "\n";
  } catch (e) {
    console.debug("[sp-builder] situation context skipped:", (e && e.message) || e);
  }
  return system;
}

function _appendFreshnessDirective(system, currentMessage) {
  try {
    const _fgCtx = require("../../tools/freshness-gate.js");
    const _dir = _fgCtx.buildFreshnessDirective(currentMessage || "");
    if (_dir && !system.includes(_dir.trim().slice(0, 60))) {
      system = system + "\n\n" + _dir;
    }
  } catch (_fgErr) {
    /* non-fatal — gate must never break prompt build */
  }
  return system;
}

// [C265 P2 knife] re-export surface for context.js (test pins + agent.js unchanged)
// [W1110-A105] Pure helper: cut every per-turn tail off a composed system prompt.
// The pre-fix inline version sliced at indexOf("## QUERY-AWARE CONTEXT") ONLY, with
// no -1 branch: when that single marker was absent, indexOf() returned -1 and
// slice(0, -1) shaved exactly ONE CHARACTER off the end instead of meaning "no
// tail". Anything appended per turn therefore could end up inside the cached
// "static" prefix. indexOf() === -1 must map to "no cut", never to a 1-char shave.
// Cutting at the EARLIEST marker keeps this correct if the tail set grows later.
function _cutAtPerTurnTail(system) {
  // [cache-split unify 2026-12-21] SAME source of truth as the provider lane:
  // the DYNAMIC_HEADINGS regex (decoration-tolerant, earliest heading wins).
  // Pre-fix this knew only TWO hard-coded markers, so a per-turn block that
  // appears EARLIER than QUERY-AWARE CONTEXT (e.g. "## ⚡ MEMORY RECALL")
  // stayed inside the internal staticPrefix while the provider already split
  // there — the two lanes disagreed about where "static" ends.
  const src = String(system ?? "");
  const cutAt = earliestDynamicHeadingIndex(src);
  return (cutAt === -1 ? src : src.slice(0, cutAt)).trim();
}

module.exports = {
  buildSystemPrompt,
  _appendSituationContext,
  _cutStaticPrefix,
  _STATIC_TAIL_MARKERS,
  _cutAtPerTurnTail,
  _flushSystemPromptCache,
  _hdrSection,
  _relationshipSection,
  _emotionalSection,
  _projectSection,
  _missionSection,
  _dailySections,
  _recentFilesSection,
  _memoryRecallBlock, // [W1110-A106] shared per-query recall block
};
