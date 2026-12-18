/* eslint-disable security/detect-unsafe-regex --
 * RE_ARTIFACT matches file paths in one message. Long messages are bounded upstream; the alternation is over
path/URL shapes, not user-controlled repetition.
 */
/**
 * Topic Card V5 — the index layer of DCI memory.
 *
 * WHY THIS EXISTS (Boss, 2026-11-09):
 *   The old card was `"[date] Speaker → topic1, topic2, topic3"` — 3-5 keywords,
 *   max 100 tokens. The model reading a 40-message span saw "Boss → ACO, 壓縮"
 *   and had no signal to decide whether the original was worth recalling, so it
 *   never recalled and memory felt thin. Boss's requirement, verbatim:
 *     "那個 Topics Card 的資料是充足，給他有些東西可以去找" — the card must
 *     carry enough truth that the model can tell WHAT happened and WHETHER to
 *     fetch the full original.
 *
 * DESIGN CONTRACT
 *   - Deterministic. No AI. Same input -> same card, always (cheap, repeatable).
 *   - Text only. Everything passes through history-projection.textOnly() first,
 *     so an image data-URI or base64 run can never enter a card.
 *   - Hard cap 400 tokens / 1600 chars. Overflow drops the LOWEST-value items
 *     first, never the pointer (the pointer is what makes recall possible).
 *   - Every card carries a resolvable span: topicId + record range + time range
 *     -> recall_original(topicId, fromIndex, toIndex) reads the archive.
 *
 * A card is DATA first (object) and TEXT second (render()), so it can be
 * persisted, diffed, and re-parsed without guessing.
 */

const { textOnly } = require("./history-projection");

const CARD_LIMITS = {
  MAX_CHARS: 1600, // ~400 tokens at 4 chars/token
  MAX_ITEM_CHARS: 120,
  decisions: 3,
  facts: 5,
  artifacts: 5,
  openThreads: 3,
  keywords: 8,
};

const RE_DECISION =
  /(決定|決議|就咁做|採用|改用|改為|唔用|不要|decision|decided|adopt|switch(?:ed)? to|choose|chosen|instead of)/i;
const RE_OPEN =
  /(未做|未完成|未修|未 fix|待|跟進|下一步|下次再|下步|TODO|pending|next step|blocked|follow[- ]?up|outstanding)/i;
