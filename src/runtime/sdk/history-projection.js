"use strict";
/**
 * history-projection.js — V6 Archive-First memory layer.
 *
 * THE PROBLEM THIS SOLVES (measured, not guessed):
 *   The old B4 flow folded old messages into one gs_summary and OVERWROTE
 *   topics/<id>/history.json. Once folded, the original text was gone from the
 *   active history forever. Consequence: if a session ran on a 1M-window model
 *   and then switched to a 200K model (or vice versa), the richer window's
 *   history could never come back — the user had to "rebuild memory from zero".
 *
 * THE FIX (Boss's requirement, verbatim):
 *   "細 window 睇薄啲，大 window 睇厚啲，記憶本身唔消失"
 *   → Keep an APPEND-ONLY archive of every raw message. Compaction becomes a
 *     projection over that archive instead of a destructive rewrite.
 *     Any window size is a different LENS on the same permanent record.
 *
 * WHAT THIS MODULE DOES NOT DO (deliberately, this pass):
 *   It does not change the live turn pipeline. It provides the permanent layer
 *   plus the projection maths, and gs-history-compression.js appends to the
 *   archive before it folds. Wiring rehydrate() into the turn is P2.
 *
 * CONTRACT:
 *   - appendToArchive() is append-only; it never truncates or rewrites.
 *   - Every record is text-only (binary/base64 is stripped at the boundary).
 *   - project() is a pure function: same input + same budget => same output.
 *   - If YOY_HISTORY_PROJECTION=off, callers behave exactly as before V6.
 */

const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const { writeJsonAtomicSync } = require("../util/atomic-write");

// [LaneB 2026-11-09] Silent-catch fix (Bible §5): readArchive swallowed read
// failures into `[]` — the agent quietly "forgot" its archive with zero signal
// (memory-integrity blind spot). Count + warn once; fail-open NEVER changes.
// [C931 restore] dropped by the V6 rewrite conflict resolution; re-ported
// verbatim from 4933bed76 onto the V6 readArchive shape.
let archiveReadFailures = 0;
let archiveCorruptLines = 0;

// [beat 2026-11-17 11:50] Single owner for archive-read degrades (replaced two
// warn-once booleans + the C990 _warnedUnreadable Set). First hit per key warns;
// repeats counted. Bump in the guard keeps the reporter itself non-empty.
const _degradeWarned = new Set();
let _degradeRepeat = 0;
let _degradeReportFailures = 0;
function _warnDegrade(key, detail) {
  if (_degradeWarned.has(key)) {
    _degradeRepeat += 1;
    return;
  }
  _degradeWarned.add(key);
  try {
    console.warn(`[history-projection] ${key} — ${detail} (repeats counted, not warned)`);
  } catch (_w) {
    _degradeReportFailures += 1;
  }
}

const ARCHIVE_FILE = "archive.jsonl";
const MAX_ARCHIVE_LINE_CHARS = 200_000; // a single pathological message must not stall a turn

/** Feature flag. Default ON (V6). Set YOY_HISTORY_PROJECTION=off to restore pre-V6 behaviour. */
function isProjectionEnabled() {
  const v = String(process.env.YOY_HISTORY_PROJECTION || "")
    .trim()
    .toLowerCase();
  if (v === "off" || v === "0" || v === "false" || v === "no") return false;
  return true;
}

/**
 * Strip binary from a message before it can enter the archive.
 * Mirrors graduated-summarizer.textOnly so both layers agree on what "text" is.
 */
function textOnly(s) {
  const str = typeof s === "string" ? s : "";
  if (!str) return "";
  return (
    str
      .replace(/data:[a-z0-9.+/-]+;base64,[A-Za-z0-9+/=\s]{80,}/gi, "[binary attachment omitted]")
      // Any 1500+ char run of [A-Za-z0-9+/] is binary-ish: prose, code and CJK
      // never run that long without a space/punctuation. Pure-alphanumeric blobs
      // (base64 without +/ chars, hex payloads, data URIs stripped above) used to
      // survive the old /[+/]/ guard and inflated the archive ~2.5x on real data.
      .replace(/[A-Za-z0-9+/]{1500,}={0,2}/g, (m) => "[binary " + m.length + " chars omitted]")
  );
}

function _msgText(m) {
  if (!m) return "";
  if (typeof m.content === "string") return m.content;
  if (typeof m.text === "string") return m.text;
  return "";
}

