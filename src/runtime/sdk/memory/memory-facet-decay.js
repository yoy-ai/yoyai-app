/**
 * Memory Facet Decay — Tier 2-2 (adapted from OpenHuman stability_detector.rs)
 *
 * Scores KNOWLEDGE.md auto-learned sections by recency so stale preferences
 * naturally fade and recent ones win the top-3 relevance slots.
 *
 * Formula (per OpenHuman):
 *   recency = exp(-Δdays / halfLife)
 *   score   = relevance × recencyBoost
 *
 * Half-life table (days):
 *   identity/veto facts   90  — core user traits change slowly
 *   tooling/goal facts    30
 *   style preferences     14  — tastes shift fast
 *   channel/format         7  — transient context
 *
 * Design constraints (Boss's zero-regression rule):
 *   - Pure function module: no fs, no state, no network.
 *   - Missing/invalid dates → neutral 1.0 (behaves exactly like today).
 *   - Score is a MULTIPLIER on existing relevance score, never a filter —
 *     old sections can still appear when strongly relevant, just ranked lower.
 *   - Sections never get deleted by this module.
 */

"use strict";

const DAY_MS = 86400 * 1000;

// Half-life in days per category keyword (mirrors OpenHuman FacetClass)
const HALF_LIFE_DAYS = {
  identity: 90,
  veto: 60,
  tooling: 30,
  goal: 30,
  style: 14,
  channel: 7,
};

const DEFAULT_HALF_LIFE_DAYS = 30;

// Keyword → category map (lowercase, EN + CJK). Order matters: first hit wins.
const CATEGORY_KEYWORDS = [
  ["identity", ["name is", "my name", "叫", "user is", "username", "i am", "我是", "叫做", "identity", "birthday", "生日", "nationality", "國籍", "国籍", "lives in", "住在", "based in", "timezone", "時區", "时区"]],
  ["veto", ["never", "don't ever", "don't ever", "stop doing", "must not", "forbidden", "唔好再", "不要再", "永遠唔", "永远不", "veto", "banned", "allergic", "過敏", "过敏", "must never"]],
  ["tooling", ["tool", "editor", "vscode", "terminal", "shell", "powershell", "workflow", "shortcut", "hotkey", "git", "docker", "api key", "plugin", "extension", "工具", "編輯器", "编辑器", "終端", "终端"]],
  ["goal", ["goal", "objective", "target", "launch", "deadline", "milestone", "kpis", "kpi", "roadmap", "目標", "目标", "計劃", "计划", "上市", "截止", "里程碑"]],
  ["style", ["prefer", "style", "tone", "likes", "favorite", "favourite", "格式", "format", "简短", "concise", "formal", "casual", "cantonese", "廣東話", "广东话", "中文", "english", "direct", "詳細", "detailed", "鍾意", "钟意", "喜歡", "喜欢", "tone of voice", "voice"]],
  ["channel", ["telegram", "whatsapp", "channel", "notification", "notify", "push", "email to", "sms", "channel preference", "頻道", "频道", "通知"]],
];

/** Parse "## Auto-Learned (2026-05-10)" style headers → epoch ms. Returns null when absent. */
function parseSectionDate(headerLine) {
  if (!headerLine || typeof headerLine !== "string") return null;
  const m = headerLine.match(/\((\d{4})-(\d{2})-(\d{2})\)/);
  if (!m) return null;
  const epoch = Date.UTC(+m[1], +m[2] - 1, +m[3]);
  return Number.isFinite(epoch) ? epoch : null;
}

/** Classify a section's facet category from its text (lowercased). */
function classifySection(sectionLower) {
  for (const [category, words] of CATEGORY_KEYWORDS) {
    for (const w of words) {
      if (sectionLower.includes(w)) return category;
    }
  }
  return null;
}

/**
 * Compute recency multiplier for one section.
 * @param {string} section — raw markdown section (starts with "## ...")
 * @param {number|null} nowEpoch — epoch ms (injectable for tests)
 * @returns {number} multiplier in (0, 1]; 1.0 when date unknown (neutral)
 */
function recencyMultiplier(section, nowEpoch) {
  const now = typeof nowEpoch === "number" ? nowEpoch : Date.now();
  // Defensive: a missing / non-string section must behave like an UNDATED section
  // (documented contract above: "Missing/invalid dates -> neutral 1.0").
  // Without this, section.indexOf() threw a TypeError and took down the whole
  // ranking pass for one malformed entry.
  if (typeof section !== "string") return 1.0;
  const headerEnd = section.indexOf("\n");
  const headerLine = headerEnd === -1 ? section : section.slice(0, headerEnd);
  const dateEpoch = parseSectionDate(headerLine);
  if (dateEpoch === null) return 1.0; // no date → neutral (legacy behavior)

  const ageDays = Math.max(0, (now - dateEpoch) / DAY_MS);
  const lower = section.toLowerCase();
  const category = classifySection(lower);
  const halfLife = category ? HALF_LIFE_DAYS[category] : DEFAULT_HALF_LIFE_DAYS;

  return Math.exp(-ageDays / halfLife);
}

/**
 * Rescore a scored-section list: score × recency.
 * Pure — returns a NEW array, does not mutate input.
 */
function applyDecay(scoredSections, nowEpoch) {
  if (!Array.isArray(scoredSections)) return [];
  return scoredSections.map((entry) => {
    const base = typeof entry.score === "number" ? entry.score : 0;
    const mult = recencyMultiplier(entry.section, nowEpoch);
    return { ...entry, score: base * mult, _decay: mult };
  });
}

module.exports = {


  parseSectionDate,
  classifySection,
  recencyMultiplier,
  applyDecay,
};
