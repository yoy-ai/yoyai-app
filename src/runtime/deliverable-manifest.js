/**
 * deliverable-manifest.js — G2 of the report-storm fix (2026-11-05)
 *
 * Problem: every session generating a report checked NOTHING for an existing
 * deliverable on the same topic. Tokyo trip research produced 24 reports
 * (18 ZH + 6 EN) across overlapping sessions on 2026-11-05; the 2026-10-15
 * music-wav x4 duplicates were the same disease. Pre-flight dedup did not
 * exist at the deliverable layer (only lesson-layer dedup did).
 *
 * Design: one JSON manifest per topic slug under
 *   ~/YOY/shared-knowledge/deliverable-manifests/
 * { slug, topic, files: [{path, title, source, at}], updatedAt }
 *
 * check({title, outPath})  → { action: "allow" | "reuse", ... }
 *   Reuse when an existing manifest topic has >=0.6 significant-token overlap
 *   with the new title AND its newest file is younger than dedupHours (24).
 *   Agents/scheduled recurring reporters opt out with { dedup: false } at the
 *   _createDocument call site (AutoLoop does).
 *
 * record({title, filePath, source}) → appends to the topic manifest.
 *
 * Zero deps (fs/path/os only). All failures are non-fatal: dedup must never
 * break document creation.
 *
 * [2026-11-11 BIGRAM FIX — Level A of the 3-level dedup hardening]
 * Storm bypass found on 2026-11-11: _tokens() treated each CJK run as ONE
 * opaque token ("AME 收尾計劃" vs "AME 收尾實況" shared ZERO tokens → overlap 0
 * → gate passed → 4th near-identical report in 30 min). Same failure for
 * short latin stems ("ame", "pc", "U3", "w1111") — the [a-z][a-z0-9'-]{3,}
 * regex requires 4+ chars. Fix: CJK runs now contribute sliding character
 * bigrams (收尾計劃 vs 收尾實況 share 收/尾 bigrams → overlap climbs past
 * 0.6), and latin words of 2-3 chars are kept with stop-word filtering.
 * English path is byte-identical to pre-fix behavior; existing 132 manifests
 * keep matching because latin-token overlaps and CJK runs ≥2 chars still
 * produce their bigrams.
 */

const fs = require("fs");
const path = require("path");
const os = require("os");

const DEDUP_HOURS_DEFAULT = 24;
const OVERLAP_THRESHOLD = 0.6;
const SMELL_RE = /\b(final|finalized|v\d+|new|latest)\b|最終|最新版/i;

function _manifestDir() {
  // AME C747: env override so vitest setups can isolate manifests to a temp dir
  // (dedup logic unchanged — only WHERE manifests live when the override is set).
  const override = process.env.YOY_DELIVERABLE_MANIFEST_DIR;
  if (override) return override;
  return path.join(os.homedir(), "YOY", "shared-knowledge", "deliverable-manifests");
}

function _slug(topic) {
  return (
    String(topic)
      .toLowerCase()
      .replace(/[^a-z0-9\u4e00-\u9fff]+/g, "-")
      .replace(/^-+|-+$/g, "")
      .slice(0, 64) || "untitled"
  );
}

// Significant tokens: latin words >=2 chars (drop stop-words/pure numbers so
// "Tokyo 14 Spots FINAL Report v2" ~ "Tokyo 14 Spots Report") or — for CJK —
// sliding character bigrams over each CJK run, since whole-run tokens made
// paraphrased CJK titles ("收尾計劃" vs "收尾實況") share zero tokens and
// bypass the gate [2026-11-11 BIGRAM FIX].
const STOP = new Set([
  "report",
  "reports",
  "the",
  "and",
  "with",
  "for",
  "from",
  "research",
  "docx",
  "pdf",
  "xlsx",
  "pptx",
  "english",
  "chinese",
]);