/**
 * [2026-11-22 launch] Strip RENDER-ONLY annotations before a message can enter
 * the permanent layer.
 *
 * Measured on the live Mac archive (2026-11-29): Eric home carried 40,138
 * `⟦ref: arc …⟧` markers across 54,271 records (74% of records, ~2.4MB of pure
 * noise), because a rehydrated record (which carries the anchor inline) is
 * re-archived next turn with another anchor appended — the count compounds
 * every turn. The archive must store the words a human said, never the lens
 * that rendered them: the anchor is rebuilt at projection time from
 * (topicId, ts), so stripping it here loses nothing.
 */
const _REF_MARK_RE = /\s*\u27e6ref: arc [^\u27e7]*\u27e7/g;
const _STAMP_LEAD_RE = /^\u27e8\d{2}-\d{2} \d{2}:\d{2}\u27e9\s*/;
function scrubAnnotations(s) {
  const str = typeof s === "string" ? s : "";
  if (!str) return "";
  return str
    .replace(_REF_MARK_RE, "")
    .replace(_STAMP_LEAD_RE, "")
    .replace(/[ \t]+$/gm, "");
}

/** Stable identity for dedup. Timestamp included so identical text sent twice stays two events. */
function recordHash(rec) {
  return crypto
    .createHash("sha1")
    .update(String(rec.role) + "\u0000" + String(rec.ts) + "\u0000" + String(rec.text))
    .digest("hex");
}

function archivePath(dataDir, topicId) {
  if (!dataDir || !topicId) return null;
  // `dataDir` here is the TOPICS ROOT (i.e. paths.getPath("topics", agent.dataDir)),
  // not the agent data dir - callers already resolve that. Keeping it explicit
  // avoids a silent topics/topics/ double nest.
  return path.join(dataDir, String(topicId), ARCHIVE_FILE);
}

/**
 * Append raw messages to the permanent layer.
 * Idempotent: a message whose (role, ts, text) was already archived is skipped.
 *
 * @returns {{ok:boolean, appended:number, skipped:number, total:number, path:(string|null), reason?:string}}
 */
function appendToArchive(dataDir, topicId, messages) {
  const file = archivePath(dataDir, topicId);
  if (!file) return { ok: false, appended: 0, skipped: 0, total: 0, path: null, reason: "no-dataDir-or-topic" };

  const list = Array.isArray(messages) ? messages : [];
  if (list.length === 0) return { ok: true, appended: 0, skipped: 0, total: 0, path: file };

  // [DEDUP-INDEX 2026-11-27] The dedup set now comes from archive-dedup-index.js:
  // an O(new) hash sidecar whose self-healing fallback is the exact legacy
  // full-file scan (any size/count/torn-line disagreement, a missing sidecar, or
  // YOY_ARCHIVE_DEDUP_INDEX=off lands on that legacy path and repairs the
  // sidecar). Dedup semantics (hash membership over role+ts+text) and the
  // torn-tail boundary repair are unchanged; archive.jsonl stays the single
  // source of truth. Measured problem this removes: the full re-read cost
  // 132-137ms per turn on the 41MB Eric home archive and grows linearly.
  const _dedupIdx = require("./archive-dedup-index");
  const _begin = _dedupIdx.beginAppend(file);
  const seen = _begin.seen;
  const existingLines = _begin.existingLines;
  const boundary = _begin.boundary;

  const out = [];
  const outHashes = [];
  let skipped = 0;
  for (const m of list) {
    if (!m) continue;
    // [2026-11-22 launch] scrub render-only annotations BEFORE hashing: a
    // rehydrated record and its scrubbed twin must dedupe to the same hash,
    // otherwise every turn appends a "new" copy of an already-archived message.
    const text = scrubAnnotations(textOnly(_msgText(m)));
    if (!text) {
      skipped++;
      continue;
    }
    const rec = {
      // Accept BOTH shapes: live history messages carry `timestamp`, archive
      // records carry `ts`. Ignoring `ts` collapsed every re-archived record to
      // Date.now(), which silently destroyed time ordering and the 90-min
      // verbatim window.
      ts: typeof m.timestamp === "number" ? m.timestamp : typeof m.ts === "number" ? m.ts : Date.now(),
      role: m.role || "unknown",
      type: m.type || null,
      text: text.length > MAX_ARCHIVE_LINE_CHARS ? text.slice(0, MAX_ARCHIVE_LINE_CHARS) : text,
    };
    rec.hash = recordHash(rec);
    if (seen.has(rec.hash)) {
      skipped++;
      continue;
    }
    seen.add(rec.hash);
    out.push(JSON.stringify(rec));
    outHashes.push(rec.hash);
  }

  if (out.length === 0) {
    return { ok: true, appended: 0, skipped, total: existingLines, path: file };
  }

  try {
    fs.mkdirSync(path.dirname(file), { recursive: true });
    // Single append write: the OS guarantees no interleaving for this size, and
    // we never rewrite earlier bytes, so a crash can at worst leave a torn tail.
    // A crash can leave a torn tail with no trailing newline. Appending
    // straight onto it would glue the new JSON to the torn fragment and lose
    // the NEXT record too, so repair the boundary first.
    // boundary comes from _dedupIdx.beginAppend (legacy scan repairs torn tails)
    fs.appendFileSync(file, boundary + out.join("\n") + "\n", "utf8");
  } catch (e) {
    return { ok: false, appended: 0, skipped, total: existingLines, path: file, reason: e.message };
  }

  // [DEDUP-INDEX] sidecar bookkeeping AFTER the durable write, best-effort and
  // never able to fail the append: a failed sidecar update only forces a
  // rebuild on the next call (offset mismatch), it can never lose a record.
  _dedupIdx.endAppend(file, _begin.__ctx, outHashes);

  return { ok: true, appended: out.length, skipped, total: existingLines + out.length, path: file };
}

