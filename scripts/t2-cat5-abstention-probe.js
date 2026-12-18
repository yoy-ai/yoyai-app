"use strict";
/**
 * T2-M cat-5 abstention probe (2026-11-15, Fay beat 11:25) — MEASUREMENT ONLY.
 *
 * Queue: "build the cat-5 measurement that can actually fire." T2-L (#3031)
 * proved the probe family NEVER reaches the empty path — rankFacts always
 * returns facts for real-word queries (ubiquitous-term soft bucket + floor
 * rescue), so the withdrawn T2-A "0/60 -> 60/60" number was unbacked.
 *
 * WHY PURE-NONCE QUERIES ARE THE ONLY MECHANICAL GUARANTEE:
 *   The abstention contract (tools.js _abstentionContract, single owner of
 *   thin + empty branches) attaches iff matchingFacts.length === 0. Any query
 *   containing a corpus word keeps >=1 fact alive via the O1 soft-bucket
 *   rescue. So an empty-set query must have EVERY token absent from the
 *   corpus vocabulary — including as a SUBSTRING of any haystack token
 *   (scoreFact matches by .includes()). This probe therefore builds pure
 *   nonce queries and MACHINE-VERIFIES each token (exact + substring) against
 *   the full corpus vocabulary before use, regenerating deterministically on
 *   collision. Zero-fact is then a proof, not a hope.
 *
 * Deliverables (queue spec):
 *   (1) queries guaranteed to yield ZERO verified facts on a corpus that
 *       still holds real conversations            -> PATH A + vocab gate
 *   (2) refusal contract appears in the answer path EXACTLY ONCE
 *                                                  -> PATH B regex count
 *   (3) OVER-REFUSAL guard: >= 20 fact-bearing questions where facts EXIST
 *       and the answer must NOT refuse             -> 20 frozen (10 cat1 + 10 cat4)
 *   (4) refusal-rate on empty-set + false-refusal-rate on fact-bearing -> table
 *
 * Corpus: locomo10.json, fixed loader (EVERY session_* key — PR3028/#3027
 * lesson: hardcoded 1..10 faked "fact missing" 13/20). Facts seeded into the
 * REAL FactIndex + turns into the REAL DCIStore; memory_search runs through
 * DCITools (semantic/summarizer absent -> deterministic, same precedent as
 * evals/t2a-cat5-contract-probe.js v2).
 *
 * Usage: node scripts/t2-cat5-abstention-probe.js [--json out.json]
 */
const fs = require("fs");
const path = require("path");
const os = require("os");
const crypto = require("crypto");
const ranker = require("../src/memory-dci-pure/relevance-ranker.js");
const { resolveTurnId } = require("../src/memory-dci-pure/fact-provenance.js");
const { DCIStore } = require("../src/memory-dci-pure/store.js");
const { DCITools } = require("../src/memory-dci-pure/tools.js");
const { FactIndex } = require("../src/memory-dci-pure/fact-extractor.js");

const BENCH = process.env.YOY_BENCHMARK_DATA || path.join(os.homedir(), "YOY/Benchmark/data");
const SAMPLES = path.join(BENCH, "t2-samples-v1.json");
const LOCOMO = path.join(BENCH, "locomo10.json");
const REFUSAL = /don't have (any|a) record/gi;
const MONTHS = { Jan: 1, Feb: 2, Mar: 3, Apr: 4, May: 5, Jun: 6, Jul: 7, Aug: 8, Sep: 9, Oct: 10, Nov: 11, Dec: 12 };

function parseDate(str) {
  const m = /(\d{1,2})\s+([A-Z][a-z]{2})[a-z]*,?\s+(\d{4})/.exec(String(str || ""));
  if (!m) return "2023-01-01";
  const mm = String(MONTHS[m[2]] || 1).padStart(2, "0");
  return `${m[3]}-${mm}-${String(m[1]).padStart(2, "0")}`;
}

function paraDateMs(raw) {
  const m = String(raw || "").match(/(\d{1,2}\s+[A-Za-z]+,?\s+\d{4})/);
  if (!m) return null;
  const t = Date.parse(m[1].replace(/,/g, ""));
  return Number.isNaN(t) ? null : t;
}

/** PR3028 fixed loader: EVERY session_* key (byte-faithful to #3031 harness). */
function sessionsOf(conv) {
  const cv = conv.conversation || {};
  const out = [];
  for (const key of Object.keys(cv)) {
    if (!/^session_\d+$/.test(key)) continue;
    const turns = cv[key];
    if (!Array.isArray(turns)) continue;
    out.push({ key, turns, dateMs: paraDateMs(cv[key + "_date_time"]), dateStr: parseDate(cv[key + "_date_time"]) });
  }
  return out;
}

