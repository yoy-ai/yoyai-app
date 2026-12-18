#!/usr/bin/env node

/**
 * YOY AI Model Registry - LOCKED SCHEMA (v1)
 * ============================================================================
 * SINGLE SOURCE OF TRUTH for the registry FORMAT.
 *
 * Every agent / human / automation that updates the OnlyTruth registry MUST
 * go through this module. It defines:
 *   1. The fixed vocabulary (categories, chatRole, costTier, costUnit, ...)
 *   2. Required fields per entity (provider + model)
 *   3. Cross-field invariants (what must be true together)
 *   4. Deterministic emoji derivation (so every update produces the SAME emoji)
 *   5. normalizeRegistry() - canonicalises aliases/legacy field names
 *   6. validateRegistry()  - returns errors + warnings + stats
 *
 * Consumers (all read the same shape):
 *   - API Key tab        -> uiPlacement.mainApiSelectable + categories.chat
 *   - Capabilities tab   -> uiPlacement.{imageGen,videoGen,musicGen,tts,stt,vision}Selectable
 *   - Internal services  -> capabilities.visionChat / costTier / costIn (cheapest same-provider)
 *   - Specialist router  -> capabilities.* + categories.*
 *
 * UPDATE PLAYBOOK: see src/ai/REGISTRY-SCHEMA.md
 * Any registry failing validateRegistry() MUST NOT be published.
 * ============================================================================
 */

const SCHEMA_VERSION = 1;

// -- Fixed vocabulary --------------------------------------------------------
const CATEGORIES = [
  "chat", // main LLM chat model
  "vision", // vision-capable chat model
  "specialized", // legacy / secondary chat model (mirrors chatRole==='specialized')
  "image_generation",
  "video_generation",
  "music_generation",
  "tts",
  "stt",
  "embedding",
  "web_search",
  "moderation",
];

// Legacy/alias spellings seen in older registry revisions -> canonical
const CATEGORY_ALIASES = {
  image: "image_generation",
  "image-gen": "image_generation",
  imagegen: "image_generation",
  "video-gen": "video_generation",
  videogen: "video_generation",
  "audio-gen": "music_generation",
  audio_gen: "music_generation",
  "music-gen": "music_generation",
  "web-search": "web_search",
  search: "web_search",
  reasoning: "chat",
  llm: "chat",
  text: "chat",
  asr: "stt",
  transcription: "stt",
  speech: "tts",
};

const CHAT_ROLES = ["primary", "secondary", "specialized", "not-chat"];
const COST_TIERS = ["$", "$$", "$$$", "$$$$", "$$$$$"];
const COST_UNITS = ["per_1m_tokens", "per_image", "per_second", "per_minute", "per_1k_chars", "free", "unknown"];

const UI_PLACEMENT_KEYS = [
  "mainApiSelectable",
  "imageGenSelectable",
  "videoGenSelectable",
  "musicGenSelectable",
  "ttsSelectable",
  "sttSelectable",
  "visionSelectable",
  "capabilitiesSelectable",
];

const CAPABILITY_KEYS = [
  "textIn",
  "imageIn",
  "pdfIn",
  "audioIn",
  "videoIn",
  "toolCalling",
  "imageGeneration",
  "videoGeneration",
  "musicGeneration",
  "textToImage",
  "imageToImage",
  "inpainting",
  "imageOut",
  "textToVideo",
  "imageToVideo",
  "videoToVideo",
  "textToMusic",
  "musicOut",
  "textToSpeech",
  "speechToText",
  "audioOut",
  "reasoning",
  "writing",
  "coding",
  "visionChat",
  "webSearch",
  "structuredOutput",
  "jsonMode",
  "streaming",
  "batchApi",
  "multilingual",
  "videoOut",
  "audioSync",
  "voiceCloning",
];

const RISK_FLAGS = [
  "retiring",
  "deprecated",
  "preview",
  "experimental",
  "restricted",
  "quota-limited",
  "china-only",
  "non-existent",
  "unverified",
  "legacy",
  "beta",
  "rate-limited",
  // Billing/access-model descriptors already present in the registry data and shipped to
  // clients (Fay 2026-12-13): 9 LIVE web-search models carry "per-call-billing" and the
  // reseller/per-image/per-second variants are used by live models too. normalizeRiskFlags()
  // does not filter against this list, so these were published while undeclared — the
  // vocabulary is completed here so the two sides of the contract agree. None of these are
  // TERMINAL_RISK_FLAGS, so declaring them can never hide, grey out or reorder a model.
  "per-call-billing",
  "per-image-billing",
  "per-second-billing",
  "reseller-only",
];