/**
 * Read the permanent layer back.
 * @param {object} [opts] {fromTs, toTs, limit} — limit keeps the NEWEST n records.
 */
function readArchive(dataDir, topicId, opts = {}) {
  const file = archivePath(dataDir, topicId);
  if (!file || !fs.existsSync(file)) return [];
  const { fromTs = 0, toTs = Infinity, limit = 0 } = opts;
  const rows = [];
  try {
    const raw = fs.readFileSync(file, "utf8");
    for (const line of raw.split("\n")) {
      if (!line.trim()) continue;
      let o;
      try {
        o = JSON.parse(line);
      } catch (_e) {
        archiveCorruptLines += 1;
        _warnDegrade("corrupt archive line skipped in " + file, _e && _e.message ? _e.message : _e);
        continue; // fail-open: one bad line never kills the rest of the archive
      }
      if (typeof o.ts !== "number" || o.ts < fromTs || o.ts > toTs) continue;
      rows.push(o);
    }
  } catch (_e) {
    archiveReadFailures += 1;
    _warnDegrade("readArchive failed: " + file, _e && _e.message ? _e.message : _e);
    return []; // fail-open: projection must never break the turn
  }
  rows.sort((a, b) => a.ts - b.ts);
  if (limit > 0 && rows.length > limit) return rows.slice(-limit);
  return rows;
}

/** Approximate tokens for a string. Same 5 chars/token calibration as aco.js. */
function estTokens(s) {
  return Math.ceil(String(s || "").length / 5.0);
}

/**
 * V6 ZONE POLICY (Boss directive, 2026-11-09):
 *   "最近期嘅都唔需要一字不漏 ... 中段 condensed/summary 再延長啲有效啲 ...
 *    topic card 要充足，唔好得一個字兩個字"
 *
 * So verbatim is SHORT AND TIME-BOUNDED rather than a fat 60% slab of noise:
 *   verbatim  : newest <= 20 records AND <= 90 minutes   (raw text)
 *   condensed : 0.5x render  (mid detail)
 *   summary   : 0.2x render  (mid-far)
 *   topic     : 0.08x render + ref anchor (far index)
 *
 * Shares are of the BUDGET so a tier can never silently waste the room it was
 * granted; unused room simply means every record already fits.
 */
const ZONE = {
  share: { verbatim: 0.12, condensed: 0.33, summary: 0.3, topic: 0.25 },
  ratio: { verbatim: 1.0, condensed: 0.5, summary: 0.2, topic: 0.08 },
  // Hard per-tier record caps. Without these the cheap mid tiers swallow the
  // entire archive and the far tiers (summary / topic index) are never created
  // — which is exactly how "topic card = one or two words" happened.
  maxRecords: { verbatim: 20, condensed: 300, summary: 900, topic: Infinity },
  // A card must carry enough signal to be findable again. Pure ratio would
  // render a 660-char message to 52 chars (useless index); floors stop that.
  minChars: { verbatim: 0, condensed: 300, summary: 150, topic: 60 },
  verbatimMaxMs: 90 * 60 * 1000,
};

