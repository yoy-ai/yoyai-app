"use strict";
/**
 * User Situation Schema (USAP) — the ONE machine-readable contract.
 *
 * WHY [Boss directive 2026-12-24 — "有冇一個好整齊嘅 format / 好似 schema 咁"]:
 * the registry (user-situation-registry.js) had 12 getters and ONE write path,
 * but the contract lived only in the source code. Every new section meant
 * reading 521 lines to learn what exists, what its caps are, and what a valid
 * write looks like. Two readers could disagree and nobody would notice.
 *
 * This module is the declaration: sections (source · fields · caps), the write
 * contract, and the ledger bounds. Numbers are IMPORTED from the live modules
 * so the schema can never drift from the implementation.
 *
 * PURE: no disk reads, no caching, no side effects. Callers: prompt builders,
 * docs, tests — and any LLM that needs to know what the registry offers.
 */

const registry = require("./user-situation-registry");
const actions = require("./situation-actions");

const USAP_SCHEMA_VERSION = 1;

/**
 * The write side — situation_record tool → situation-actions.record().
 */
const WRITE_CONTRACT = {
  tool: "situation_record",
  entry: "situation-actions.record()",
  fields: {
    summary: {
      type: "string",
      required: true,
      maxLength: actions.MAX_SUMMARY,
      note: "One line: what you did (e.g. 'configured SMTP app password')",
    },
    site: { type: "string", required: false, maxLength: 120, note: "Site or app (e.g. liteco.com.au)" },
    account: {
      type: "string",
      required: false,
      maxLength: 120,
      note: "Account used (email/username) — NEVER a password",
    },
    outcome: { type: "string", required: false, enum: ["ok", "partial", "failed"], default: "ok" },
    type: { type: "string", required: false, default: "action", maxLength: 40 },
    ttlDays: { type: "number", required: false, default: actions.TTL_DAYS },
  },
  ledger: {
    file: actions.FILE_NAME,
    ttlDays: actions.TTL_DAYS,
    maxEntries: actions.MAX_ENTRIES,
    maxSummary: actions.MAX_SUMMARY,
    maxRendered: actions.MAX_RENDERED,
    dedupe: "same (type|site|summary) coalesces — count++, lastSeen refreshed",
  },
};

/**
 * The read side — one entry per getter the registry exports.
 * `fields` describes what the block contains; `maxItems` is the hard cap.
 */
const SECTIONS = [
  {
    key: "identity",
    getter: "getIdentity",
    source: "identity-core / config",
    fields: ["name", "addressAs", "timezone"],
    maxItems: null,
  },
  {
    key: "profile",
    getter: "getProfile",
    source: "config.personality + config.userProfile",
    fields: ["location", "businesses", "timezone", "email"],
    maxItems: null,
  },
  {
    key: "language",
    getter: "getLanguage",
    source: "config.personality",
    fields: ["langPrimary", "langSecondary", "langMode", "writingStyle"],
    maxItems: null,
  },
  {
    key: "knownAccess",
    getter: "getKnownAccess",
    source: "credential vault (masked)",
    fields: ["site", "account", "masked-secret-hint"],
    maxItems: registry.KNOWN_ACCESS_MAX_ITEMS,
    ttlMs: registry.KNOWN_ACCESS_TTL_MS,
  },
  {
    key: "apps",
    getter: "getApps",
    source: "installed-apps scan",
    fields: ["app names"],
    maxItems: registry.APPS_MAX_SHOWN,
  },
  {
    key: "actions",
    getter: "getActions",
    source: "situation-actions ledger (user-situation-actions.json)",
    fields: ["type", "site", "account", "summary", "outcome", "count", "lastSeen"],
    maxItems: actions.MAX_RENDERED,
    ttlMs: actions.TTL_DAYS * 86400000,
  },
  {
    key: "browserActivity",
    getter: "getBrowserActivity",
    source: "browser session history",
    fields: ["site", "account", "state", "ago"],
    maxItems: null,
  },
  {
    key: "email",
    getter: "getEmailSituation",
    source: "email memory open-items",
    fields: ["address", "subject/thread", "ask"],
    maxItems: registry.EMAIL_SITUATION_MAX_ITEMS,
  },
  {
    key: "calendar",
    getter: "getCalendarSituation",
    source: "calendar connector (ICS / provider)",
    fields: ["title", "start", "location"],
    maxItems: registry.CALENDAR_SITUATION_MAX_ITEMS,
  },
  {
    key: "drive",
    getter: "getDriveSituation",
    source: "drive awareness (src/drive)",
    fields: ["file name", "type", "modified"],
    maxItems: registry.DRIVE_SITUATION_MAX_ITEMS,
  },
  {
    key: "knowledge",
    getter: "getKnowledgeSituation",
    source: "knowledge base index",
    fields: ["file name", "type", "topic"],
    maxItems: registry.KNOWLEDGE_SITUATION_MAX_ITEMS,
  },
  {
    key: "schedule",
    getter: "getScheduleSituation",
    source: "task scheduler (pending jobs)",
    fields: ["task", "when"],
    maxItems: registry.SCHEDULE_SITUATION_MAX_ITEMS,
  },
];

