"use strict";
/**
 * T2-AE extraction recall harness (2026-11-15, beat 15:28) — MEASUREMENT ONLY.
 *
 * Queue row: 5.2 src/memory-dci-pure/fact-extractor.js
 *   "EXTRACTION RECALL — the upstream metric nobody has measured. Everything
 *   today optimised RETRIEVAL, but a fact that was never extracted cannot be
 *   retrieved."
 *
 * For the frozen sample (t2-samples-v1.json, seed 20261115) it takes the
 * 20 cat-1 + 20 cat-4 + 20 cat-2 questions and, for each gold evidence turn,
 * answers ONE checkable question (dia_id mapping from T2-O, not a judgement
 * call): does a fact exist in the extraction universe that carries that
 * evidence?
 *
 * LOCATOR (verified 15:28 against locomo10.json): an evidence id "D5:13" is
 * conversation-LOCAL — the D-prefix is the session number INSIDE the question's
 * conversation, and the same id exists in ALL 10 conversations with different
 * text (D-prefix census: 32 prefixes, 31 shared across >=2 convs). The sample's
 * conv field is therefore the ONLY correct conversation locator; dia_id is
 * resolved inside that conversation. The queue text's "dia_id turn mapping
 * (T2-O added dia_id)" is honoured as: fact.dia_id === gold evidence id, an
 * equality check, not a judgement call.
 *
 * Extraction universe = the deterministic ingest contract: one fact per
 * conversation turn (verbatim object text — the backfill/ingest semantics),
 * dia_id carried per fact. Two loaders are measured with the same instrument:
 *   broken = hardcoded session_1..session_10 window (the T2-H defect #3027,
 *            kept byte-faithful so the "before" cell is real)
 *   fixed  = every session_* key present (PR3028 semantics)
 *
 * TWO metrics, both per gold turn:
 *   presence  (extraction recall proper) — a fact with the gold dia_id was
 *             emitted at all. Miss reasons, classified mechanically:
 *               "no fact emitted"    — no fact carries the gold dia_id
 *               "merge collapsed it" — the gold turn's text survives
 *                                      byte-identically under another dia_id
 *                                      in the same conversation (dedup
 *                                      collapsed the gold line)
 *   tokencarry (second metric) — the emitted fact's object text carries >=1
 *             of the answer's digit-safe content tokens (#3027 classifier).
 *             Miss reason: "object discards answer token". This is the
 *             paraphrase-loss guard: an LLM paraphrase step can only LOWER
 *             this cell; verbatim object text is the extraction upper bound.
 *
 * The production extractor's LLM step can only lower "fixed" vs this verbatim
 * universe, so fixed-presence is an UPPER BOUND for real extraction and the
 * broken-vs-fixed delta is the loader-attributable floor. No product code is
 * changed in this row.
 *
 * Usage: node scripts/t2-ae-extraction-recall.js [--json OUT.json] [--detail]
 */
const fs = require("fs");
const path = require("path");
const os = require("os");

const BENCH = process.env.YOY_BENCHMARK_DATA || path.join(os.homedir(), "YOY/Benchmark/data");
const SAMPLES = path.join(BENCH, "t2-samples-v1.json");
const LOCOMO = path.join(BENCH, "locomo10.json");

const STOP = new Set(
  "what which who whom whose when where why how does do did is are was were the a an of in on at to for with and or but if about his her their its it he she they them i you we me my your as that this these those has have had not no yes from by there then than so very just also".split(
    /\s+/,
  ),
);

/** digit-safe content tokens — byte-identical to scripts/t2-cat4-classify.js (#3027) */
function contentTokens(s) {
  return String(s)
    .toLowerCase()
    .replace(/[^a-z0-9\s]/g, " ")
    .split(/\s+/)
    .filter((t) => (t.length > 2 || /^\d+$/.test(t)) && !STOP.has(t));
}

/** DEFECT REPRODUCTION: hardcoded session_1..session_10 (verbatim from the
 * pre-#3028 probe family). Kept byte-faithful so "before" cells are real. */