/**
 * P5: SPEAKER-AWARE rendering.
 * Boss's words: user turns carry the orders, the "no", the numbers — losing a
 * digit changes the task. Assistant turns carry mostly "done / here is the
 * result" and are cheap to compress. So the two roles get different lenses on
 * the SAME tier: user keeps ~30% more characters (with a higher floor),
 * assistant is squeezed harder.
 */
const ROLE_POLICY = {
  user: { ratioMul: 1.3, minCharsMul: 1.5 },
  assistant: { ratioMul: 0.75, minCharsMul: 1.0 },
  unknown: { ratioMul: 1.0, minCharsMul: 1.0 },
};

/**
 * P5: FILLER GATE. A bare acknowledgement ("ok", "收到", "thanks") carries no
 * facts and must never consume a verbatim slot — with a 20-slot verbatim cap a
 * run of acks can evict the actual conversation. Detected by exact shape (no
 * numbers, no sentence structure), never by length alone.
 */
const FILLER_MAX_CHARS = 40;
const ACK_RE =
  /^(ok(ay)?|k|sure|yes|yeah|yep|no|nope|thanks?( you)?|thx|ty|noted|cool|great|nice|got it|alright|done|ok boss|收到|好的?|好|明白|知道|得|係|唔該|多謝|謝謝|嗯+|👌|👍|🙏|✅)[\s.!?,，。…~～-]*$/iu;

function isFiller(rec) {
  const t = String((rec && rec.text) || "").trim();
  if (!t || t.length > FILLER_MAX_CHARS) return false;
  if (/\d/.test(t)) return false; // a number is never filler
  return ACK_RE.test(t);
}

/** Apply the speaker lens to a tier's ratio/floor. */
function lensFor(role, ratio, minChars) {
  const p = ROLE_POLICY[role] || ROLE_POLICY.unknown;
  const r = Math.min(1, ratio * p.ratioMul);
  return { ratio: r, minChars: Math.round(minChars * p.minCharsMul) };
}

/** Truncate to a tier ratio so the token accounting is HONEST (no silent overrun). */
const RENDER_MIN_KEEP_CHARS = 120;
const RENDER_NO_TRUNCATE_BELOW = 240;
function renderText(text, ratio, minChars = 0) {
  const s = String(text || "");
  if (ratio >= 1) return s;
  // [2026-11-22 launch] NEVER mangle a short message. Measured live: the chat
  // history ended up holding `ARC …` and `CLEAN …` as whole assistant turns —
  // a 6-char reply ("ARCH-1") rendered at a 0.5 ratio floors to 3 chars + " …",
  // and that card was then persisted as the turn and re-read by the model next
  // turn. A message this short costs nothing to keep whole.
  if (s.length <= RENDER_NO_TRUNCATE_BELOW) return s;
  const keep = Math.max(minChars, RENDER_MIN_KEEP_CHARS, Math.floor(s.length * ratio));
  if (s.length <= keep) return s;
  return s.slice(0, keep).replace(/\s+$/, "") + " …";
}

/** Anchor that lets recall_original pull the untouched original back. */
function refAnchor(topicId, rec) {
  if (!topicId) return "";
  return ` \u27e6ref: arc ${topicId}@${rec.ts}\u27e7`;
}

/**
 * PURE projection: given the permanent records and a token budget, return the
 * tiered view that should be sent to the model.
 *
 * @param {Array} records - archive records, oldest first
 * @param {number} budgetTokens
 * @param {object} [opts] {topicId} — enables ref anchors on rendered cards
 */