const RE_ARTIFACT =
  /((?:\/[\w.\-]+){2,}\.[A-Za-z0-9]{2,6}|https?:\/\/[^\s)"']+|[\w\-]+\.(?:js|json|md|docx|xlsx|pptx|png|jpg|jpeg|py|ts|sh|html|css))/g;
const RE_HAS_NUMBER = /\d/;

const STOPWORDS = new Set([
  "the",
  "and",
  "for",
  "that",
  "this",
  "with",
  "have",
  "has",
  "had",
  "was",
  "were",
  "are",
  "not",
  "but",
  "you",
  "your",
  "can",
  "will",
  "would",
  "should",
  "could",
  "from",
  "they",
  "them",
  "then",
  "than",
  "there",
  "their",
  "what",
  "when",
  "which",
  "who",
  "how",
  "all",
  "any",
  "because",
  "been",
  "being",
  "just",
  "like",
  "make",
  "made",
  "more",
  "most",
  "much",
  "need",
  "only",
  "other",
  "our",
  "out",
  "over",
  "same",
  "some",
  "such",
  "take",
  "very",
  "want",
  "way",
  "well",
  "also",
  "into",
  "its",
  "it's",
  "i'm",
  "don't",
  "doesn't",
  "就",
  "係",
  "嘅",
  "咗",
  "喺",
  "同",
  "我哋",
  "你哋",
  "佢",
  "呢個",
  "嗰個",
  "咩",
  "咁",
  "都",
  "唔",
  "有",
  "冇",
  "要",
  "會",
  "可以",
  "一個",
]);

/** Split into sentence-ish chunks, language agnostic. */
function _chunks(text) {
  return String(text || "")
    .split(/(?<=[。！？!?；;])\s*|\n+/)
    .map((s) => s.trim())
    .filter((s) => s.length >= 8);
}

function _clip(s, n = CARD_LIMITS.MAX_ITEM_CHARS) {
  const t = String(s || "")
    .replace(/\s+/g, " ")
    .trim();
  return t.length > n ? t.slice(0, n - 1) + "…" : t;
}

function _dedupe(list, n) {
  const seen = new Set();
  const out = [];
  for (const item of list) {
    const key = item.toLowerCase().slice(0, 60);
    if (seen.has(key)) continue;
    seen.add(key);
    out.push(item);
    if (out.length >= n) break;
  }
  return out;
}

/** Frequency-based keywords. Latin words + CJK runs. Deterministic, no AI. */
function _keywords(records, n) {
  const freq = new Map();
  const bump = (w) => {
    if (!w || w.length < 2) return;
    freq.set(w, (freq.get(w) || 0) + 1);
  };
  for (const r of records) {
    const t = String(r.text || "");
    for (const m of t.matchAll(/[A-Za-z][A-Za-z0-9_\-]{2,}/g)) {
      const w = m[0].toLowerCase();
      if (STOPWORDS.has(w)) continue;
      bump(w);
    }
    for (const m of t.matchAll(/[\u4e00-\u9fff]{2,4}/g)) {
      if (STOPWORDS.has(m[0])) continue;
      bump(m[0]);
    }
  }
  const ranked = [...freq.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
  // Prefer genuinely repeated terms, but a SHORT span (a 6-message card) has no
  // repeats at all - returning an empty keyword list there makes the index
  // useless exactly where it is cheapest to read. Fall back to the top
  // singletons so every card can still be searched against.
  const repeated = ranked.filter(([, c]) => c >= 2).map(([w]) => w);
  if (repeated.length >= 3) return repeated.slice(0, n);
  return ranked.slice(0, n).map(([w]) => w);
}

/**
 * Build a card from archive records.
 * @param {object} p
 * @param {string} p.topicId
 * @param {Array<{role:string, ts:number, text:string}>} p.records
 * @param {number} [p.startIndex]  inclusive record index in the archive
 * @param {number} [p.endIndex]    inclusive record index in the archive
 * @returns {object} card (data)
 */
function buildCard({ topicId = "", records = [], startIndex = 0, endIndex } = {}) {
  const rows = (records || []).map((r) => ({
    role: r.role === "assistant" ? "AI" : r.role === "system" ? "SYSTEM" : "Boss",
    ts: Number(r.ts) || 0,
    // Accept BOTH shapes: archive records carry .text, live cleanHistory
    // carries .content. Reading only .text silently produced an EMPTY card for
    // every live call - an empty index is worse than no index (Boss: "如果只是
    // 清到什麼都沒有，他都未必找得到").
    text: textOnly(String(r.text || r.content || "")), // binary guard, always first
  }));
  const end = Number.isInteger(endIndex) ? endIndex : startIndex + rows.length - 1;

  const decisions = [];
  const facts = [];
  const artifacts = [];
  const openThreads = [];

  for (const r of rows) {
    for (const c of _chunks(r.text)) {
      if (RE_DECISION.test(c)) decisions.push(`${r.role}: ${_clip(c)}`);
      else if (RE_OPEN.test(c)) openThreads.push(`${r.role}: ${_clip(c)}`);
      else if (RE_HAS_NUMBER.test(c) && c.length >= 16) facts.push(`${r.role}: ${_clip(c)}`);
    }
    for (const m of r.text.matchAll(RE_ARTIFACT)) artifacts.push(m[1]);
  }

  const firstUser = rows.find((r) => r.role === "Boss");
  const goal = firstUser ? _clip(firstUser.text, CARD_LIMITS.MAX_ITEM_CHARS) : "";

  const card = {
    v: 5,
    topicId: String(topicId || ""),
    span: {
      fromIndex: startIndex,
      toIndex: end,
      count: rows.length,
      fromTs: rows.length ? rows[0].ts : 0,
      toTs: rows.length ? rows[rows.length - 1].ts : 0,
    },
    goal,
    decisions: _dedupe(decisions, CARD_LIMITS.decisions),
    facts: _dedupe(facts, CARD_LIMITS.facts),
    artifacts: _dedupe(artifacts, CARD_LIMITS.artifacts),
    openThreads: _dedupe(openThreads, CARD_LIMITS.openThreads),
    keywords: _keywords(rows, CARD_LIMITS.keywords),
  };
  return card;
}

/** The one line that makes the span reachable. Never dropped on overflow. */
function pointerLine(card) {
  const s = card.span || {};
  const from = new Date(s.fromTs || 0).toISOString().slice(0, 10);
  const to = new Date(s.toTs || 0).toISOString().slice(0, 10);
  return (
    `[[CARD ${card.topicId || "-"} #${s.fromIndex}-${s.toIndex} ${from}→${to} n=${s.count}]] ` +
    `recall_original(topic_id="${card.topicId || "-"}", from_index=${s.fromIndex}, to_index=${s.toIndex})`
  );
}

/**
 * Render a card to text, hard-capped. Overflow drops items in reverse value
 * order (keywords -> open -> artifacts -> decisions -> facts -> goal) and the
 * pointer line is ALWAYS kept.
 */
function render(card) {
  if (!card) return "";
  const header = pointerLine(card);
  const sect = (label, arr) => (Array.isArray(arr) && arr.length ? `${label}: ${arr.join(" | ")}` : null);

  const optional = [
    ["facts", sect("FACTS", card.facts)],
    ["decisions", sect("DECISIONS", card.decisions)],
    ["artifacts", sect("ARTIFACTS", card.artifacts)],
    ["open", sect("OPEN", card.openThreads)],
    ["keywords", sect("KW", card.keywords)],
  ].filter(([, v]) => v);

  const goal = card.goal ? `GOAL: ${card.goal}` : "";
  let out = [header, goal].filter(Boolean).join("\n");
  for (const [, line] of optional) {
    const next = out + "\n" + line;
    if (next.length > CARD_LIMITS.MAX_CHARS) break;
    out = next;
  }
  return out;
}

/** Parse a rendered card back into data (round-trip for persisted cards). */
function parse(text) {
  const src = String(text || "");
  const m = src.match(/\[\[CARD ([^#\s]+) #(\d+)-(\d+) (\S+)→(\S+) n=(\d+)\]\]/);
  if (!m) return null;
  const card = {
    v: 5,
    topicId: m[1] === "-" ? "" : m[1],
    span: {
      fromIndex: Number(m[2]),
      toIndex: Number(m[3]),
      count: Number(m[6]),
      fromDate: m[4],
      toDate: m[5],
      fromTs: Date.parse(m[4] + "T00:00:00Z") || 0,
      toTs: Date.parse(m[5] + "T23:59:59Z") || 0,
    },
    goal: "",
    decisions: [],
    facts: [],
    artifacts: [],
    openThreads: [],
    keywords: [],
  };
  const g = src.match(/^GOAL: (.*)$/m);
  if (g) card.goal = g[1].trim();
  const grab = (label) => {
    const r = src.match(new RegExp("^" + label + ": (.*)$", "m"));
    return r
      ? r[1]
          .split("|")
          .map((s) => s.trim())
          .filter(Boolean)
      : [];
  };
  card.facts = grab("FACTS");
  card.decisions = grab("DECISIONS");
  card.artifacts = grab("ARTIFACTS");
  card.openThreads = grab("OPEN");
  card.keywords = grab("KW");
  return card;
}

module.exports = { buildCard, render, parse, pointerLine, CARD_LIMITS };
