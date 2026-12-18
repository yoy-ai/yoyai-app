#!/usr/bin/env node
/**
 * STEP 3 — DCI memory fact-op baseline (ADD / UPDATE / DELETE / NOOP)
 *
 * Purpose: measure what the CURRENT FactIndex actually does with the four
 * canonical memory operations, so any later improvement has a number to beat.
 * Read-only: instantiates FactIndex in-memory, never touches disk stores.
 *
 * Output: JSON metrics on stdout.
 */
const path = require("path");
const { FactIndex } = require(path.join(__dirname, "..", "src/memory-dci-pure/fact-extractor.js"));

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

const f = (subject, predicate, object, category, date) => ({ subject, predicate, object, category, date });

// ── Scenario A: ADD — 20 distinct facts, one session ──────────────────
const ADD_SET = [
  f("Boss", "lives in", "Sydney", "personal", "2026-01-10"),
  f("Boss", "works as", "director", "work", "2026-01-11"),
  f("Boss", "uses", "Mac mini 1", "work_project", "2026-02-01"),
  f("Boss", "prefers", "Cantonese responses", "preference", "2026-02-02"),
  f("Boss", "owns", "Liteco", "work_project", "2026-02-03"),
  f("Grace", "manages", "Mac mini 2", "work_project", "2026-03-01"),
  f("David", "manages", "Mac mini 1", "work_project", "2026-03-02"),
  f("Brian", "works on", "chatroom pipeline", "work_project", "2026-03-03"),
  f("Boss", "timezone is", "Australia/Sydney", "personal", "2026-03-04"),
  f("Boss", "email is", "andy@liteco.com.au", "personal", "2026-03-05"),
  f("Hugo", "handles", "Windows builds", "work_project", "2026-03-06"),
  f("Fay", "handles", "self-audit", "work_project", "2026-03-07"),
  f("Boss", "status is", "beta", "work_task", "2026-03-08"),
  f("Ivan", "tests", "app control", "work_project", "2026-03-09"),
  f("Boss", "banker is", "Commonwealth", "personal", "2026-03-10"),
  f("Boss", "car is", "Tesla", "personal", "2026-03-11"),
  f("Boss", "piano level is", "intermediate", "hobby", "2026-03-12"),
  f("Boss", "diet is", "low carb", "health", "2026-03-13"),
  f("Gina", "is", "assistant", "personal", "2026-03-14"),
  f("Jon", "gives", "business advice", "work_project", "2026-03-15"),
];

function countDuplicates(facts) {
  const seen = new Map();
  let dupes = 0;
  for (const x of facts) {
    const k = [x.subject, x.predicate, x.object, x.date].map((v) => String(v || "").toLowerCase().trim()).join("|");
    if (seen.has(k)) dupes++;
    seen.set(k, true);
  }
  return dupes;
}

function countContradictions(facts) {
  // same subject+predicate, different object, same-ish (non-exempt) category
  const EXEMPT = new Set(["event", "travel", "history", "schedule", "milestone"]);
  const groups = new Map();
  for (const x of facts) {
    if (!x.subject || !x.predicate) continue;
    if (EXEMPT.has(String(x.category || "").toLowerCase())) continue;
    const k = x.subject.toLowerCase().trim() + "|" + x.predicate.toLowerCase().trim();
    if (!groups.has(k)) groups.set(k, new Set());
    groups.get(k).add(String(x.object || "").toLowerCase().trim());
  }
  let n = 0;
  for (const objs of groups.values()) if (objs.size > 1) n++;
  return n;
}

// ── A: ADD ─────────────────────────────────────────────────────────────
const idxA = mkIndex();
idxA.addFacts("s-add", ADD_SET.map((x) => ({ ...x })), "2026-03-15");
const A = {
  ingested: ADD_SET.length,
  indexed: idxA._facts.length,
  duplicates: countDuplicates(idxA._facts),
  contradictionKeys: countContradictions(idxA._facts),
  lossRate: +(1 - idxA._facts.length / ADD_SET.length).toFixed(4),
};

// ── B: NOOP — same facts restated across 5 turns (idempotency test) ───
const idxB = mkIndex();
for (let turn = 1; turn <= 5; turn++) {
  idxB.addFacts("s-noop-" + turn, ADD_SET.map((x) => ({ ...x })), "2026-03-15");
}
const B = {
  turns: 5,
  ingested: ADD_SET.length * 5,
  indexed: idxB._facts.length,
  expectedIfIdempotent: ADD_SET.length,
  duplicates: countDuplicates(idxB._facts),
  inflationFactor: +(idxB._facts.length / ADD_SET.length).toFixed(2),
  idempotent: idxB._facts.length === ADD_SET.length,
};

// ── C: UPDATE — correction in a later session ─────────────────────────
const idxC = mkIndex();
idxC.addFacts("s-c1", [f("Boss", "lives in", "Sydney", "personal", "2026-01-10")], "2026-01-10");
idxC.addFacts("s-c2", [f("Boss", "lives in", "Melbourne", "personal", "2026-09-01")], "2026-09-01");
const cResults = idxC.search("lives in", 10);
const cLive = cResults.filter((x) => !x.superseded);
const cDead = cResults.filter((x) => x.superseded);
const C = {
  stored: idxC._facts.length,
  retrieved: cResults.length,
  live: cLive.map((x) => x.object),
  superseded: cDead.map((x) => ({ object: x.object, supersededWith: x.supersededWith })),
  updateWorks: cLive.length === 1 && cLive[0].object === "Melbourne" && cDead.length === 1,
};

// ── D: DELETE — explicit retraction ───────────────────────────────────
const idxD = mkIndex();
idxD.addFacts("s-d1", [f("Boss", "car is", "Tesla", "personal", "2026-01-01")], "2026-01-01");
// Retraction expressed the way a user would say it — no fact-level delete API exists.
idxD.addFacts("s-d2", [f("Boss", "car is", "none", "personal", "2026-06-01")], "2026-06-01");
const dResults = idxD.search("car", 10);
const D = {
  stored: idxD._facts.length,
  retrieved: dResults.length,
  liveObjects: dResults.filter((x) => !x.superseded).map((x) => x.object),
  supersededObjects: dResults.filter((x) => x.superseded).map((x) => x.object),
  factLevelDeleteApi: typeof idxD.deleteFact === "function" || typeof idxD.removeFact === "function",
  sessionLevelDeleteApi: typeof idxD._removeSession === "function",
  retractionSoftened: dResults.some((x) => x.superseded && x.object === "Tesla"),
};

// ── E: DELETE via session removal (the only hard delete that exists) ──
const idxE = mkIndex();
idxE.addFacts("s-e1", ADD_SET.map((x) => ({ ...x })), "2026-03-15");
const beforeE = idxE._facts.length;
idxE._removeSession("s-e1");
const E = { before: beforeE, after: idxE._facts.length, hardDeleteWorks: idxE._facts.length === 0 };

const out = {
  generatedAt: new Date().toISOString(),
  module: "src/memory-dci-pure/fact-extractor.js",
  ADD: A,
  NOOP: B,
  UPDATE: C,
  DELETE_soft: D,
  DELETE_hard: E,
  summary: {
    addLossless: A.lossRate === 0,
    noopIdempotent: B.idempotent,
    updateSupersedes: C.updateWorks,
    hardDeleteAvailable: E.hardDeleteWorks,
    softDeleteAvailable: D.retractionSoftened,
  },
};

console.log(JSON.stringify(out, null, 2));