function factsFromConvBroken(conv) {
  const facts = [];
  const conversation = conv.conversation || {};
  for (let s = 1; s <= 10; s++) {
    const turns = conversation[`session_${s}`];
    if (!Array.isArray(turns)) continue;
    for (const turn of turns) {
      if (!turn || !turn.text) continue;
      facts.push({
        subject: turn.speaker || "",
        object: String(turn.text).trim(),
        dia_id: turn.dia_id || "",
      });
    }
  }
  return facts;
}

/** FIX: enumerate EVERY session_* key present (PR3028 semantics). */
function factsFromConvFixed(conv) {
  const facts = [];
  const cv = conv.conversation || {};
  for (const key of Object.keys(cv)) {
    if (!/^session_\d+$/.test(key)) continue;
    const turns = cv[key];
    if (!Array.isArray(turns)) continue;
    for (const turn of turns) {
      if (!turn || !turn.text) continue;
      facts.push({
        subject: turn.speaker || "",
        object: String(turn.text).trim(),
        dia_id: turn.dia_id || "",
      });
    }
  }
  return facts;
}

const LOADERS = { broken: factsFromConvBroken, fixed: factsFromConvFixed };

/** classify ONE gold evidence turn against one loader's extraction universe */
function classify(facts, diaId, answerTokens) {
  const hit = facts.find((f) => f.dia_id === diaId);
  if (!hit) return { emitted: false, tokencarry: false, reason: "no fact emitted" };
  const objTokens = new Set(contentTokens(hit.object));
  const carries = answerTokens.some((t) => objTokens.has(t));
  return {
    emitted: true,
    tokencarry: carries,
    reason: carries ? "" : "object discards answer token",
    object: hit.object,
  };
}

/** merge-collapse detection: gold text exists byte-identically under another
 * dia_id within the SAME conversation's fixed universe */
function collapseReason(fixedFacts, diaId) {
  const gold = fixedFacts.find((f) => f.dia_id === diaId);
  if (!gold) return null;
  const twin = fixedFacts.find((f) => f.object === gold.object && f.dia_id !== gold.dia_id);
  return twin ? `merge collapsed it (kept under ${twin.dia_id})` : null;
}