function _tokens(title) {
  const t = String(title).toLowerCase();
  // Latin: keep words >=2 chars (was >=4). "ame"/"pc"/"u3" now participate;
  // stop-words and pure numbers still dropped.
  const latin = (t.match(/[a-z][a-z0-9'-]{1,}/g) || []).filter((w) => !STOP.has(w));
  const out = new Set(latin);
  // CJK: sliding bigrams per run (runs of 2+ chars). A single-char run falls
  // back to the char itself so it still participates.
  for (const run of t.match(/[\u4e00-\u9fff]{1,}/g) || []) {
    if (run.length === 1) {
      out.add(run);
      continue;
    }
    for (let i = 0; i < run.length - 1; i++) out.add(run.slice(i, i + 2));
  }
  return out;
}

function _overlap(aSet, bSet) {
  if (!aSet.size || !bSet.size) return 0;
  let shared = 0;
  for (const w of aSet) if (bSet.has(w)) shared++;
  return shared / Math.min(aSet.size, bSet.size);
}

// [2026-11-11 A3] Status vocabulary — the words that distinguish a re-titled
// DUPLICATE from its sibling (計劃 vs 實況, FINAL, v5, 深夜驗證版…) carry zero
// topical information. Strip them before the second (stripped) comparison so
// "收尾計劃" ≡ "收尾實況" and "…V5.1" ≡ "…V5.1（深夜驗證版）" score 1.0.
// Topic words (記憶/樓市/主題曲/審計…) are NEVER listed here.
const CJK_STATUS_SUBS = [
  "最終",
  "最新",
  "計劃",
  "实况",
  "實況",
  "實作",
  "完整",
  "完成",
  "更新",
  "報告",
  "总结",
  "總結",
  "交付",
  "解釋",
  "停機",
  "驗證",
  "升級",
  "提案",
  "深夜",
  "版本",
];
const LATIN_STATUS_RE = /^(final|finalized|v\d+|ver|version|new|latest|updated?|rev\d*)$/i;

function _tokensStripped(title) {
  let t = String(title || "").toLowerCase();
  for (const s of CJK_STATUS_SUBS) t = t.split(s).join(" ");
  const latin = (t.match(/[a-z][a-z0-9'-]{1,}/g) || []).filter((w) => !STOP.has(w) && !LATIN_STATUS_RE.test(w));
  const out = new Set(latin);
  // Single-char CJK runs left over after status-substring removal are usually
  // connectors (與/的) — noise, not signal. Only runs >=2 chars bigram here.
  for (const run of t.match(/[\u4e00-\u9fff]{2,}/g) || []) {
    if (run.length === 2) {
      out.add(run);
      continue;
    }
    for (let i = 0; i < run.length - 1; i++) out.add(run.slice(i, i + 2));
  }
  return out;
}

function _loadManifests() {
  const dir = _manifestDir();
  try {
    return fs
      .readdirSync(dir)
      .filter((f) => f.endsWith(".json"))
      .map((f) => {
        try {
          return JSON.parse(fs.readFileSync(path.join(dir, f), "utf8"));
        } catch (_) {
          return null;
        }
      })
      .filter(Boolean);
  } catch (_) {
    return [];
  }
}

function _logTelemetry(event, data) {
  try {
    const line = JSON.stringify({ at: new Date().toISOString(), event, ...data }) + "\n";
    fs.appendFileSync(path.join(_manifestDir(), "telemetry.jsonl"), line);
  } catch (_) {
    /* non-fatal */
  }
}

/**
 * Pre-flight: should this create reuse an existing deliverable?
 * Non-fatal by contract — any internal error returns action "allow".
 */
function _resolveHours(dedupHours) {
  // [2026-11-05 G2 fix] ?? not || — 0 must mean "disable window", not fall back to 24h.
  return Number(dedupHours ?? process.env.YOY_DELIVERABLE_DEDUP_HOURS ?? DEDUP_HOURS_DEFAULT);
}

function _effThreshold() {
  // [2026-11-11 A3] threshold env-tunable without a code change.
  const threshold = Number(process.env.YOY_DELIVERABLE_DEDUP_THRESHOLD ?? OVERLAP_THRESHOLD);
  return Number.isFinite(threshold) ? threshold : OVERLAP_THRESHOLD;
}

function _newestTs(files) {
  return files.reduce((acc, f) => {
    const t = Date.parse(f.at || 0);
    return Number.isFinite(t) && t > acc ? t : acc;
  }, 0);
}

// [D35-F002 2026-11-06] Reuse must point at a REAL file. Temp dirs get
// cleaned, users delete files, manifests survive machine switches. A
// stale entry must fall through to "allow" — never report success on a
// dead path (d35-xlsx-formula-injection caught this: reuse returned a
// vanished tmpdir path with success:true).
function _isAlive(p) {
  try {
    fs.accessSync(p);
    return true;
  } catch (probeErr) {
    console.warn(
      "[deliverable-manifest] reuse-stale-probe:",
      String(p).slice(0, 200),
      String((probeErr && probeErr.message) || probeErr).slice(0, 120),
    );
    return false;
  }
}

/**
 * Per-manifest gate: returns the "reuse" decision when this manifest is a
 * fresh-enough duplicate, else null (caller keeps scanning). ctx carries the
 * precomputed new-title tokens, window, threshold, outPath and the running
 * best-sibling score (mutated here — [A3] telemetry pin).
 */
function _matchForManifest(m, ctx) {
  // [2026-11-11 A3] dual-track: raw bigram tokens OR status-stripped tokens.
  // Either exceeding the gate counts — a re-titled duplicate differs from
  // its sibling ONLY in status vocabulary, which the stripped track erases.
  const sRaw = _overlap(ctx.newTokens, _tokens(m.topic));
  const sStr = _overlap(ctx.newStripped, _tokensStripped(m.topic));
  const sim = Math.max(sRaw, sStr);
  if (sim > ctx.best) ctx.best = sim;
  if (sim < ctx.effThreshold) return null;
  const files = Array.isArray(m.files) ? m.files : [];
  const newest = _newestTs(files);
  const ageH = (ctx.now - newest) / 36e5;
  if (!(newest && ageH <= ctx.hours)) return null;
  const newestFile = files.filter((f) => Date.parse(f.at || 0) === newest)[0];
  const existingPath = newestFile ? newestFile.path : null;
  if (existingPath && !_isAlive(existingPath)) {
    _logTelemetry("reuse-stale", { slug: m.slug, path: String(existingPath).slice(0, 200) });
    return null;
  }
  // [D35-F002 2026-11-06] An explicit, DIFFERENT outPath means the
  // caller wants a distinct artifact at that path — not a duplicate.
  // (outPath was accepted but never consulted before.)
  if (existingPath && ctx.outPath && path.resolve(String(ctx.outPath)) !== path.resolve(String(existingPath))) {
    _logTelemetry("reuse-path-mismatch", { slug: m.slug });
    return null;
  }
  // [W-DEDUP 2026-12-21] SAME outPath === the caller is UPDATING that very file
  // in place. That is exactly what the "reuse" message below tells them to do,
  // yet returning "reuse" blocked it (force:true was the only way through).
  // Same-path is an in-place update, not a duplicate: allow it.
  if (existingPath && ctx.outPath && path.resolve(String(ctx.outPath)) === path.resolve(String(existingPath))) {
    _logTelemetry("reuse-same-path-inplace", { slug: m.slug });
    return null;
  }
  return {
    action: "reuse",
    existingPath,
    matchedTopic: m.topic,
    ageHours: Math.round(ageH * 10) / 10,
    score: Math.round(ctx.best * 100) / 100, // [A3] best sibling similarity
    message:
      `Existing deliverable already covers this topic (${m.topic}, ${Math.round(ageH)}h old): ` +
      `${newestFile ? newestFile.path : "unknown"}. Update that file in place instead of creating a duplicate. ` +
      `To create a new file anyway, retry with force: true.`,
  };
}

/**
 * Pre-flight: should this create reuse an existing deliverable?
 * Non-fatal by contract — any internal error returns action "allow".
 */
function check({ title, outPath, dedupHours, force } = {}) {
  try {
    // [2026-11-11 A3] force was documented ("retry with force: true") since
    // 2026-11-05 but never implemented — no escape hatch existed at all.
    if (force === true) {
      _logTelemetry("force-override", { title: String(title || "").slice(0, 120) });
      return { action: "allow", forced: true };
    }
    const hours = _resolveHours(dedupHours);
    if (!Number.isFinite(hours)) return { action: "allow" };
    if (title && SMELL_RE.test(String(title))) {
      _logTelemetry("final-smell", { title: String(title).slice(0, 120) });
    }
    const ctx = {
      newTokens: _tokens(title),
      newStripped: _tokensStripped(title),
      now: Date.now(),
      hours,
      effThreshold: _effThreshold(),
      outPath,
      best: 0, // [A3] report the best sibling score for telemetry/pins
    };
    for (const m of _loadManifests()) {
      const hit = _matchForManifest(m, ctx);
      if (hit) return hit;
    }
    return { action: "allow" };
  } catch (_) {
    return { action: "allow" };
  }
}

/**
 * Post-success: record the delivered file under its topic manifest.
 * Best-effort — never throws.
 */
function record({ title, filePath, source } = {}) {
  try {
    if (!title || !filePath) return false;
    const dir = _manifestDir();
    fs.mkdirSync(dir, { recursive: true });
    const slug = _slug(title);
    const file = path.join(dir, slug + ".json");
    let m = { slug, topic: String(title), files: [], updatedAt: null };
    try {
      m = { ...m, ...JSON.parse(fs.readFileSync(file, "utf8")) };
    } catch (readErr) {
      // [W1110-A69] ENOENT = normal first record for this topic (m stays the
      // seed manifest — fresh-start semantics unchanged). Anything else
      // (corrupt JSON, EACCES) previously vanished silently, resetting the
      // dedup history with zero trail — leave a bounded warn so report-storm
      // regressions are diagnosable. Never throws either way.
      // Restored verbatim 2026-11-13 (C974): 109abdb2f rewrote record() and
      // dropped this W1110 trail — real observability regression, not drift.
      if (!readErr || readErr.code !== "ENOENT") {
        console.warn(
          "[deliverable-manifest] record-read-fresh:",
          String(file).slice(0, 200),
          String((readErr && readErr.message) || readErr).slice(0, 120),
        );
      }
    }
    m.files = Array.isArray(m.files) ? m.files : [];
    m.files.push({
      path: String(filePath),
      title: String(title),
      source: source || "unknown",
      at: new Date().toISOString(),
    });
    if (m.files.length > 50) m.files = m.files.slice(-50);
    m.updatedAt = new Date().toISOString();
    fs.writeFileSync(file, JSON.stringify(m, null, 2));
    return true;
  } catch (_) {
    return false;
  }
}

/**
 * [2026-11-11 B] Standing dedup ledger for the system prompt.
 *
 * G2 only guards the instant of create_*; it cannot stop a FRESH session from
 * DECIDING to write report #2 for a topic that already shipped. A restart loop
 * is exactly that: new session sees an in-flight task, feels obliged to emit a
 * 完成報告, and re-titles the same content (score 0.00 against every sibling —
 * "清理 + PR 整合完成報告" was a real case). This block makes "already
 * delivered" visible on EVERY turn so the decision never happens.
 *
 * Returns "" when there is nothing recent — the prompt must never gain noise.
 * Never throws (corrupt dir → ""), best-effort like everything here.
 */
function recentForContext({ hours = 24, max = 10 } = {}) {
  try {
    const now = Date.now();
    const rows = [];
    for (const m of _loadManifests()) {
      const files = Array.isArray(m.files) ? m.files : [];
      const newest = files.filter((f) => {
        const t = Date.parse(f.at || 0);
        return Number.isFinite(t) && (now - t) / 36e5 <= hours;
      });
      if (!newest.length) continue;
      const last = newest[newest.length - 1];
      const alive = (() => {
        try {
          fs.accessSync(last.path);
          return true;
        } catch (_) {
          return false;
        }
      })();
      rows.push({
        topic: m.topic,
        path: last.path,
        ageH: Math.max(0, Math.round((now - Date.parse(last.at)) / 36e5)),
        alive,
      });
    }
    if (!rows.length) return "";
    rows.sort((a, b) => a.ageH - b.ageH);
    const lines = rows
      .slice(0, max)
      .map((r) => `- ${r.topic} → ${r.path}（${r.ageH}h 前${r.alive ? "" : "，檔案已不存在"}）`);
    return (
      "── DEDUP LEDGER（最近 " +
      hours +
      "h 已交付嘅檔案 — 只准更新該檔，禁止再開同題新檔）──\n" +
      lines.join("\n") +
      "\n（要另開新檔必須有實質新內容，同埋喺 create 呼叫加 force: true）"
    );
  } catch (_) {
    return "";
  }
}

module.exports = { check, record, recentForContext, _slug, _tokens, _tokensStripped, _overlap };
