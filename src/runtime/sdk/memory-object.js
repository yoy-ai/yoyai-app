"use strict";
/**
 * memory-object.js — V6 P4: structured memory objects.
 *
 * WHY THIS EXISTS
 *   Plain truncation ("keep the first 500 chars") throws away the sentence that
 *   mattered and keeps the greetings. A structured object separates what a
 *   segment of conversation is FOR — its goal, the decisions taken, the hard
 *   facts (numbers, ids, dates), the files touched, what finished, what is
 *   still open — and then renders that ONE object at any size:
 *
 *     renderSegment(obj, "tiny")  -> ~500 chars  (topic index card)
 *     renderSegment(obj, "mid")   -> ~1,400 chars (summary)
 *     renderSegment(obj, "full")  -> ~4,000 chars (condensed)
 *
 *   The same object therefore serves a 128K window and a 1M window: the window
 *   only decides WHICH size gets rendered, never WHAT was remembered.
 *
 * NO LLM IS CALLED HERE. Every rule is deterministic and local, so compression
 * cost stays zero and the output is reproducible (same input => same object).
 */

const SIZES = {
  tiny: { budget: 520, maxDecisions: 2, maxFacts: 3, maxFiles: 2, maxOpen: 2, maxEntities: 4, maxStatus: 1 },
  mid: { budget: 1500, maxDecisions: 4, maxFacts: 6, maxFiles: 4, maxOpen: 3, maxEntities: 6, maxStatus: 3 },
  full: { budget: 4200, maxDecisions: 8, maxFacts: 12, maxFiles: 8, maxOpen: 6, maxEntities: 10, maxStatus: 6 },
};