// D41-F001 (2026-10-14): TERMINAL risk flags mean the model is DEAD and must never
// be user-selectable. SCHEMA.md §9 mandates "retirement => hidden:true"; RISK_FLAGS
// already lists 'non-existent'. Without this rule the locked publish gate accepted a
// visible (selectable) model flagged dead, so a weekly cloud push could introduce a
// visible-but-dead model into every user's dropdown and still print PASS.
// NOTE: 'retiring' is deliberately NOT terminal — the model still operates until its
// retirement date, so it stays selectable (greyed out by the UI, not hidden).
const TERMINAL_RISK_FLAGS = ["non-existent", "deprecated"];

const PROVIDER_REQUIRED = ["name", "baseUrl", "auth", "website", "docsUrl", "pricingUrl", "models"];
const PROVIDER_AUTH = ["bearer", "api-key", "x-api-key", "query", "oauth", "none", "aws-sigv4"];
const MODEL_REQUIRED = ["label", "categories", "chatRole", "uiPlacement"];

// Extra fields required on every model that is NOT hidden (user-visible).
const VISIBLE_MODEL_REQUIRED = ["family", "costUnit", "capabilities", "strengths", "advice", "riskFlags", "emoji"];

// Legacy underscore-prefixed field names -> canonical (v1 rename table)
const FIELD_RENAMES = {
  _hiddenReason: "hiddenReason",
  _hiddenAt: "hiddenAt",
  _addedAt: "addedAt",
  _renamedFrom: "renamedFrom",
  _note: "note",
  released: "releaseDate",
  sourceUrl: "source",
};

// Alias tables: legacy key spellings -> canonical vocabulary
const CAPABILITY_ALIASES = { toolUse: "toolCalling", imageGen: "imageGeneration", vision: "visionChat" };
const RISK_ALIASES = { "watch-rate-limits": "rate-limited", "rate-limit": "rate-limited" };

function normalizeCapabilities(caps) {
  const out = {};
  for (const k of Object.keys(caps || {})) {
    const key = CAPABILITY_ALIASES[k] || k;
    if (CAPABILITY_KEYS.indexOf(key) === -1) {
      out[k] = !!caps[k];
      continue;
    }
    out[key] = out[key] === true ? true : !!caps[k];
  }
  return out;
}

function normalizeRiskFlags(flags) {
  const out = [];
  for (const f of Array.isArray(flags) ? flags : []) {
    if (f === "specialized") continue;
    let key = RISK_ALIASES[f] || f;
    if (typeof key === "string" && key.indexOf("deprecated-") === 0) key = "deprecated";
    if (out.indexOf(key) === -1) out.push(key);
  }
  return out;
}

// -- Deterministic emoji rule -------------------------------------------------
// Priority order is FIXED. Never hand-pick an emoji - run deriveEmoji().
const EMOJI_BY_CATEGORY = {
  image_generation: "\uD83C\uDFA8", // art palette
  video_generation: "\uD83C\uDFAC", // clapper
  music_generation: "\uD83C\uDFB5", // music note
  tts: "\uD83D\uDDE3", // speaking head
  stt: "\uD83C\uDFA7", // headphones
  embedding: "\uD83E\uDDEC", // dna
  moderation: "\uD83D\uDEE1", // shield
  web_search: "\uD83D\uDD0E", // magnifier
};
const EMOJI_SPECIALIZED = "\uD83D\uDCE6"; // package (legacy/secondary)
const EMOJI_REASONING = "\uD83E\uDDE0"; // brain (frontier reasoning)
const EMOJI_VISION = "\uD83D\uDC41"; // eye
const EMOJI_FAST = "\u26A1"; // lightning (fast / cheap)
const EMOJI_CHAT = "\uD83D\uDCAC"; // speech balloon

// Single owner: the glyph table owns the priority ORDER too — every category a
// glyph is declared for is a real rung, in table order.
// [A-registry emoji-derived 2026-12-13] web_search used to be filtered OUT of
// this order, which made its declared magnifier UNREACHABLE: deriveEmoji() could
// only ever return EMOJI_CHAT for a search model, so the only way to give a
// search model a meaningful glyph was to hand-pick one - and the validator then
// flagged all 10 of them forever ("emoji must be derived"). web_search is the
// LAST rung, so a model that also generates images/video keeps its category
// glyph; only pure search models now derive the magnifier.
const EMOJI_PRIORITY = Object.keys(EMOJI_BY_CATEGORY);
function deriveEmoji(m) {
  const cats = Array.isArray(m.categories) ? m.categories : [];
  for (const c of EMOJI_PRIORITY) {
    if (cats.includes(c)) return EMOJI_BY_CATEGORY[c];
  }
  if (m.chatRole === "specialized") return EMOJI_SPECIALIZED;
  const caps = m.capabilities || {};
  const tier = m.costTier;
  if (caps.reasoning && (tier === "$$$$" || tier === "$$$$$")) return EMOJI_REASONING;
  if (caps.visionChat || cats.includes("vision")) return EMOJI_VISION;
  if (tier === "$" || tier === "$$") return EMOJI_FAST;
  return EMOJI_CHAT;
}