function main() {
  const argv = process.argv.slice(2);
  const jsonOut = argv.includes("--json") ? argv[argv.indexOf("--json") + 1] : null;
  const wantDetail = argv.includes("--detail");

  const samples = JSON.parse(fs.readFileSync(SAMPLES, "utf8"));
  const loco = JSON.parse(fs.readFileSync(LOCOMO, "utf8"));
  const flat = samples.questions;
  const targets = flat.filter((q) => [1, 2, 4].includes(q.category));
  if (targets.length !== 60) {
    console.error(`FATAL: expected 60 cat-1/2/4 questions, got ${targets.length}`);
    process.exit(1);
  }

  const cats = { 1: [], 2: [], 4: [] };
  for (const q of targets) cats[q.category].push(q);

  const report = {
    instrument: "t2-ae-extraction-recall.js",
    sample: "t2-samples-v1.json",
    seed: samples.seed,
    locatorNote:
      "dia_id is conversation-local (D-prefix = session inside the question's conversation; 31/32 prefixes shared across convs) — sample conv field is the conversation locator, dia_id equality inside it is the turn check",
    categories: {},
  };

  const qDetailByCat = {};
  for (const cat of [1, 2, 4]) {
    let turnsTotal = 0;
    const perLoader = {};
    for (const lname of Object.keys(LOADERS)) perLoader[lname] = { emitted: 0, tokencarry: 0, presenceMisses: [], tokenMisses: [] };
    const qDetail = [];
    for (const q of cats[cat]) {
      const convKey = String(q.convIndex !== undefined ? q.convIndex : q.conv);
      const conv = loco[convKey];
      if (!conv) {
        console.error(`FATAL: ${q.id} convIndex ${convKey} not in locomo10.json`);
        process.exit(1);
      }
      const answerTokens = contentTokens(q.answer);
      const goldTurns = Array.isArray(q.evidence) ? q.evidence : [q.evidence];
      const row = { id: q.id, conv: convKey, gold: [...goldTurns], allEmitted: { broken: true, fixed: true }, allCarry: { broken: true, fixed: true } };
      const universe = {};
      for (const [lname, lfn] of Object.entries(LOADERS)) universe[lname] = lfn(conv);
      for (const ev0 of goldTurns) {
        const diaId = String(ev0).trim();
        turnsTotal += 1;
        for (const lname of Object.keys(LOADERS)) {
          const res = classify(universe[lname], diaId, answerTokens);
          const cell = perLoader[lname];
          if (res.emitted) {
            cell.emitted += 1;
            if (res.tokencarry) cell.tokencarry += 1;
            else {
              cell.tokenMisses.push({ id: q.id, turn: diaId, reason: res.reason });
              row.allCarry[lname] = false;
            }
          } else {
            let reason = res.reason;
            if (lname === "fixed") {
              const collapse = collapseReason(universe.fixed, diaId);
              if (collapse) reason = collapse;
            }
            cell.presenceMisses.push({ id: q.id, turn: diaId, reason });
            row.allEmitted[lname] = false;
            row.allCarry[lname] = false;
          }
        }
      }
      qDetail.push(row);
    }
    const b = perLoader.broken;
    const f = perLoader.fixed;
    report.categories[cat] = {
      questions: cats[cat].length,
      goldTurns: turnsTotal,
      presence: { broken: `${b.emitted}/${turnsTotal}`, fixed: `${f.emitted}/${turnsTotal}` },
      tokencarry: { broken: `${b.tokencarry}/${turnsTotal}`, fixed: `${f.tokencarry}/${turnsTotal}` },
      questionLevelAllGold: {
        broken: `${qDetail.filter((r) => r.allEmitted.broken).length}/${cats[cat].length}`,
        fixed: `${qDetail.filter((r) => r.allEmitted.fixed).length}/${cats[cat].length}`,
      },
      presenceMissesFixed: f.presenceMisses,
      tokenMissesFixedFirst10: f.tokenMisses.slice(0, 10),
      missesBrokenFirst10: b.presenceMisses.slice(0, 10),
    };
    qDetailByCat[cat] = qDetail;
    console.log(
      `cat${cat}: presence ${report.categories[cat].presence.broken} -> ${report.categories[cat].presence.fixed}  tokencarry ${report.categories[cat].tokencarry.broken} -> ${report.categories[cat].tokencarry.fixed}  | q-level all-gold-emitted ${report.categories[cat].questionLevelAllGold.broken} -> ${report.categories[cat].questionLevelAllGold.fixed}`,
    );
    if (wantDetail) {
      for (const r of qDetail) {
        if (!r.allEmitted.fixed || !r.allCarry.fixed) console.log(`  ${r.id} conv${r.conv} [${r.gold.join(", ")}] emitted:${r.allEmitted.fixed} carry:${r.allCarry.fixed}`);
      }
    }
  }

  for (const cat of [1, 2, 4]) {
    const c = report.categories[cat];
    if (c.presenceMissesFixed.length) console.log(`\ncat${cat} presence misses (fixed, ${c.presenceMissesFixed.length}): ${c.presenceMissesFixed.map((m) => `${m.id}@${m.turn}:${m.reason}`).join("; ")}`);
    if (c.tokenMissesFixedFirst10.length) {
      console.log(`cat${cat} token misses first ${c.tokenMissesFixedFirst10.length} (fixed):`);
      for (const x of c.tokenMissesFixedFirst10) console.log(`  ${x.id} ${x.turn}: ${x.reason}`);
    }
  }

  if (jsonOut) {
    fs.writeFileSync(jsonOut, JSON.stringify(report, null, 2) + "\n");
    console.log(`\nJSON report: ${jsonOut}`);
  }
}

main();