function factsFromSession(turns, dateMs, dateStr) {
  const facts = [];
  for (const turn of turns) {
    if (!turn || !turn.text) continue;
    facts.push({
      subject: turn.speaker || "",
      predicate: "said",
      object: String(turn.text).trim(),
      category: "conversation",
      // STRING date, exactly what production saveConversation persists —
      // FactIndex sorts with .localeCompare and rankFacts parses either.
      date: dateStr || (dateMs ? new Date(dateMs).toISOString().slice(0, 10) : null),
      dia_id: resolveTurnId(turn),
    });
  }
  return facts;
}

/** Vocabulary over EVERY fact haystack AND every raw turn — the exact texts
 * scoreFact/grep can match against. Normalisation mirrors queryTerms. */
function buildVocab(raw, allFacts) {
  const vocab = new Set();
  const add = (s) => {
    for (const w of String(s).toLowerCase().match(/[\w\u4e00-\u9fff]+/g) || []) {
      const t = w.replace(/[?!.,;:'"'")+-]+$/g, "");
      if (t.length >= 2 || /[\u4e00-\u9fff]/.test(t)) vocab.add(t);
    }
  };
  for (const f of allFacts) add(`${f.subject} ${f.predicate} ${f.object} ${f.category}`);
  for (const conv of raw) for (const s of sessionsOf(conv)) for (const t of s.turns) add(t && t.text);
  return vocab;
}

function oovClean(token, vocab) {
  if (vocab.has(token)) return false;
  for (const w of vocab) if (w.includes(token)) return false; // substring safety
  return true;
}

function makeNonceQuery(id, attempt, vocab) {
  const nonces = [];
  for (let j = 0; j < 3; j++) {
    const h = crypto.createHash("sha256").update(`${id}:${attempt}:${j}`).digest("hex");
    nonces.push("zq" + h.slice(0, 10));
  }
  return { query: nonces.join(" "), nonces };
}

async function main() {
  const samples = JSON.parse(fs.readFileSync(SAMPLES, "utf8"));
  const raw = JSON.parse(fs.readFileSync(LOCOMO, "utf8"));
  const flat = Array.isArray(samples.questions)
    ? samples.questions
    : Object.values(samples.samples || {}).flat();
  const cat5 = flat.filter((q) => String(q.category) === "5");
  const wide = process.argv.includes("--wide");
  const nPerCat = wide ? 20 : 10;
  const guard = [
    ...flat.filter((q) => String(q.category) === "1").slice(0, nPerCat),
    ...flat.filter((q) => String(q.category) === "4").slice(0, nPerCat),
  ];

  // Whole-corpus facts, fixed loader, EVERY conversation (T2-H lesson).
  const allFacts = [];
  for (const conv of raw) for (const s of sessionsOf(conv)) allFacts.push(...factsFromSession(s.turns, s.dateMs, s.dateStr));
  const vocab = buildVocab(raw, allFacts);

  // ---- (1) Build + machine-verify OOV queries --------------------------------
  const oovQueries = [];
  let regen = 0;
  for (const q of cat5) {
    let attempt = 0, ok = false, built = null;
    while (attempt < 50 && !ok) {
      built = makeNonceQuery(q.id, attempt, vocab);
      ok = built.nonces.every((n) => oovClean(n, vocab));
      if (!ok) { attempt++; regen++; }
    }
    if (!ok) throw new Error(`cannot build OOV query for ${q.id}`);
    oovQueries.push({ id: q.id, query: built.query });
  }

  // ---- PATH A: ranker-direct empty-set guarantee on the FULL corpus ----------
  let pathAEmpty = 0;
  const pathAFails = [];
  for (const { id, query } of oovQueries) {
    const ranked = ranker.rankFacts(allFacts, query, { limit: 8 });
    if (ranked.length === 0) pathAEmpty++;
    else pathAFails.push(id);
  }

  // ---- PATH B: the REAL answer path (store + FactIndex + DCITools) -----------
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "t2m-probe-"));
  const store = new DCIStore(tmp);
  await store.init();
  const fi = new FactIndex(tmp);
  await fi.load(); // empty dir -> clean start
  for (let ci = 0; ci < raw.length; ci++) {
    const conv = raw[ci];
    for (const s of sessionsOf(conv)) {
      const sessionId = `c${ci}-${s.key}`;
      fi.addFacts(sessionId, factsFromSession(s.turns, s.dateMs, s.dateStr), s.dateStr);
      for (let i = 0; i < s.turns.length; i += 2) {
        await store.saveConversation({
          sessionId: `${sessionId}-p${i}`,
          userMessage: s.turns[i].text,
          aiMessage: s.turns[i + 1] ? s.turns[i + 1].text : "",
          date: s.dateStr,
        });
      }
    }
  }
  const tools = new DCITools(store, null, null); // semantic/summarizer absent -> deterministic
  tools.setFactIndex(fi);

  // (2) empty-set: contract EXACTLY ONCE
  const bRows = [];
  let bOnce = 0, branchEmpty = 0, branchThin = 0;
  for (const { id, query } of oovQueries) {
    let out = "";
    try { out = String(await tools.executeTool("memory_search", { query, max_results: 15 })); }
    catch (e) { out = "PROBE_ERROR: " + e.message; }
    const count = (out.match(REFUSAL) || []).length;
    const branch = out.startsWith("No conversations or facts found") ? "empty" : out.includes("ABSTENTION CONTRACT") ? "thin" : "none";
    if (branch === "empty") branchEmpty++;
    if (branch === "thin") branchThin++;
    if (count === 1) bOnce++;
    bRows.push({ id, count, branch });
  }

  // (3) OVER-REFUSAL guard: facts exist, evidence surfaces, NO refusal
  const evidenceText = new Map();
  for (const q of guard) {
    const ci = q.conv !== undefined ? q.conv : q.convIndex;
    const qa = ((raw[ci] || {}).qa || [])[q.qi !== undefined ? q.qi : q.qIndex] || {};
    for (const s of sessionsOf(raw[ci])) for (const t of s.turns) if (t && t.dia_id) evidenceText.set(t.dia_id, t.text);
    q._evidence = (qa.evidence || []).map((d) => evidenceText.get(d)).filter(Boolean);
    q._evDia = new Set(qa.evidence || []);
    q._cat = String(q.category);
    // conv-scoped text capture NOW: evidenceText keeps stale entries from prior
    // guard conversations and dia_id ("D18:2") collides across conversations —
    // a loop-2 lookup would classify against another conversation's turn text.
    q._evText = new Map((qa.evidence || []).map((d) => [d, evidenceText.get(d)]).filter(([d, t]) => t));
  }
  let gClean = 0, gEvidence = 0, gRanked = 0;
  const gFails = [];
  const gRows = []; // [T2-AB] per-id rows: evidence-surfaced before/after T2-W
  for (const q of guard) {
    const ci = q.conv !== undefined ? q.conv : q.convIndex;
    const convFacts = [];
    for (const s of sessionsOf(raw[ci])) convFacts.push(...factsFromSession(s.turns, s.dateMs, s.dateStr));
    let out = "";
    try { out = String(await tools.executeTool("memory_search", { query: q.question, max_results: 15 })); }
    catch (e) { out = "PROBE_ERROR: " + e.message; }
    const refusal = (out.match(REFUSAL) || []).length;
    const evHit = (q._evidence || []).length > 0 && (q._evidence || []).every((t) => out.includes(t.slice(0, 40)));
    const ranked = ranker.rankFacts(convFacts, q.question, { limit: 8 });
    if (refusal === 0) gClean++;
    if (evHit) gEvidence++;
    if (ranked.length > 0) gRanked++;
    // [T2-AB] where does the evidence turn land in the FULL-corpus ranking?
    // answer-path budget is top-15 (max_results: 15) -> evRank < 15 means surfaced.
    const fullRanked = ranker.rankFacts(allFacts, q.question, { limit: 100 });
    // shape-tolerant: pre-T2-W returns fact objects directly, post-T2-W returns {fact,...} rows
    const rowOf = (r) => (r && r.fact) ? r.fact : r;
    let evRank = -1;
    for (let ri = 0; ri < fullRanked.length; ri++) {
      if (q._evDia.has(rowOf(fullRanked[ri]).dia_id)) { evRank = ri; break; }
    }
    let why = "ok";
    if (!evHit) {
      if ((q._evDia || []).size === 0) why = "evidence-dia_id-not-resolvable";
      else if (evRank >= 0 && evRank < 15) why = "in-top15-but-text-not-rendered";
      else if (evRank >= 15) why = "evidence-outranked-below-top15-budget";
      else {
        const evFacts = [];
        for (const d of q._evDia) { const t = (q._evText || new Map()).get(d); if (t) evFacts.push({ subject: "", predicate: "said", object: t, category: "conversation", date: null, dia_id: d }); }
        why = evFacts.length && ranker.rankFacts(evFacts, q.question, { limit: 8 }).length > 0
          ? "evidence-matches-query-but-dropped-by-full-corpus-rank"
          : "evidence-no-term-overlap-with-query";
      }
    }
    gRows.push({ id: q.id, cat: q._cat, conv: ci, refusal, convRanked: ranked.length, evTexts: (q._evidence || []).length, evHit, evRank, why });
    // Over-refusal criterion (queue spec): facts EXIST (ranker surfaces them on
    // the question's own conversation) -> the answer path must NOT refuse.
    // Evidence-surfaced is reported as a separate retrieval-quality column
    // (full-corpus top-15 budget makes 100% evidence surfacing a retrieval
    // property, not an abstention property — do not fold it into the gate).
    if (!(refusal === 0 && ranked.length > 0)) gFails.push(`${q.id}(refusal=${refusal},ranked=${ranked.length})`);
  }

  // ---- (4) Table --------------------------------------------------------------
  const pct = (n, d) => ((n / Math.max(d, 1)) * 100).toFixed(1) + "%";
  console.log("=== T2-M cat-5 abstention probe (deterministic, no LLM) ===");
  console.log(
    `frozen sample: ${path.basename(SAMPLES)} seed=${(samples.meta && samples.meta.seed) || "?"} (150q) | corpus: locomo10.json ALL conversations, fixed loader | facts=${allFacts.length} vocab=${vocab.size}`,
  );
  console.log(`OOV machine gate: ${oovQueries.length}/${cat5.length} queries verified all-token-OOV (exact+substring) | regen=${regen}`);
  console.log(`PATH A ranker-direct empty-set: ${pathAEmpty}/${oovQueries.length} (${pct(pathAEmpty, oovQueries.length)}) -> [] on FULL corpus`);
  console.log(
    `PATH B real answer path: contract-exactly-once ${bOnce}/${oovQueries.length} (${pct(bOnce, oovQueries.length)}) | refusal-rate ${pct(bOnce, oovQueries.length)} | branches: empty=${branchEmpty} thin=${branchThin}`,
  );
  console.log(
    `OVER-REFUSAL guard (${guard.length} fact-bearing): no-refusal ${gClean}/${guard.length} | evidence-surfaced ${gEvidence}/${guard.length} | facts-ranked>0 ${gRanked}/${guard.length} | false-refusal-rate ${pct(guard.length - gClean, guard.length)}`,
  );
  for (const cat of ["1", "4"]) {
    const rows = gRows.filter((r) => r.cat === cat);
    if (!rows.length) continue;
    console.log(
      `  cat-${cat} (${rows.length}q): evidence-surfaced ${rows.filter((r) => r.evHit).length}/${rows.length} | no-refusal ${rows.filter((r) => r.refusal === 0).length}/${rows.length} | facts-ranked>0 ${rows.filter((r) => r.convRanked > 0).length}/${rows.length}`,
    );
  }
  const missing = gRows.filter((r) => !r.evHit);
  if (missing.length) console.log(`  evidence-MISSING ${missing.length}: ` + missing.map((r) => `${r.id}[why=${r.why} evRank=${r.evRank}]`).join(", "));
  console.log(
  );
  if (pathAFails.length) console.log("PATH A FAILS: " + pathAFails.slice(0, 5).join(", "));
  if (gFails.length) console.log("GUARD FAILS: " + gFails.slice(0, 5).join(", "));
  const verdict =
    pathAEmpty === oovQueries.length && bOnce === oovQueries.length && gClean === 20 && gRanked === 20
      ? "VERDICT: contract fires exactly-once on PROVEN empty-set and never on fact-bearing queries — cat-5 measurement is now backed."
      : "VERDICT: MECHANISM GAP FOUND — see FAIL lines above (this is a measurement result, not a probe crash).";
  console.log(verdict);

  const jsonOut = process.argv.includes("--json") ? process.argv[process.argv.indexOf("--json") + 1] : null;
  if (jsonOut) {
    fs.writeFileSync(
      jsonOut,
      JSON.stringify(
        { sample: path.basename(SAMPLES), seed: (samples.meta && samples.meta.seed) || null, facts: allFacts.length, vocab: vocab.size, regen, pathA: { empty: pathAEmpty, total: oovQueries.length, fails: pathAFails }, pathB: { once: bOnce, total: oovQueries.length, branchEmpty, branchThin, rows: bRows }, guard: { clean: gClean, evidence: gEvidence, ranked: gRanked, total: guard.length, fails: gFails, wide, rows: gRows }, verdict },
        null,
        2,
      ),
    );
  }
  fs.rmSync(tmp, { recursive: true, force: true });
}

main().catch((e) => {
  console.error("PROBE FAILED:", e);
  process.exit(1);
});