// -- Price formatting (shared by every consumer) ------------------------------
function formatPrice(m) {
  const unit = m.costUnit || "per_1m_tokens";
  const cin = typeof m.costIn === "number" ? m.costIn : null;
  const cout = typeof m.costOut === "number" ? m.costOut : null;
  if (unit === "free") return "Free";
  if (cin === null && cout === null) return "n/a";
  const fmt = (n) => (n === 0 ? "$0" : "$" + n);
  switch (unit) {
    case "per_image":
      return fmt(cin) + "/image";
    case "per_second":
      return fmt(cin) + "/s";
    case "per_minute":
      return fmt(cin) + "/min";
    case "per_1k_chars":
      return fmt(cin) + "/1K chars";
    default:
      return fmt(cin) + " in / " + fmt(cout) + " out";
  }
}

// -- Normalisation -----------------------------------------------------------
function canonicalCategory(c) {
  if (typeof c !== "string") return null;
  const k = c.trim().toLowerCase();
  if (CATEGORIES.includes(k)) return k;
  return CATEGORY_ALIASES[k] || null;
}

// Single owner: one category drives one surface flag (was 5 hand-copied rows).
const UI_FLAG_BY_CATEGORY = [
  ["imageGenSelectable", "image_generation"],
  ["videoGenSelectable", "video_generation"],
  ["musicGenSelectable", "music_generation"],
  ["ttsSelectable", "tts"],
  ["sttSelectable", "stt"],
];
function normalizeUiPlacement(up, cats, caps) {
  const out = {};
  const c = Array.isArray(cats) ? cats : [];
  const p = caps || {};
  const src = up || {};
  for (const k of UI_PLACEMENT_KEYS) {
    if (src[k] !== undefined) out[k] = !!src[k];
  }
  // Derive any missing surface flag from the data so an update can never "forget" one.
  if (out.mainApiSelectable === undefined) out.mainApiSelectable = c.includes("chat") && !c.includes("specialized");
  for (const [flag, cat] of UI_FLAG_BY_CATEGORY) if (out[flag] === undefined) out[flag] = c.includes(cat);
  if (out.visionSelectable === undefined) out.visionSelectable = !!(p.visionChat || c.includes("vision"));
  // T2-BJ invariant repair (D41-F001 precedent): an explicit visionSelectable=true
  // contradicted by capabilities.visionChat=false with no "vision" category is a
  // badge-lie — flip it so a bad cloud feed can never ship a selectable no-vision
  // model. Absent capability data is NOT proof: only an explicit false flips.
  if (out.visionSelectable === true && p.visionChat === false && !c.includes("vision")) {
    out.visionSelectable = false;
  }
  return out;
}

/**
 * Canonicalise one model entry (returns a new object).
 * Applies field renames, category aliases, defaults and emoji.
 * Does NOT invent facts (no fake lastVerified / source / pricing).
 */
function _applyFieldRenames(out) {
  for (const [oldK, newK] of Object.entries(FIELD_RENAMES)) {
    if (out[oldK] !== undefined) {
      if (out[newK] === undefined) out[newK] = out[oldK];
      delete out[oldK];
    }
  }
}

function _canonicalizeCategories(out) {
  const cats = (Array.isArray(out.categories) ? out.categories : []).map(canonicalCategory).filter(Boolean);
  out.categories = Array.from(new Set(cats));
}

function _applyChatRoleInvariants(out) {
  // chatRole must always agree with categories (schema invariant):
  // 'specialized' category => specialized role; plain chat => primary when unset/not-chat.
  if (out.categories.indexOf("specialized") !== -1) out.chatRole = "specialized";
  else if (out.categories.indexOf("chat") !== -1 && (out.chatRole === "not-chat" || out.chatRole === undefined))
    out.chatRole = "primary";
}

function _defaultChatRole(cats) {
  return cats.includes("chat") ? "primary" : cats.includes("specialized") ? "specialized" : "not-chat";
}

function _defaultCostUnit(cats) {
  if (cats.includes("image_generation")) return "per_image";
  if (cats.includes("video_generation")) return "per_second";
  return "per_1m_tokens";
}

