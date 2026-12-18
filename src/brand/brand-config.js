/**
 * Dual-Brand Configuration — YOY (Global) / 您的AI (China)
 * =====================================================
 * Single source of truth for brand identity across the app.
 * Region detection order: explicit override > env var > app config > locale.
 *
 * Open-core note: this file is part of the OPEN shell (safe to publish).
 * Only the *identity* differs per market; all engine internals are shared.
 */

const path = require("path");
const fs = require("fs");

// ── Load optional local override (never shipped in OSS build) ──
function loadLocalOverride() {
  try {
    const p = path.join(__dirname, "brand-override.json");
    if (fs.existsSync(p)) return JSON.parse(fs.readFileSync(p, "utf8"));
  } catch (e) {
    // [W1110] visibility: malformed override previously vanished with zero
    // signal — one-line warning so operators fix the file instead of chasing
    // mysterious brand defaults. Still non-fatal: the override is opt-in.
    console.warn(`[brand-config] ignoring malformed brand-override.json: ${e && e.message}`);
  }
  return {};
}
const override = loadLocalOverride();

// ── Brand definitions ─────────────────────────────────────────
const BRANDS = {
  global: {
    id: "yoy",
    name: "YOY",
    fullName: "YOY AI",
    legal: "YOY AI Limited",
    product: "YOY AI AGENT",
    domain: "yoy.ai",
    url: "https://yoy.ai",
    tagline: "Your Personal AI, Always There",
  },
  china: {
    id: "nindeai",
    name: "您的AI",
    fullName: "您的AI",
    legal: "您的AI",
    product: "您的AI 智能助手",
    productEn: "NindeAI Agent",
    domain: "nindeai.cn",
    url: "https://nindeai.cn",
    tagline: "您的专属智能伙伴",
    // LLM routing: China market prefers domestic providers by default
    providerHints: {
      default: "zai",
      fallbacks: ["qwen", "openai"],
    },
    // Compliance copy (PIPL posture)
    compliance: "本地数据，云端大脑 — 数据不出境场景优先使用境内模型",
  },
};

// ── Region resolution ─────────────────────────────────────────
function resolveRegion(opts) {
  opts = opts || {};
  if (override.region) return override.region;
  if (process.env.YOY_REGION === "china") return "china";
  if (process.env.YOY_REGION === "global") return "global";
  if (opts.region) return opts.region === "china" ? "china" : "global";
  // Locale heuristic (renderer passes user UI language)
  if (opts.locale) {
    const l = String(opts.locale).toLowerCase();
    if (l === "zh-cn" || l === "zh" || l === "zh-hans" || l === "zh_sg" || l === "zh-sg") return "china";
  }
  // Default: global brand
  return "global";
}

// ── Main accessor ─────────────────────────────────────────────
function getBrand(opts) {
  const region = resolveRegion(opts);
  const base = region === "china" ? BRANDS.china : BRANDS.global;
  return Object.assign({}, base, { region });
}

module.exports = {
  BRANDS,
  resolveRegion,
  getBrand,
  // Convenience for system prompts: brand-aware identity line
  identityLine(opts) {
    const b = getBrand(opts);
    if (b.region === "china") {
      return `你是「${b.name}」（${b.productEn}），用户的个人桌面 AI 智能助手。`;
    }
    return `You are ${b.fullName}, a personal desktop AI Agent.`;
  },
};