function project(records, budgetTokens, opts = {}) {
  const rows = Array.isArray(records) ? records : [];
  const budget = Number(budgetTokens) > 0 ? Number(budgetTokens) : 0;
  const topicId = opts && opts.topicId ? String(opts.topicId) : "";
  const empty = { verbatim: [], condensed: [], summary: [], topic: [] };
  if (rows.length === 0 || budget === 0) {
    return {
      tiers: empty,
      tokens: { verbatim: 0, condensed: 0, summary: 0, topic: 0 },
      totals: { records: rows.length, spent: 0, budget, dropped: 0 },
    };
  }

  const cap = {};
  for (const t of Object.keys(ZONE.share)) cap[t] = Math.floor(budget * ZONE.share[t]);

  const tiers = { verbatim: [], condensed: [], summary: [], topic: [] };
  const tokens = { verbatim: 0, condensed: 0, summary: 0, topic: 0 };
  const order = ["verbatim", "condensed", "summary", "topic"];

  const newestTs = rows[rows.length - 1].ts;
  const verbatimFloorTs = newestTs - ZONE.verbatimMaxMs;
  let verbatimCount = 0;
  let dropped = 0;

  // Walk newest -> oldest. A record lands in the FIRST tier that still has room.
  for (let i = rows.length - 1; i >= 0; i--) {
    const rec = rows[i];
    const raw = estTokens(rec.text);
    let placed = false;
    for (const t of order) {
      // verbatim is additionally bounded by record count and wall-clock age
      if (t === "verbatim" && (verbatimCount >= ZONE.maxRecords.verbatim || rec.ts < verbatimFloorTs)) {
        continue;
      }
      // every tier is bounded by its own record cap so far history reaches
      // summary / topic instead of being absorbed by condensed
      if (tiers[t].length >= ZONE.maxRecords[t]) continue;
      // P5 filler gate: a bare ack may not occupy a verbatim slot.
      if (t === "verbatim" && isFiller(rec)) continue;
      const _lens = lensFor(rec.role, ZONE.ratio[t], ZONE.minChars[t]);
      const text = renderText(rec.text, _lens.ratio, _lens.minChars);
      const cost = Math.max(1, Math.ceil(estTokens(text)));
      if (tokens[t] + cost <= cap[t]) {
        tiers[t].push({
          ts: rec.ts,
          role: rec.role,
          text,
          ref: refAnchor(topicId, rec),
          originalChars: String(rec.text || "").length,
        });
        tokens[t] += cost;
        if (t === "verbatim") verbatimCount++;
        placed = true;
        break;
      }
    }
    if (!placed) dropped++;
  }

  for (const t of order) tiers[t].reverse(); // oldest-first within each tier
  const spent = tokens.verbatim + tokens.condensed + tokens.summary + tokens.topic;
  return { tiers, tokens, totals: { records: rows.length, spent, budget, dropped } };
}

/**
 * Rehydrate: rebuild the full message list from the permanent layer for a given
 * budget. This is what makes 1M → 200K → 100K → 1M lossless: the archive never
 * changed, so a larger budget simply yields a thicker view.
 */
function rehydrate(dataDir, topicId, budgetTokens, opts = {}) {
  const rows = readArchive(dataDir, topicId);
  const p =
    opts && opts.structured
      ? projectStructured(rows, budgetTokens, { topicId })
      : project(rows, budgetTokens, { topicId });
  return { messages: toMessages(p), tokens: p.tokens, totals: p.totals, archiveRecords: rows.length };
}

/**
 * Flatten a project()/projectStructured() result into the conversation messages
 * the model consumes, oldest first.
 *
 * SINGLE OWNER for the archived-message shape ({role, timestamp, content, text,
 * _fromArchive}) — rehydrate() and the live-history path both depend on it.
 * archive-prime.js calls it BY NAME: before this was exported, that caller's
 * `hp.toMessages(p)` threw "toMessages is not a function" on every turn, the
 * throw was swallowed by its own catch, and the permanent-layer rehydration
 * path was silently dead (the archive was written but never read back).
 */
function toMessages(p) {
  const tiers = p && p.tiers ? p.tiers : {};
  const flat = [];
  for (const tier of ["verbatim", "condensed", "summary", "topic"]) {
    const list = Array.isArray(tiers[tier]) ? tiers[tier] : [];
    for (const r of list) flat.push(r);
  }
  flat.sort((a, b) => (a.ts || 0) - (b.ts || 0));
  return flat.map((r) => {
    const body = r.text + (r.ref || "");
    return { role: r.role, timestamp: r.ts, content: body, text: body, _fromArchive: true };
  });
}

/** Cheap health snapshot for telemetry / tests. */
function stats(dataDir, topicId) {
  const rows = readArchive(dataDir, topicId);
  const file = archivePath(dataDir, topicId);
  let bytes = 0;
  try {
    if (file && fs.existsSync(file)) bytes = fs.statSync(file).size;
  } catch (_e) {
    // telemetry must never throw into a turn; zero-byte answer still truthful
    _warnDegrade("archive stat failed: " + file, _e && _e.message ? _e.message : _e);
  }
  return {
    records: rows.length,
    bytes,
    firstTs: rows.length ? rows[0].ts : 0,
    lastTs: rows.length ? rows[rows.length - 1].ts : 0,
  };
}

/**
 * Newest 90 minutes: keep per-record verbatim so live context is exact.
 * Code-motion extract of projectStructured's newest-window branch: returns
 * true when the whole window was placed verbatim (caller then `continue`s).
 */