function _enforceTerminalRiskHidden(out) {
  // D41-F001: a terminally-flagged model is dead — force it hidden so the normalizer
  // self-repairs a bad cloud feed instead of shipping a selectable dead model.
  const _terminal = Array.isArray(out.riskFlags)
    ? out.riskFlags.filter((f) => TERMINAL_RISK_FLAGS.indexOf(f) !== -1)
    : [];
  if (_terminal.length && out.hidden !== true) {
    out.hidden = true;
    if (!out.hiddenReason) out.hiddenReason = "terminal risk flag: " + _terminal.join(",");
  }
}

function normalizeModel(id, m) {
  const out = Object.assign({}, m);
  _applyFieldRenames(out);
  _canonicalizeCategories(out);
  _applyChatRoleInvariants(out);
  if (out.visible === false && out.hidden !== true) out.hidden = true;
  delete out.visible;
  if (out.chatRole === undefined) out.chatRole = _defaultChatRole(out.categories);
  if (out.costUnit === undefined) out.costUnit = _defaultCostUnit(out.categories);
  if (out.capabilities) out.capabilities = normalizeCapabilities(out.capabilities);
  if (out.riskFlags) out.riskFlags = normalizeRiskFlags(out.riskFlags);
  _enforceTerminalRiskHidden(out);
  out.uiPlacement = normalizeUiPlacement(out.uiPlacement, out.categories, out.capabilities);
  if (out.hidden === true) out.uiPlacement.mainApiSelectable = false;
  out.emoji = deriveEmoji(out);

  const ORDER = [
    "label",
    "emoji",
    "family",
    "categories",
    "chatRole",
    "uiPlacement",
    "costTier",
    "costIn",
    "costOut",
    "costUnit",
    "contextWindow",
    "maxOutput",
    "capabilities",
    "strengths",
    "advice",
    "riskFlags",
    "lastVerified",
    "source",
    "releaseDate",
    "apiName",
    "endpoint",
    "description",
    "note",
    "hidden",
    "hiddenReason",
    "hiddenAt",
    "addedAt",
    "renamedFrom",
    "supersededBy",
  ];
  const ordered = {};
  for (const k of ORDER) if (out[k] !== undefined) ordered[k] = out[k];
  for (const k of Object.keys(out)) if (ordered[k] === undefined) ordered[k] = out[k];
  return ordered;
}

function normalizeProvider(pid, prov) {
  const out = Object.assign({}, prov);
  const models = {};
  for (const [id, m] of Object.entries(prov.models || {})) models[id] = normalizeModel(id, m);
  out.models = models;
  return out;
}

function normalizeRegistry(registry) {
  const out = JSON.parse(JSON.stringify(registry));
  const providers = {};
  for (const [pid, prov] of Object.entries(registry.providers || {})) {
    providers[pid] = normalizeProvider(pid, prov);
  }
  out.providers = providers;
  out._meta = Object.assign({}, out._meta);
  out._meta.schemaVersion = SCHEMA_VERSION;
  out._meta.updatedAt = new Date().toISOString();
  return out;
}

// -- Validation --------------------------------------------------------------
const isNonEmptyString = (v) => typeof v === "string" && v.trim().length > 0;
const isHttps = (v) => isNonEmptyString(v) && v.indexOf("https://") === 0;
const isNumber = (v) => typeof v === "number" && Number.isFinite(v);

// ── Validator family (extracted AME C630, Lane 3 ai+memory) ─────────────────
// The v1 registry validator now lives in ./registry-schema/validator (split
// verbatim, band L400-597, sha256 cd96c7f2025a613f…). The 17 module-scope
// values the band referenced are injected explicitly below; validateRegistry
// is re-exported unchanged so consumers (registry-auto-updater, gate tests)
// see the identical shape.
const validatorFamily = require("./registry-schema/validator");
validatorFamily.__inject({
  SCHEMA_VERSION,
  CATEGORIES,
  CHAT_ROLES,
  COST_TIERS,
  COST_UNITS,
  UI_PLACEMENT_KEYS,
  CAPABILITY_KEYS,
  RISK_FLAGS,
  TERMINAL_RISK_FLAGS,
  PROVIDER_REQUIRED,
  PROVIDER_AUTH,
  MODEL_REQUIRED,
  VISIBLE_MODEL_REQUIRED,
  isNonEmptyString,
  isHttps,
  isNumber,
  deriveEmoji,
});
const { validateRegistry } = validatorFamily;

module.exports = {
  SCHEMA_VERSION,
  CATEGORIES,

  CHAT_ROLES,
  COST_TIERS,
  COST_UNITS,
  UI_PLACEMENT_KEYS,
  CAPABILITY_KEYS,
  RISK_FLAGS,

  PROVIDER_AUTH,

  VISIBLE_MODEL_REQUIRED,

  EMOJI_BY_CATEGORY,
  deriveEmoji,
  formatPrice,

  normalizeModel,
  normalizeProvider,
  normalizeRegistry,
  validateRegistry,
};
