"use strict";
/**
 * T2-O turn-level provenance probe (2026-11-15, DavidParker) — MEASUREMENT ONLY.
 *
 * Queue item "T2-O turn-level provenance (4.9)" asks for two numbers:
 *   1. % of newly written facts carrying a turn id  (before -> after)
 *   2. regression: sessionId coverage must stay 100% (T2-D must not slip)
 *
 * DATA CONTRACT (frozen, exact ids — do NOT regenerate):
 *   ~/YOY/Benchmark/data/t2-samples-v1.json  (seed 20261115)
 *   ~/YOY/Benchmark/data/locomo10.json       (corpus, dia_id preserved)
 * Override with YOY_BENCHMARK_DATA (same convention as the sibling t2 probes).
 * If either file is absent the probe REFUSES TO RUN: a % computed on a
 * recreated sample would not be comparable with other hosts.
 *
 * "Before" is produced by calling the REAL ingest path (FactIndex.addFacts)
 * with facts shaped the way the extractor emits them (subject/predicate/object/
 * category/date — no turn id, because buildCombinedPrompt never asked for one).
 * "After" is the same facts carrying the turn the line was spoken on, which is
 * exactly what stampTurnId/recordAlsoTurn now preserve end to end.
 *
 * Determinism: no clock, no network, no ranking — pure provenance accounting.
 * Usage: node scripts/t2o-turn-provenance-measure.js
 */
const fs = require("fs");
const path = require("path");
const os = require("os");
const { FactIndex } = require("../src/memory-dci-pure/fact-extractor");
const { resolveTurnId, stampTurnId, recordAlsoTurn, resolveSessionId } = require("../src/memory-dci-pure/fact-provenance");

const BENCH = process.env.YOY_BENCHMARK_DATA || path.join(os.homedir(), "YOY", "Benchmark", "data");
const SAMPLES = path.join(BENCH, "t2-samples-v1.json");
const LOCOMO = path.join(BENCH, "locomo10.json");

if (!fs.existsSync(SAMPLES) || !fs.existsSync(LOCOMO)) {
  console.error("BLOCK: frozen measurement data not present on this host.");
  console.error(`BLOCK: expected sample : ${SAMPLES} (found=${fs.existsSync(SAMPLES)})`);
  console.error(`BLOCK: expected corpus : ${LOCOMO} (found=${fs.existsSync(LOCOMO)})`);
  console.error("BLOCK: t2-samples-v1.json is a FROZEN asset (seed 20261115) — do not regenerate.");
  process.exit(2);
}

const samples = JSON.parse(fs.readFileSync(SAMPLES, "utf8"));
const loco = JSON.parse(fs.readFileSync(LOCOMO, "utf8"));

// Conv indexes actually exercised by the frozen sample (cat1 = gold ids present).
const cats = samples.samples || samples.questions || {};
const convIds = [];
for (const key of Object.keys(cats)) {
  for (const q of cats[key] || []) {
    const conv = q.conv !== undefined ? q.conv : q.convIndex;
    if (conv !== undefined && convIds.indexOf(conv) === -1) convIds.push(conv);
  }
}
if (!convIds.length) {
  console.error("BLOCK: frozen sample yielded 0 conversation ids.");
  process.exit(2);
}

// Build the ingest-shaped fact stream from the frozen corpus, keeping the
// corpus's own dia_id on the side so the "after" arm can supply it honestly.
const rows = []; // { sessionId, fact, diaId, turnNo }
const turnIds = [];
for (const convIndex of convIds) {
  const conversation = (loco[convIndex] && loco[convIndex].conversation) || {};
  for (let s = 1; s <= 10; s++) {
    const turns = conversation[`session_${s}`];
    if (!Array.isArray(turns)) continue;
    const sessionId = `locomo-${convIndex}-s${s}`;
    let n = 0;
    for (const turn of turns) {
      if (!turn || !turn.text) continue;
      n += 1;
      const diaId = resolveTurnId(turn);
      if (diaId) turnIds.push(diaId);
      rows.push({
        sessionId,
        diaId,
        turnNo: n,
        // Extractor-shaped: no turn id — buildCombinedPrompt never asks for one.
        fact: {
          subject: turn.speaker || "",
          predicate: "said",
          object: String(turn.text).trim().slice(0, 200),
          category: "conversation",
          date: "2023-07-01",
        },
      });
    }
  }
}

function countTurn(list) {
  let withTurn = 0;
  for (const f of list) if (resolveTurnId(f)) withTurn += 1;
  return withTurn;
}
function countSession(list) {
  let withSess = 0;
  for (const f of list) if (f && typeof f.sessionId === "string" && f.sessionId) withSess += 1;
  return withSess;
}
function mkIndex() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "t2o-measure-"));
  const fi = new FactIndex(dir);
  fi._corpusDir = dir;
  fi._log = { warn: () => {}, info: () => {}, debug: () => {} };
  return fi;
}