function tryPlaceVerbatimWindow(rows, topicId, recencyFloor, cap, tokens, tiers) {
  const recent = rows.filter((r) => r.ts >= recencyFloor && r.role !== undefined);
  let placedAll = true;
  for (const rec of recent) {
    if (tokens.verbatim + estTokens(rec.text) > cap.verbatim || tiers.verbatim.length >= ZONE.maxRecords.verbatim) {
      placedAll = false;
      break;
    }
  }
  if (!placedAll) return false;
  for (const rec of recent) {
    const text = String(rec.text || ""); // verbatim means verbatim
    tiers.verbatim.push({
      ts: rec.ts,
      role: rec.role,
      text,
      ref: refAnchor(topicId, rec),
      originalChars: String(rec.text || "").length,
      structured: false,
    });
    tokens.verbatim += estTokens(text);
  }
  return true;
}

/**
 * P4: STRUCTURED projection. Instead of one card per record, one card per
 * SEGMENT (gap > 2h or > 20 records), rendered from a structured memory object
 * (goal / decisions / facts / files / status / open / entities).
 *
 * Why this is not just "more compression": a card built from the object keeps
 * the numbers, ids, dates and decisions even at 500 chars, because those are
 * EXTRACTED rather than truncated away. The newest 90-minute window stays
 * verbatim per record so the immediate conversation is never re-written.
 *
 * Falls back to the flat projector if the object module is unavailable.
 */
function projectStructured(records, budgetTokens, opts = {}) {
  const rows = Array.isArray(records) ? records.filter(Boolean) : [];
  const budget = Number(budgetTokens) > 0 ? Number(budgetTokens) : 0;
  const topicId = opts && opts.topicId ? String(opts.topicId) : "";
  const emptyTiers = { verbatim: [], condensed: [], summary: [], topic: [] };
  if (rows.length === 0 || budget === 0) {
    return {
      tiers: emptyTiers,
      tokens: { verbatim: 0, condensed: 0, summary: 0, topic: 0 },
      totals: { records: rows.length, spent: 0, budget, dropped: 0 },
      structured: false,
    };
  }

  let mo;
  try {
    mo = require("./memory-object");
  } catch (_e) {
    const flat = project(rows, budget, opts);
    flat.structured = false;
    return flat;
  }

  const cap = {};
  for (const t of Object.keys(ZONE.share)) cap[t] = Math.floor(budget * ZONE.share[t]);
  const tiers = { verbatim: [], condensed: [], summary: [], topic: [] };
  const tokens = { verbatim: 0, condensed: 0, summary: 0, topic: 0 };
  let dropped = 0;

  const segs = mo.buildSegments(rows, { topicId });
  const newestTs = rows[rows.length - 1].ts;
  const recencyFloor = newestTs - ZONE.verbatimMaxMs;

  for (let i = segs.length - 1; i >= 0; i--) {
    const seg = segs[i];
    const isNewest = i === segs.length - 1;

    // Newest 90 minutes: keep per-record verbatim so live context is exact.
    if (isNewest && seg.records <= ZONE.maxRecords.verbatim && seg.tsFrom >= recencyFloor) {
      if (tryPlaceVerbatimWindow(rows, topicId, recencyFloor, cap, tokens, tiers)) continue;
    }

    // Everything older: one structured card per segment, at the best size the
    // remaining budget can afford.
    let placed = false;
    for (const [tier, size] of [
      ["condensed", "full"],
      ["summary", "mid"],
      ["topic", "tiny"],
    ]) {
      if (tiers[tier].length >= ZONE.maxRecords[tier]) continue;
      const text = mo.renderSegment(seg, size);
      if (!text) continue;
      const cost = Math.max(1, estTokens(text));
      if (tokens[tier] + cost <= cap[tier]) {
        tiers[tier].push({
          ts: seg.tsTo,
          role: "assistant",
          text,
          ref: seg.ref,
          originalChars: 0,
          structured: true,
          size,
          records: seg.records,
        });
        tokens[tier] += cost;
        placed = true;
        break;
      }
    }
    if (!placed) dropped += seg.records;
  }

  for (const t of Object.keys(tiers)) tiers[t].reverse();
  const spent = tokens.verbatim + tokens.condensed + tokens.summary + tokens.topic;
  return {
    tiers,
    tokens,
    totals: { records: rows.length, spent, budget, dropped },
    structured: true,
    segments: segs.length,
  };
}

// ── P1: rebuild / verify / one-time migration ───────────────────────────────
// The archive is the truth; history.json is a derived cache. These functions
// prove that claim on real data instead of asserting it.