// ── SECURITY NOTE (T2-BC ReDoS wave-3, Grace debt beat 2026-11-16) ──────────
// security/detect-unsafe-regex flags 4 patterns in the RE table below. All
// four are BOUNDED per debt spec option (b) (#3109/#3112/#3114
// documented-suppression precedent) — structurally unambiguous, NOT dead:
//   • money  /(?:AUD|HKD|USD|A\$|HK\$|\$)\s?\d[\d,]*(?:\.\d+)?\s?(?:k|K|萬|m|M)?/g
//       alternation is anchored to a literal currency token; \d[\d,]* is a
//       single sequential quantifier (not nested), so a failing match
//       backtracks linearly, never exponentially.
//   • abn    /\bABN\s?\d[\d\s]{8,14}/gi
//       repetition is explicitly capped at {8,14} — strictly bounded.
//   • longNum /\b\d{4,}\b/g
//       one bounded-start quantifier over a single char class + word
//       boundary; backtracks one digit at a time, linear in the digit run.
//   • file   /(?:[\w.-]+\/)*[\w.-]+\.(?:js|...)/g
//       star height 2, but the repetition separator "/" is DISJOINT from the
//       inner class [\w.-], so each iteration must consume a literal slash:
//       no ambiguous split exists, hence no catastrophic backtracking.
// CONSUMER BOUND: every consumer calls collect(pattern, text, out, 40) at
// L95-L100 — matches are capped at 40 per pattern regardless of input size.
// INPUT PROVENANCE: `text` is conversation-history row content assembled by
// buildSegments() (sole production caller: history-projection.js L500), never
// raw attacker-controlled network payload.
// NOT touched here: the two contextual /i predicates (decision/open/status)
// are unanchored .test() calls on short sentence fragments and were not
// flagged; they are out of scope for this suppression.
/* eslint-disable security/detect-unsafe-regex -- 4 RE entries justified in SECURITY NOTE above (T2-BC wave-3) */
// ── extraction patterns (bilingual: Cantonese/Chinese + English) ────────────
const RE = {
  money: /(?:AUD|HKD|USD|A\$|HK\$|\$)\s?\d[\d,]*(?:\.\d+)?\s?(?:k|K|萬|m|M)?/g,
  abn: /\bABN\s?\d[\d\s]{8,14}/gi,
  longNum: /\b\d{4,}\b/g,
  date: /\b\d{1,2}[-/.]\d{1,2}(?:[-/.]\d{2,4})?\b/g,
  cnDate: /\d{1,2}\s*月\s*\d{1,2}\s*日?/g,
  // capture the whole path segment ("src/tools/abn.js"), not just the basename
  file: /(?:[\w.-]+\/)*[\w.-]+\.(?:js|mjs|cjs|ts|tsx|py|md|docx|xlsx|json|jsonl|html|css|sh|png|jpg|jpeg|svg|pdf)\b/g,
  path: /(?:~\/|\/Users\/|\/src\/|\/etc\/)[\w./@-]{3,}/g,
  decision: /(決定|拍板|採用|改用|唔用|唔要|取消|批准|decision|decided|we(?:'| a)re going with|approved?|instead of)/i,
  open: /(TODO|FIXME|未做|要做|下一步|待辦|待處理|跟進|未完工|pending|next step|still need|remaining)/i,
  status:
    /(完成|搞掂|搞定|修好|通過|已推|已合併|deployed|shipped|pushed|merged|passed|green|failed|失敗|blocked|阻塞|rolled back|reverted)/i,
  entity: /\b(?:[A-Z][a-zA-Z0-9]{2,}(?:\s[A-Z][a-zA-Z0-9]{2,})?)\b/g,
};
/* eslint-enable security/detect-unsafe-regex */

/** Split into sentences without breaking CJK punctuation. */
function sentences(text) {
  return String(text || "")
    .split(/(?<=[。！？；\n])|(?<=[.!?])\s+/)
    .map((s) => s.trim())
    .filter(Boolean);
}

function uniqPush(arr, v, cap) {
  const s = String(v || "").trim();
  if (!s) return;
  if (arr.length >= cap) return;
  if (arr.some((x) => x.toLowerCase() === s.toLowerCase())) return;
  arr.push(s);
}

function collect(re, text, out, cap = 40) {
  re.lastIndex = 0;
  let m;
  while ((m = re.exec(text))) {
    uniqPush(out, m[0].replace(/\s+/g, " ").trim(), cap);
    if (m.index === re.lastIndex) re.lastIndex++;
  }
}

/**
 * Build one structured object from a slice of archive records.
 * @param {Array} records - archive records ({role, ts, text})
 * @param {object} [opts] {topicId}
 */
function buildSegment(records, opts = {}) {
  const rows = Array.isArray(records) ? records.filter(Boolean) : [];
  const topicId = opts.topicId ? String(opts.topicId) : "";
  const tsFrom = rows.length ? rows[0].ts : 0;
  const tsTo = rows.length ? rows[rows.length - 1].ts : 0;

  const decisions = [];
  const facts = [];
  const files = [];
  const status = [];
  const open = [];
  const entities = [];
  let goal = "";

  for (const r of rows) {
    const text = String((r && (r.text || r.content)) || "");
    if (!text) continue;

    // hard facts first — numbers are what a summary must never lose
    collect(RE.money, text, facts, 40);
    collect(RE.abn, text, facts, 40);
    collect(RE.date, text, facts, 40);
    collect(RE.cnDate, text, facts, 40);
    collect(RE.longNum, text, facts, 40);
    collect(RE.file, text, files, 40);
    collect(RE.path, text, files, 40);

    for (const s of sentences(text)) {
      if (RE.decision.test(s)) uniqPush(decisions, s, 40);
      else if (RE.open.test(s)) uniqPush(open, s, 40);
      else if (RE.status.test(s)) uniqPush(status, s, 40);
    }

    if (r.role === "user" && !goal) {
      // The first user turn of a segment is the closest thing to its purpose.
      const first = sentences(text)[0] || "";
      if (first && first.length >= 6) goal = first.slice(0, 200);
    }

    collect(RE.entity, text, entities, 40);
  }

  // a bare basename is redundant once the full path was captured
  const filesOut = files.filter((f) => !files.some((g) => g !== f && g.endsWith("/" + f)));

  return {
    topicId,
    tsFrom,
    tsTo,
    records: rows.length,
    users: rows.filter((r) => r.role === "user").length,
    assistants: rows.filter((r) => r.role === "assistant").length,
    goal,
    decisions,
    facts: facts.filter((f) => !files.includes(f)),
    files: filesOut,
    status,
    open,
    entities,
    ref: topicId ? `\u27e6ref: arc ${topicId}@${tsFrom}-${tsTo}\u27e7` : "",
  };
}

function _fmtTs(ms) {
  const d = new Date(Number(ms));
  if (!Number.isFinite(d.getTime())) return "?";
  const p2 = (n) => String(n).padStart(2, "0");
  return `${p2(d.getMonth() + 1)}-${p2(d.getDate())} ${p2(d.getHours())}:${p2(d.getMinutes())}`;
}

function _clip(s, n) {
  const t = String(s || "")
    .replace(/\s+/g, " ")
    .trim();
  return t.length > n ? t.slice(0, n - 1).replace(/[,，.\s]+$/, "") + "\u2026" : t;
}

/**
 * Render ONE object at one of three sizes. Pure: same object + size => same text.
 * The render is anchored (time range + ref) so any card can be resolved back to
 * the untouched originals by recall_original.
 */
function renderSegment(obj, size = "mid") {
  if (!obj) return "";
  const S = SIZES[size] || SIZES.mid;
  const lines = [];

  lines.push(
    `\u27e8${_fmtTs(obj.tsFrom)}\u2013${_fmtTs(obj.tsTo)}\u27e9 ${obj.users || 0}u/${obj.assistants || 0}a${obj.ref ? " " + obj.ref : ""}`,
  );
  if (obj.goal) lines.push(`GOAL: ${_clip(obj.goal, size === "tiny" ? 90 : 200)}`);

  const sec = (label, list, cap, per) => {
    if (!list || !list.length) return;
    const items = list.slice(0, cap).map((x) => _clip(x, per));
    lines.push(`${label}: ${items.join(" | ")}`);
  };

  sec("DECIDED", obj.decisions, S.maxDecisions, size === "tiny" ? 60 : 160);
  sec("FACTS", obj.facts, S.maxFacts, size === "tiny" ? 40 : 80);
  sec("FILES", obj.files, S.maxFiles, 60);
  sec("STATUS", obj.status, S.maxStatus, size === "tiny" ? 50 : 140);
  sec("OPEN", obj.open, S.maxOpen, size === "tiny" ? 50 : 140);
  if (size !== "tiny") sec("ENTITIES", obj.entities, S.maxEntities, 40);

  let out = lines.join("\n");
  if (out.length > S.budget) out = out.slice(0, S.budget - 1).replace(/[\s|,，]+$/, "") + "\u2026";
  return out;
}

/**
 * Group a record stream into segments. A new segment starts on a wall-clock gap
 * (default 2h) or when the record count limit is reached, so a card never spans
 * unrelated days.
 */
function buildSegments(records, opts = {}) {
  const rows = Array.isArray(records) ? records.filter(Boolean) : [];
  const gapMs = Number(opts.gapMs) > 0 ? Number(opts.gapMs) : 2 * 60 * 60 * 1000;
  const maxRecords = Number(opts.maxRecords) > 0 ? Number(opts.maxRecords) : 20;
  const out = [];
  let cur = [];
  for (const r of rows) {
    if (cur.length) {
      const prev = cur[cur.length - 1];
      if (Number(r.ts) - Number(prev.ts) > gapMs || cur.length >= maxRecords) {
        out.push(cur);
        cur = [];
      }
    }
    cur.push(r);
  }
  if (cur.length) out.push(cur);
  return out.map((seg) => buildSegment(seg, opts));
}

module.exports = { buildSegment, buildSegments, renderSegment, SIZES };