/** Section by key (or null). */
function getSection(key) {
  return SECTIONS.find((s) => s.key === key) || null;
}

/**
 * Validate a situation_record input against WRITE_CONTRACT.
 * @returns {{ok: boolean, errors: string[]}}
 */
function validateWriteInput(input) {
  const errors = [];
  const a = input && typeof input === "object" ? input : {};
  const summary = typeof a.summary === "string" ? a.summary.trim() : "";
  if (!summary) errors.push("summary is required (one line: what you did)");
  if (summary && summary.length > actions.MAX_SUMMARY) {
    errors.push("summary longer than MAX_SUMMARY (" + actions.MAX_SUMMARY + ")");
  }
  const allowed = WRITE_CONTRACT.fields.outcome.enum;
  if (a.outcome !== undefined && a.outcome !== null && a.outcome !== "" && !allowed.includes(a.outcome)) {
    errors.push("outcome must be one of: " + allowed.join(", "));
  }
  return { ok: errors.length === 0, errors };
}

/**
 * Compact human/LLM-readable rendering of the whole schema.
 */
function describe() {
  const lines = [];
  lines.push("# USER SITUATION SCHEMA (USAP) v" + USAP_SCHEMA_VERSION);
  lines.push(
    "READ: " +
      SECTIONS.length +
      ' sections — the registry is the one place that answers "what do we know about this user right now".',
  );
  for (const s of SECTIONS) {
    const cap = s.maxItems ? " · cap " + s.maxItems : "";
    const ttl = s.ttlMs ? " · ttl " + Math.round(s.ttlMs / 86400000) + "d" : "";
    lines.push("  • " + s.key + " — " + s.getter + "() ← " + s.source + " [" + s.fields.join(", ") + "]" + cap + ttl);
  }
  lines.push("WRITE: " + WRITE_CONTRACT.tool + " → " + WRITE_CONTRACT.entry);
  lines.push(
    "  fields: " +
      Object.keys(WRITE_CONTRACT.fields)
        .map((k) => k + (WRITE_CONTRACT.fields[k].required ? "*" : ""))
        .join(", ") +
      " (* = required)",
  );
  lines.push(
    "  ledger: " +
      WRITE_CONTRACT.ledger.file +
      " · ttl " +
      WRITE_CONTRACT.ledger.ttlDays +
      "d · max " +
      WRITE_CONTRACT.ledger.maxEntries +
      " entries · render " +
      WRITE_CONTRACT.ledger.maxRendered +
      " · " +
      WRITE_CONTRACT.ledger.dedupe,
  );
  return lines.join("\n");
}

module.exports = {
  USAP_SCHEMA_VERSION,
  SECTIONS,
  WRITE_CONTRACT,
  getSection,
  validateWriteInput,
  describe,
};
