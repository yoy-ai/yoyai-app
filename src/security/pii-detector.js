/**
 * pii-detector.js — Local PII / identification-risk detector (Tier 1, Part C)
 *
 * Adopted from OpenHuman's security/pii design (privacy epic #4256):
 *   - Detection is FULLY LOCAL: pure pattern + keyword matching.
 *     No network call, no async, no external model.
 *   - Recall over precision: over-flag rather than under-flag.
 *   - Scan-only: this module NEVER rewrites, blocks, or transmits content.
 *     It reports a risk level, a numeric score, and matched category counts.
 *     Matched text is intentionally NOT returned (the detector must not
 *     itself become a leak source).
 *
 * Usage:
 *   const { scan } = require("./pii-detector");
 *   const result = scan("patient John was diagnosed; SSN 123-45-6789");
 *   // → { level: "high", score: 45, categories: [{category:"NationalId",count:1}, ...] }
 */

"use strict";

// ============================================
// Types (as plain constants — CJS-friendly)
// ============================================

const RISK_LEVELS = ["none", "low", "medium", "high"];

/** Strong identifiers force High risk regardless of numeric score. */
const STRONG_CATEGORIES = new Set(["NationalId", "CreditCard", "Passport", "BankAccount"]);

/** Category weights — contribution to the numeric score (once per category). */
const CATEGORY_WEIGHTS = {
  Email: 8,
  NationalId: 20,
  CreditCard: 20,
  Passport: 20,
  BankAccount: 20,
  PhoneNumber: 6,
  IpAddress: 10,
  PostalAddress: 12,
  DateOfBirth: 12,
  Medical: 10,
  Legal: 10,
  Financial: 10,
  Family: 8,
};

/** Extra points per additional co-occurring category. */
const CO_OCCURRENCE_BONUS = 5;

// ============================================
// Validators (structural checks — kill false positives)
// ============================================

/** Luhn checksum for payment cards. Strips separators; requires 13–19 digits. */
function isLuhnValid(raw) {
  const digits = raw.replace(/[^0-9]/g, "");
  if (digits.length < 13 || digits.length > 19) return false;
  let sum = 0;
  let dbl = false;
  for (let i = digits.length - 1; i >= 0; i--) {
    let d = digits.charCodeAt(i) - 48;
    if (dbl) {
      d *= 2;
      if (d > 9) d -= 9;
    }
    sum += d;
    dbl = !dbl;
  }
  return sum % 10 === 0;
}

/** IPv4 octet range validation. */
function isIpv4(raw) {
  const parts = raw.split(".");
  if (parts.length !== 4) return false;
  return parts.every((p) => {
    if (!/^\d{1,3}$/.test(p)) return false;
    const n = parseInt(p, 10);
    return n >= 0 && n <= 255;
  });
}

// ============================================
// Rules
// ============================================