function _msgTs(m) {
  return Number((m && (m.timestamp || m.ts)) || 0);
}

/** history.json envelope is {messages, savedAt, compacted, compactedThroughTs} (or a bare array). */
function readHistoryFile(historyFile) {
  try {
    if (!historyFile || !fs.existsSync(historyFile)) return { ok: true, envelope: null, messages: [] };
    const raw = JSON.parse(fs.readFileSync(historyFile, "utf8"));
    const messages = Array.isArray(raw) ? raw : Array.isArray(raw.messages) ? raw.messages : [];
    return { ok: true, envelope: Array.isArray(raw) ? null : raw, messages };
  } catch (e) {
    return { ok: false, envelope: null, messages: [], reason: e.message };
  }
}

/** A fold card is compression OUTPUT, not an original — it must never count as archive loss. */
function isFoldCard(m) {
  return !!(m && (m.type === "gs_summary" || m._gsSummary || m._gsFoldedCount));
}

function hashOfMessage(m) {
  // [2026-11-29 port] scrub SYMMETRICALLY with appendToArchive: the archive
  // stores scrubbed text and hashes scrubbed text, so verify must hash the
  // message the same way — otherwise any message whose text carries a render
  // annotation or trailing whitespace verifies as "missing" forever. (Windows
  // #975 left this asymmetric: hash-of-message unscrubbed vs append scrubbed.)
  return recordHash({ role: (m && m.role) || "unknown", ts: _msgTs(m), text: scrubAnnotations(textOnly(_msgText(m))) });
}

/**
 * Compare the archive against the live history file.
 * `ok` means every ORIGINAL message in history.json is also in the archive.
 * Fold cards are reported separately: they are the damage the pre-V6 flow did,
 * not something the archive is expected to contain.
 */
function verify(dataDir, topicId, historyFile) {
  const rows = readArchive(dataDir, topicId);
  const h = readHistoryFile(historyFile);
  if (!h.ok) return { ok: false, reason: "history-unreadable:" + h.reason, archiveRecords: rows.length, missing: [] };

  const arch = new Set(rows.map((r) => r.hash));
  const missing = [];
  let rawChars = 0;
  let foldCards = 0;
  for (const m of h.messages) {
    if (isFoldCard(m)) {
      foldCards++;
      continue;
    }
    // [2026-11-22 launch] scrub render-only annotations BEFORE hashing: a
    // rehydrated record and its scrubbed twin must dedupe to the same hash,
    // otherwise every turn appends a "new" copy of an already-archived message.
    const text = scrubAnnotations(textOnly(_msgText(m)));
    if (!text) continue;
    rawChars += text.length;
    if (!arch.has(hashOfMessage(m))) missing.push({ role: m.role, ts: _msgTs(m), chars: text.length });
  }
  const archiveChars = rows.reduce((n, r) => n + String(r.text || "").length, 0);
  return {
    ok: missing.length === 0,
    archiveRecords: rows.length,
    historyMessages: h.messages.length,
    historyRaw: h.messages.length - foldCards,
    foldCards,
    archiveChars,
    historyRawChars: rawChars,
    charDelta: archiveChars - rawChars,
    missing,
  };
}

/**
 * Rebuild a full message list from the archive (verbatim originals).
 * Messages newer than the last archived record have not been folded yet, so
 * they are carried over from the live file when `historyFile` is given.
 */
function rebuildHistory(dataDir, topicId, opts = {}) {
  const { historyFile = null } = opts;
  const rows = readArchive(dataDir, topicId);
  const messages = rows.map((r) => ({
    role: r.role,
    timestamp: r.ts,
    ts: r.ts,
    text: r.text,
    content: r.text,
    _fromArchive: true,
  }));
  const lastTs = rows.length ? rows[rows.length - 1].ts : 0;
  let tail = [];
  if (historyFile) {
    const h = readHistoryFile(historyFile);
    if (h.ok) tail = h.messages.filter((m) => _msgTs(m) > lastTs && !isFoldCard(m));
  }
  return { messages: [...messages, ...tail], archiveRecords: rows.length, tail: tail.length };
}

/**
 * Replace history.json with a rebuild from the archive. Fail-closed: refuses
 * unless verify() says nothing is missing (or `force`). Atomic tmp→rename.
 */
