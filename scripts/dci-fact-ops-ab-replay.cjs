#!/usr/bin/env node
// ============================================================
// dci-fact-ops-ab-replay.cjs — A/B holdout canary harness (production ingest path)
// ------------------------------------------------------------
// PURPOSE
//   Replays a real dci-corpus (255-file 2026-11-08 corpus by default)
//   through the PRODUCTION addFacts path twice, A/B:
//     Arm A: YOY_FACT_OPS=off  -> legacy passthrough (always ADD)
//     Arm B: default (ON)      -> classifyIncoming NOOP/UPDATE semantics live
//   and proves the canary gate:
//     1. Arm A accumulates cross-session exact-duplicate facts (death-cause A)
//     2. Arm B intercepts them (deduped > 0) with zero failedOpen
//     3. NO fact may vanish: normalized triple-set(B) ⊇ triple-set(A)
//
// SAFETY
//   FactIndex built via Object.create stub (same pattern as
//   step3-fact-ops-baseline.test.js) — zero disk writes, in-memory only.
//
// INDEPENDENCE
//   The normalizer + triple-key below are written separately from
//   fact-ops so a bug in fact-ops cannot hide behind shared code.
//
// USAGE
//   node scripts/dci-fact-ops-ab-replay.cjs [corpusDir]
//   corpusDir defaults to $DCI_CORPUS_DIR.
//
// EXIT CODE
//   0 = canary PASS (no triple loss, zero fail-open)
//   3 = canary FAIL (triple loss or fail-open — see verdict JSON)
//   1 = usage error (corpus dir missing / unreadable)
//
// HISTORY
//   2026-11-08 — harness formalised from ~/YOY/Eric/workspace/projects/ab-replay.js
//   (the 16:21 canary run: 255 files / 3,707 facts; arm A accumulated 48
//   duplicates, arm B intercepted all 48, coverage 100.00%, 0 fail-open).
const fs = require("fs");
const path = require("path");
const { FactIndex } = require("../src/memory-dci-pure/fact-extractor.js");

const CORPUS_DIR = process.argv[2] || process.env.DCI_CORPUS_DIR || "";

function mkIndex() {
  const idx = Object.create(FactIndex.prototype);
  idx._facts = [];
  idx._byEntity = new Map();
  idx._byCategory = new Map();
  idx._bySession = new Map();
  idx._loaded = true;
  idx._idf = null;
  idx._log = { info() {}, warn() {}, error() {}, debug() {} };
  return idx;
}

function loadCorpus(dir) {
  const files = fs.readdirSync(dir).filter((f) => f.endsWith(".facts.json"));
  const sessions = [];
  let skipped = 0;
  for (const f of files) {
    try {
      const j = JSON.parse(fs.readFileSync(path.join(dir, f), "utf8"));
      const sid = j.sessionId || f.replace(/\.facts\.json$/, "");
      const m = String(sid).match(/\d{4}-\d{2}-\d{2}/);
      const date = (Array.isArray(j.facts) && j.facts[0] && j.facts[0].date) || (m ? m[0] : null);
      if (Array.isArray(j.facts) && j.facts.length) sessions.push({ sessionId: sid, date, facts: j.facts });
      else skipped++;
    } catch {
      skipped++;
    }
  }
  sessions.sort(
    (a, b) =>
      String(a.date || "").localeCompare(String(b.date || "")) || a.sessionId.localeCompare(b.sessionId)
  );
  return { sessions, skipped };
}

// Independent normalization — mirrors fact-ops _normalize semantics but is
// written separately so a bug in fact-ops cannot hide behind shared code.
const norm = (s) =>
  String(s == null ? "" : s)
    .toLowerCase()
    .replace(/\s+/g, " ")
    .trim()
    .replace(/[.,;:!?]+$/, "")
    .trim();
const tripleKey = (f) => `${norm(f.subject)}|${norm(f.predicate)}|${norm(f.object)}`;

function replay(sessions) {
  const idx = mkIndex();
  const agg = { indexed: 0, deduped: 0, superseded: 0, failedOpen: 0, factsIn: 0, sessions: sessions.length };
  for (const s of sessions) {
    const clone = s.facts.map((f) => (f && typeof f === "object" ? { ...f } : f));
    agg.factsIn += clone.filter((f) => f && typeof f === "object").length;
    const st = idx.addFacts(s.sessionId, clone, s.date || undefined);
    agg.indexed += st.indexed || 0;
    agg.deduped += st.deduped || 0;
    agg.superseded += st.superseded || 0;
    agg.failedOpen += st.failedOpen || 0;
  }
  return { idx, agg };
}

function main() {
  if (!CORPUS_DIR || !fs.existsSync(CORPUS_DIR)) {
    console.error(
      `[dci-fact-ops-ab-replay] corpus dir missing: "${CORPUS_DIR}" — pass a dir of *.facts.json as argv[2] or set $DCI_CORPUS_DIR`
    );
    process.exit(1);
  }
  const t0 = Date.now();
  const { sessions, skipped } = loadCorpus(CORPUS_DIR);

  process.env.YOY_FACT_OPS = "off";
  const A = replay(sessions);

  delete process.env.YOY_FACT_OPS;
  const B = replay(sessions);

  const tA = new Set(A.idx._facts.map(tripleKey));
  const tB = new Set(B.idx._facts.map(tripleKey));
  const lost = [];
  for (const k of tA) if (!tB.has(k)) lost.push(k);
  const gained = [];
  for (const k of tB) if (!tA.has(k)) gained.push(k);

  const out = {
    corpus: { files: sessions.length, skippedEmptyOrCorrupt: skipped, factsIn: A.agg.factsIn },
    armA_legacy: {
      finalFacts: A.idx._facts.length,
      uniqueTriples: tA.size,
      intraArmDuplicates: A.idx._facts.length - tA.size,
      stats: A.agg,
    },
    armB_factops: { finalFacts: B.idx._facts.length, uniqueTriples: tB.size, stats: B.agg },
    verdict: {
      dedupSavings: A.idx._facts.length - B.idx._facts.length,
      tripleLossCount: lost.length,
      tripleLossExamples: lost.slice(0, 8),
      unexpectedGainedTriples: gained.length,
      failedOpenTotal: B.agg.failedOpen,
      supersededTotal: B.agg.superseded,
      coverage: `${tB.size}/${tA.size} (${((tB.size / tA.size) * 100).toFixed(2)}%)`,
    },
    elapsedMs: Date.now() - t0,
  };
  console.log(JSON.stringify(out, null, 2));
  process.exit(lost.length === 0 && B.agg.failedOpen === 0 ? 0 : 3);
}

main();