// ─────────────────────────────────────────────────────────────────────────────
// SECURITY NOTE (T2-BC wave-7, 2026-11-16) — 3 unsafe-regex reports below.
// These patterns DO scan attacker-reachable free text (chat/message content and
// file content), so they were assessed as exploitable-first, not waved through.
// Measured (node, best-of-3, adversarial inputs, 10k→160k chars, doubling):
//   CreditCard  /\b\d(?:[ -]?\d){12,18}\b/            0.01→0.14ms  x2.00 per doubling
//   PhoneNumber /\b(?:\+?1[-.\s]?)?\(?\d{3}\)?…/      0.02→0.30ms  x2.00 per doubling
//   IpAddress   /\b(?:\d{1,3}\.){3}\d{1,3}\b/           <0.01ms throughout
// x2.00 per doubling = linear, i.e. NO polynomial blow-up. The bound is structural,
// not luck: CreditCard's repetition is capped at 18 and its separator class [ -] is
// disjoint from \d, so every iteration consumes >=1 digit deterministically;
// PhoneNumber is fixed-width 3-3-4 with only single-char optional quantifiers;
// IpAddress has 3 mandatory literal dots and \d{1,3}, a constant branching factor.
// No rewrite was both rule-clean AND semantics-preserving (every narrowed variant —
// \s+→[ \t]+, hoisted \s+, reordered optional group — is still reported; narrowing
// quantifiers does not change the star-height verdict, 2026-11-16 00:32 lesson).
// Suppression is scoped to the exact lines. RE-MEASURE before removing any of them.
// ─────────────────────────────────────────────────────────────────────────────
const RULES = [
  // — Pattern rules (structural identifiers) —
  { category: "Email", rx: /\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/g, validator: null },
  // US SSN (3-2-4 with separator — distinct from phone 3-3-4 and 9-digit blobs)
  { category: "NationalId", rx: /\b\d{3}[-\s]\d{2}[-\s]\d{4}\b/g, validator: null },
  // HKID format: 1-2 letters + 6 digits + check digit in brackets (e.g. AB123456(7))
  { category: "NationalId", rx: /\b[A-Z]{1,2}\d{6}\([0-9A]\)(?=[\s.,;:)]|$)/g, validator: null },
  // Payment card: 13–19 digits with optional separators, Luhn-validated
  // eslint-disable-next-line security/detect-unsafe-regex -- repetition capped at 18, separator class disjoint from \d (SECURITY NOTE above)
  { category: "CreditCard", rx: /\b\d(?:[ -]?\d){12,18}\b/g, validator: isLuhnValid },
  // IBAN: 2-letter country + 2 check digits + 11–30 alnum
  { category: "BankAccount", rx: /\b[A-Z]{2}\d{2}[A-Z0-9]{11,30}\b/g, validator: null },
  // Passport-ish: "passport" keyword within 12 chars of an 6-9 alnum token
  { category: "Passport", rx: /\bpassport[\s:#-]{0,12}[A-Z0-9]{6,9}\b/gi, validator: null },
  // US-style phone (3-3-4 with separators)
  // eslint-disable-next-line security/detect-unsafe-regex -- fixed-width 3-3-4, single-char optionals only (SECURITY NOTE above)
  { category: "PhoneNumber", rx: /\b(?:\+?1[-.\s]?)?\(?\d{3}\)?[-.\s]\d{3}[-.\s]\d{4}\b/g, validator: null },
  // International E.164-ish
  { category: "PhoneNumber", rx: /\+\d(?:[\d\s-]{6,16}\d)/g, validator: null },
  // IPv4 (octet-validated)
  // eslint-disable-next-line security/detect-unsafe-regex -- 3 mandatory literal dots, constant branching (SECURITY NOTE above)
  { category: "IpAddress", rx: /\b(?:\d{1,3}\.){3}\d{1,3}\b/g, validator: isIpv4 },
  // Street / postal address
  {
    category: "PostalAddress",
    rx: /\b\d{1,6}\s+[A-Za-z0-9.'\- ]{2,40}?\b(?:street|st|avenue|ave|road|rd|boulevard|blvd|lane|ln|drive|dr|court|ct|way|place|pl|terrace|ter|circle|cir|highway|hwy)\b/gi,
    validator: null,
  },
  // — Keyword rules (topical context) —
  {
    category: "Medical",
    rx: /(?<![A-Za-z0-9])(?:diagnos\w*|patient|symptom\w*|prescription|medication|treatment\s+plan|medical\s+record|出院|診斷|病人|病歷|藥物|处方|病历)(?![A-Za-z0-9])/g,
    validator: null,
  },
  {
    category: "Legal",
    rx: /(?<![A-Za-z0-9])(?:lawsuit|attorney|defendant|plaintiff|court\s+case|legal\s+counsel|subpoena|訴訟|律師|被告|原告|案件)(?![A-Za-z0-9])/g,
    validator: null,
  },
  {
    category: "Financial",
    rx: /(?<![A-Za-z0-9])(?:bank\s+statement|salary|income\s+tax|mortgage|loan\s+application|credit\s+score|銀行|薪金|按揭|貸款|贷款|银行)(?![A-Za-z0-9])/g,
    validator: null,
  },
  {
    category: "Family",
    rx: /(?<![A-Za-z0-9])(?:my\s+(?:son|daughter|wife|husband|mother|father)|custody\s+agreement|我(?:嘅)?(?:仔|女|老婆|老公|阿媽|阿爸))(?![A-Za-z0-9])/g,
    validator: null,
  },
  // DOB: explicit date-of-birth context
  {
    category: "DateOfBirth",
    rx: /\b(?:dob|date\s+of\s+birth|born\s+on|出生日期|生日係)\s*[:：]?\s*\d{1,4}[-/年.]\d{1,2}[-/月.]\d{1,4}/gi,
    validator: null,
  },
];

// ============================================
// Scoring
// ============================================

function levelFromScore(score) {
  if (score === 0) return "none";
  if (score <= 19) return "low";
  if (score <= 44) return "medium";
  return "high";
}

/**
 * Scan content for identification risk. Pure, synchronous, offline.
 * @param {string} content
 * @returns {{level:string, score:number, categories:Array<{category:string,count:number}>}}
 */
function scan(content) {
  const counts = new Map();
  if (typeof content !== "string" || content.length === 0) {
    return { level: "none", score: 0, categories: [] };
  }

  for (const rule of RULES) {
    const rx = rule.rx;
    rx.lastIndex = 0; // global regexes are stateful — reset
    let m;
    while ((m = rx.exec(content)) !== null) {
      const candidate = m[0];
      if (rule.validator && !rule.validator(candidate)) continue;
      counts.set(rule.category, (counts.get(rule.category) || 0) + 1);
    }
  }

  let score = 0;
  let coOccurred = 0;
  for (const [category] of counts) {
    score += CATEGORY_WEIGHTS[category] || 5;
    if (coOccurred > 0) score += CO_OCCURRENCE_BONUS;
    coOccurred++;
  }

  let level = levelFromScore(score);
  const hasStrong = [...counts.keys()].some((c) => STRONG_CATEGORIES.has(c));
  if (hasStrong) level = "high";

  const categories = [...counts.entries()].map(([category, count]) => ({ category, count }));
  return { level, score, categories };
}

module.exports = { scan, isLuhnValid };