function writeHistoryFromArchive(dataDir, topicId, historyFile, opts = {}) {
  const { force = false } = opts;
  if (!historyFile) return { ok: false, reason: "no-historyFile" };
  const v = verify(dataDir, topicId, historyFile);
  if (!v.ok && !force) return { ok: false, reason: "verify-failed", missing: v.missing.length, verify: v };
  const rb = rebuildHistory(dataDir, topicId, { historyFile });
  if (!rb.messages.length) return { ok: false, reason: "empty-archive", verify: v };
  const pre = readHistoryFile(historyFile);
  const envelope = {
    ...(pre.envelope || {}),
    messages: rb.messages,
    savedAt: new Date().toISOString(),
    compacted: false,
    compactedThroughTs: 0,
    derived: true,
    derivedFrom: ARCHIVE_FILE,
  };
  try {
    // Owner owns the unique temp name AND the mkdir -p; the old fixed name was shared by every rebuild.
    writeJsonAtomicSync(historyFile, envelope, 2);
  } catch (e) {
    return { ok: false, reason: e.message, verify: v };
  }
  return { ok: true, records: rb.messages.length, verify: v };
}

/**
 * One-time migration for a single topic: back up history.json, append every
 * original message to the archive, then report before/after coverage.
 * Additive only — it never rewrites or deletes anything.
 */
function migrateTopic(dataDir, topicId, opts = {}) {
  const { historyFile, backupDir = null, dryRun = false } = opts;
  const h = readHistoryFile(historyFile);
  if (!h.ok) return { topicId, ok: false, reason: "history-unreadable:" + h.reason };
  const before = verify(dataDir, topicId, historyFile);

  let backup = null;
  if (!dryRun && backupDir) {
    try {
      fs.mkdirSync(backupDir, { recursive: true });
      backup = path.join(backupDir, String(topicId) + ".history.json");
      if (historyFile && fs.existsSync(historyFile)) fs.copyFileSync(historyFile, backup);
    } catch (e) {
      return { topicId, ok: false, reason: "backup-failed:" + e.message };
    }
  }

  const originals = h.messages.filter((m) => !isFoldCard(m));
  const append = dryRun
    ? { ok: true, appended: 0, skipped: originals.length, total: before.archiveRecords }
    : appendToArchive(dataDir, topicId, originals);

  const after = dryRun ? before : verify(dataDir, topicId, historyFile);
  return {
    topicId,
    ok: append.ok,
    dryRun,
    backup,
    wouldAppend: originals.length,
    appended: append.appended,
    before,
    after,
    coverage: after.historyRaw > 0 ? after.archiveRecords / after.historyRaw : 1,
  };
}

/** Migrate every topic directory under the topics root. */
function migrateAll(dataDir, opts = {}) {
  const { dryRun = false, backupDir = null } = opts;
  let ids = [];
  try {
    ids = fs
      .readdirSync(dataDir, { withFileTypes: true })
      .filter((d) => d.isDirectory() && !d.name.startsWith("_"))
      .map((d) => d.name);
  } catch (e) {
    return { ok: false, reason: e.message, topics: [] };
  }
  const topics = ids.map((id) =>
    migrateTopic(dataDir, id, { historyFile: path.join(dataDir, id, "history.json"), backupDir, dryRun }),
  );
  return {
    ok: topics.every((t) => t.ok),
    dryRun,
    topics: topics.length,
    records: topics.reduce((n, t) => n + (t.after?.archiveRecords || 0), 0),
    unverified: topics.filter((t) => t.after && !t.after.ok).map((t) => t.topicId),
    detail: topics,
  };
}

module.exports = {
  isProjectionEnabled,
  textOnly,
  archivePath,
  appendToArchive,
  readArchive,
  project,
  projectStructured,
  rehydrate,
  toMessages,
  renderText,
  isFiller,
  lensFor,
  ROLE_POLICY,
  ZONE,
  stats,
  readHistoryFile,
  verify,
  rebuildHistory,
  writeHistoryFromArchive,
  migrateTopic,
  migrateAll,
  ARCHIVE_FILE,
  // [DEDUP-INDEX 2026-11-27] Test/telemetry bridge, resolved through the SAME
  // module instance appendToArchive lazy-requires (dual-registry-safe under
  // vitest's transform: a separately-required copy of archive-dedup-index in a
  // test would otherwise report stats from a different instance than the one
  // this module actually calls).
  __dedupIndexStats: () => require("./archive-dedup-index").__stats(),
  __dedupIndexReset: () => {
    require("./archive-dedup-index").__reset();
  },
  /** [LaneB] read-only test seam — archive read-failure counter (Bible §5). */
  __laneBArchiveReadFailures: () => archiveReadFailures,
  __laneBArchiveCorruptLines: () => archiveCorruptLines,
};