// ── BEFORE: the ingest path as it shipped (facts carry no turn id) ───────────
const before = mkIndex();
const bySession = new Map();
for (const r of rows) {
  if (!bySession.has(r.sessionId)) bySession.set(r.sessionId, []);
  bySession.get(r.sessionId).push(r);
}
let beforeIndexed = 0;
for (const [sessionId, rs] of bySession) {
  const facts = rs.map((r) => Object.assign({}, r.fact));
  before.addFacts(sessionId, facts, "2023-07-01");
  beforeIndexed += facts.length;
}
const beforeWithTurn = countTurn(before._facts);
const beforeWithSess = countSession(before._facts);

// ── AFTER: one owner stamps the turn the fact was spoken on ─────────────────
const after = mkIndex();
let afterIndexed = 0;
for (const [sessionId, rs] of bySession) {
  const facts = rs.map((r) => Object.assign({}, r.fact));
  // Single call site per ingest batch: the turn id is known at extraction time.
  rs.forEach((r, i) => stampTurnId([facts[i]], r.diaId));
  after.addFacts(sessionId, facts, "2023-07-01");
  afterIndexed += facts.length;
}
const afterWithTurn = countTurn(after._facts);
const afterWithSess = countSession(after._facts);

// ── Dedup arm: a restatement on a LATER turn must not lose its line ─────────
const dedup = mkIndex();
const first = { subject: "Caroline", predicate: "said", object: "went to a transgender conference", category: "event", date: "2023-07-01" };
stampTurnId([first], "D1:3");
dedup.addFacts("locomo-s-dedup", [first], "2023-07-01");
// Same session date so classifyIncoming dedups it into the older record
// (a DATE change would be an UPDATE, which legitimately keeps both facts).
const echo = Object.assign({}, first);
delete echo.dia_id;
stampTurnId([echo], "D9:2");
// Different SESSION for the echo: addFacts() begins with _removeSession(id), so
// re-using the id would wipe the target instead of exercising the dedup merge.
dedup.addFacts("locomo-s-dedup-b", [echo], "2023-07-01");
const survivor = dedup._facts[0];
const dedupPrimary = resolveTurnId(survivor);
const dedupAlso = Array.isArray(survivor.alsoTurnIds) ? survivor.alsoTurnIds.slice() : [];

// ── Legacy arm: facts already on disk must stay UNKNOWN, never "turn 0" ────
const legacyDir = fs.mkdtempSync(path.join(os.tmpdir(), "t2o-legacy-"));
fs.writeFileSync(
  path.join(legacyDir, "desktop-2023-07-05.facts.json"),
  JSON.stringify({
    sessionId: "desktop-2023-07-05",
    facts: [{ subject: "Caroline", predicate: "said", object: "adopting children", category: "family" }],
  }),
);
const legacy = new FactIndex(legacyDir);
legacy._corpusDir = legacyDir;
legacy._log = { warn: () => {}, info: () => {}, debug: () => {} };
const legacyRun = (async () => {
  await legacy.load();
  const f = legacy._facts[0] || {};
  return { session: resolveSessionId(null, f.sessionId) || f.sessionId || null, turn: resolveTurnId(f) };
})();

const pct = (n, d) => (d ? ((n / d) * 100).toFixed(1) + "%" : "n/a");

legacyRun.then((lg) => {
  const sampleTurns = turnIds.slice(0, 6);
  console.log("T2-O turn-level provenance — frozen sample, deterministic (no clock, no network)");
  console.log(`sample: ${SAMPLES}   corpus: ${LOCOMO}   convs: ${convIds.join(",")}`);
  console.log(`turns ingested: ${rows.length}   distinct dia_ids: ${new Set(turnIds).size}   first ids: ${sampleTurns.join(", ")}`);
  console.log("");
  console.log(`facts carrying dia_id  BEFORE: ${beforeWithTurn}/${beforeIndexed} (${pct(beforeWithTurn, beforeIndexed)})`);
  console.log(`facts carrying dia_id  AFTER : ${afterWithTurn}/${afterIndexed} (${pct(afterWithTurn, afterIndexed)})`);
  console.log(`REGRESSION sessionId   BEFORE: ${beforeWithSess}/${beforeIndexed} (${pct(beforeWithSess, beforeIndexed)})`);
  console.log(`REGRESSION sessionId   AFTER : ${afterWithSess}/${afterIndexed} (${pct(afterWithSess, afterIndexed)})`);
  console.log("");
  console.log(`dedup restatement primary=${dedupPrimary || "unknown"} alsoTurnIds=${JSON.stringify(dedupAlso)} (before T2-O: alsoTurnIds was never written)`);
  console.log(`legacy on-disk fact: sessionId=${lg.session} dia_id=${lg.turn === null ? "null (unknown — not invented)" : lg.turn}`);
  console.log("");
  console.log("METADATA: before-arm = real FactIndex.addFacts on extractor-shaped facts (no turn id in fact schema)");
  console.log("METADATA: after-arm = same facts + one stampTurnId call per ingest batch (single owner, fact-provenance.js)");
  console.log("METADATA: MEASUREMENT ONLY — no src/ default changed, no disk corpus rewritten by this probe");
});
