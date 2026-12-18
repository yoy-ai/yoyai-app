"use strict";
/**
 * T2-AI cat-1 question-decomposition probe (2026-11-15, Fay) — measurement-only
 * instrument for queue row 5.3 scripts/t2ai-decompose-probe.js.
 *
 * Question: is cat-1 evidence-miss a DECOMPOSITION problem? Fixed baseline (#3064):
 *   single-pass 8/20 ANY (40%) / 2/20 ALL (10%); 2-hop 11/20 ANY / 2/20 ALL;
 *   3-hop identical to 2-hop. Iteration is a dead end — this probe tests a
 *   DIFFERENT mechanism: ask the model to split each frozen cat-1 question into
 *   2-3 SELF-CONTAINED sub-questions, run rankFacts(limit 15) PER SUB-QUESTION,
 *   merge by dia_id (union), measure ANY / ALL evidence surfaced.
 *
 * Arms:
 *   --decomposer=llm        the row's actual measurement. Needs an LLM endpoint:
 *                           YOY_T2AI_BASE (default http://127.0.0.1:11434),
 *                           YOY_T2AI_API=ollama|openai (auto from base),
 *                           YOY_T2AI_MODEL, YOY_T2AI_KEY (openai-compat only).
 *                           Fails LOUDLY if the endpoint is unreachable — the
 *                           row's decision requires REAL model decompositions;
 *                           a silent heuristic fallback masquerading as LLM
 *                           output is banned.
 *   --decomposer=heuristic  PLUMBING-VALIDATION ONLY: deterministic clause-split,
 *                           no LLM. Its numbers are NOT the row's decision
 *                           numbers and are labelled as such in every output.
 *
 * Report (queue contract): (1) ANY/ALL after decomposition vs baseline;
 * (2) the decompositions for 5 ids (--show=N); (3) cost: LLM calls + tokens.
 * Decision rule (state in PR): >=50% ALL = worth industrialising;
 * <30% ALL = cat-1 needs a different mechanism (turn-level embedding retrieval)
 * and this direction should be closed. A 'no' is a valid, useful result.
 *
 * Usage: node scripts/t2ai-decompose-probe.js [--decomposer=llm|heuristic] [--show=5]
 */
const fs = require("fs");
const path = require("path");
const os = require("os");
const ranker = require("../src/memory-dci-pure/relevance-ranker.js");
const { factsFromConv } = require("./lib/locomo-corpus.js");
const { loadFrozenSamples, fail } = require("./lib/t2-samples.js");

const BENCH = process.env.YOY_BENCHMARK_DATA || path.join(os.homedir(), "YOY/Benchmark/data");
const LOCOMO = path.join(BENCH, "locomo10.json");
const DEBT_DIR = path.join(os.homedir(), "YOY/Fay/workspace/projects/debt");

// Frozen baseline from merged #3064 — printed CONTEXT ONLY (numbers, no id lists).
const BASELINE = { single: { any: 8, all: 2 }, hop2: { any: 11, all: 2 }, fanout: { any: 12, all: 3 } };

const SYS =
  "You decompose retrieval queries for a personal-memory search engine. " +
  "Split the question into 2 or 3 short SELF-CONTAINED sub-questions. " +
  "Each sub-question must be answerable on its own: no dangling pronouns — " +
  "replace pronouns with the entity names from the original question. " +
  "Do not answer them. Output ONLY numbered lines, nothing else.";

function llmConfig() {
  const base = (process.env.YOY_T2AI_BASE || "http://127.0.0.1:11434").replace(/\/+$/, "");
  const api = process.env.YOY_T2AI_API || (/:11434/.test(base) ? "ollama" : "openai");
  const model = process.env.YOY_T2AI_MODEL || (api === "ollama" ? "llama3.1" : "gpt-4o-mini");
  return { base, api, model, key: process.env.YOY_T2AI_KEY || "" };
}

async function chatLLM(cfg, userMsg, cost) {
  const url = cfg.api === "ollama" ? cfg.base + "/api/chat" : cfg.base + "/v1/chat/completions";
  const payload = { model: cfg.model, temperature: 0, messages: [{ role: "system", content: SYS }, { role: "user", content: userMsg }] };
  if (cfg.api === "ollama") payload.stream = false;
  const headers = { "Content-Type": "application/json" };
  if (cfg.key) headers.Authorization = "Bearer " + cfg.key;
  const ctl = new AbortController();
  const timer = setTimeout(() => ctl.abort(), 30000);
  let res;
  try {
    res = await fetch(url, { method: "POST", headers, body: JSON.stringify(payload), signal: ctl.signal });
  } catch (e) {
    clearTimeout(timer);
    fail(`LLM endpoint unreachable at ${url} (${e.message}) — start a local LLM or set YOY_T2AI_BASE/YOY_T2AI_API/YOY_T2AI_MODEL; the row's decision requires real model decompositions, silent heuristic fallback is banned`);
  }
  clearTimeout(timer);
  if (!res.ok) fail(`LLM endpoint HTTP ${res.status} from ${url} — check YOY_T2AI_MODEL is pulled/available`);
  const data = await res.json();
  const content =
    cfg.api === "ollama"
      ? data.message && data.message.content
      : data.choices && data.choices[0] && data.choices[0].message && data.choices[0].message.content;
  cost.calls += 1;
  if (cfg.api === "ollama") {
    cost.promptTokens += data.prompt_eval_count || 0;
    cost.completionTokens += data.eval_count || 0;
  } else if (data.usage) {
    cost.promptTokens += data.usage.prompt_tokens || 0;
    cost.completionTokens += data.usage.completion_tokens || 0;
  }
  return String(content || "");
}

async function llmProbe(cfg) {
  // Cheap availability probe so a dead endpoint dies BEFORE the 20-call loop.
  const url = cfg.api === "ollama" ? cfg.base + "/api/tags" : cfg.base + "/v1/models";
  const headers = cfg.key ? { Authorization: "Bearer " + cfg.key } : {};
  try {
    const res = await fetch(url, { headers, signal: AbortSignal.timeout(5000) });
    if (!res.ok) fail(`LLM endpoint ${url} answered HTTP ${res.status} — fix YOY_T2AI_* env before measuring`);
  } catch (e) {
    fail(`LLM endpoint unreachable at ${url} (${e.message}) — the llm arm refuses to run without a real endpoint`);
  }
}

function parseSubs(text) {
  const out = [];
  for (const raw of String(text).split(/\r?\n/)) {
    const line = raw.trim();
    if (!line) continue;
    const m = line.match(/^\s*(?:\d+[.)]|[-*])\s+(.*)$/) || null;
    const s = String((m && m[1]) || line).replace(/^["'`]+|["'`]+$/g, "").replace(/\?$/, "?").trim();
    if (s.length > 8 && !/^sub-?question/i.test(s)) out.push(s);
  }
  return out.slice(0, 3);
}

function heuristicDecompose(question) {
  // PLUMBING-VALIDATION ONLY — deliberately naive clause split; identity for
  // single-clause questions. Its numbers must NOT be read as the row's decision.
  const parts = String(question)
    .split(/\s+(?:and then|and|then|or|but)\s+/i)
    .map((s) => s.trim())
    .filter((s) => s.length > 12);
  return parts.length >= 2 ? parts.slice(0, 3) : [String(question)];
}

function measure(facts, subs, gold) {
  const merged = new Map(); // dia_id -> { bestRank, viaSubs[] }
  const perSub = [];
  subs.forEach((sub, si) => {
    const ranked = ranker.rankFacts(facts, sub, { limit: 15 });
    perSub.push({ sub, top3: ranked.slice(0, 3).map((f) => f.dia_id) });
    ranked.forEach((f, ri) => {
      const cur = merged.get(f.dia_id);
      if (!cur) merged.set(f.dia_id, { bestRank: ri + 1, viaSubs: [si + 1] });
      else {
        if (ri + 1 < cur.bestRank) cur.bestRank = ri + 1;
        if (!cur.viaSubs.includes(si + 1)) cur.viaSubs.push(si + 1);
      }
    });
  });
  const pool = [...merged.entries()].sort((a, b) => a[1].bestRank - b[1].bestRank).map((e) => e[0]);
  const hits = pool.filter((id) => gold.includes(id));
  return {
    goldN: gold.length,
    poolN: pool.length,
    hitsAll: hits.length,
    evRank: hits.length ? pool.indexOf(hits[0]) + 1 : 0,
    any: hits.length > 0,
    all: gold.length > 0 && hits.length === gold.length,
    perSub,
  };
}

async function main() {
  const argv = process.argv;
  const arm = (argv.find((a) => a.startsWith("--decomposer=")) || "--decomposer=llm").split("=")[1];
  if (arm !== "llm" && arm !== "heuristic") fail("unknown --decomposer arm: " + arm);
  const showN = Number((argv.find((a) => a.startsWith("--show=")) || "--show=5").split("=")[1]) || 5;
  const isDecision = arm === "llm";

  const { questions, dataPath } = loadFrozenSamples(argv);
  const cat1 = questions.filter((q) => String(q.category) === "1");
  if (cat1.length !== 20) fail(`expected the 20 frozen cat-1 ids in ${dataPath}, found ${cat1.length} — dataset drift, refusing to measure`);
  const loco = JSON.parse(fs.readFileSync(LOCOMO, "utf8"));

  const cfg = llmConfig();
  const cost = { calls: 0, promptTokens: 0, completionTokens: 0 };
  if (arm === "llm") await llmProbe(cfg);

  console.log(`T2-AI decompose probe | arm=${arm}${isDecision ? "" : " (PLUMBING-VALIDATION ONLY — NOT decision numbers)"}`);
  console.log(`frozen=${dataPath} cat1=20 corpus=locomo10 rankFacts(limit15)/sub -> dia_id union merge\n`);
  console.log(`baseline #3064: single ${BASELINE.single.any}/20 ANY ${BASELINE.single.all}/20 ALL | hop2 ${BASELINE.hop2.any}/20 ${BASELINE.hop2.all}/20 | fan-out ${BASELINE.fanout.any}/20 ${BASELINE.fanout.all}/20\n`);

  const rows = [];
  let anyN = 0;
  let allN = 0;
  let decomposeFailed = 0;
  for (const q of cat1) {
    const convIndex = q.conv !== undefined ? q.conv : q.convIndex;
    if (!loco[convIndex]) fail(`frozen id ${q.id} points at conversation ${convIndex} which is absent from locomo10.json`);
    const facts = factsFromConv(loco[convIndex]);
    const gold = q.evidence || [];

    let subs;
    let how = arm;
    if (arm === "llm") {
      const out = await chatLLM(cfg, q.question, cost);
      subs = parseSubs(out);
      if (subs.length < 2) {
        const out2 = await chatLLM(cfg, q.question + "\n(.output exactly 2 or 3 numbered sub-questions, nothing else)", cost);
        subs = parseSubs(out2);
      }
      if (subs.length < 2) {
        how = "decompose-failed->identity";
        subs = [q.question];
        decomposeFailed += 1;
      }
    } else {
      subs = heuristicDecompose(q.question);
    }

    const m = measure(facts, subs, gold);
    anyN += m.any ? 1 : 0;
    allN += m.all ? 1 : 0;
    rows.push({ id: q.id, question: q.question, subs, how, gold, ...m });
    console.log(
      `[${q.id}] subs=${subs.length}${how !== arm ? " (" + how + ")" : ""} pool=${m.poolN} gold=${m.hitsAll}/${m.goldN} ANY=${m.any ? "Y" : "n"} ALL=${m.all ? "Y" : "n"} evRank=${m.evRank || "-"}`,
    );
  }

  const pct = (x) => ((x / 20) * 100).toFixed(0) + "%";
  console.log(`\n=== RESULT (${arm} arm) ===`);
  console.log(`ANY ${anyN}/20 (${pct(anyN)})  |  ALL ${allN}/20 (${pct(allN)})  |  baseline single-pass ANY 8/20 (40%) ALL 2/20 (10%)`);
  if (decomposeFailed) console.log(`decompose-failed->identity fallbacks: ${decomposeFailed}/20`);

  if (!isDecision) {
    console.log(
      `\nNO DECISION from this arm — heuristic decomposer is plumbing validation only. ` +
        `Run the row's real measurement with a live LLM:\n  ` +
        `YOY_T2AI_MODEL=<model> node scripts/t2ai-decompose-probe.js --decomposer=llm --show=5`,
    );
  } else {
    console.log(`\nDECISION RULE: >=50% ALL = worth industrialising; <30% ALL = close direction (turn-level embedding retrieval instead)`);
    console.log(`MEASURED ALL = ${pct(allN)} -> ${allN / 20 >= 0.5 ? "INDUSTRIALISE" : allN / 20 < 0.3 ? "CLOSE DIRECTION" : "GRAY ZONE — report both numbers, Boss decides"}`);
    console.log(`cost: ${cost.calls} LLM calls, prompt ${cost.promptTokens} tok + completion ${cost.completionTokens} tok = ${cost.promptTokens + cost.completionTokens} total`);
  }

  console.log(`\n--- decompositions (${Math.min(showN, rows.length)} of ${rows.length}) ---`);
  for (const r of rows.slice(0, showN)) {
    console.log(`[${r.id}] Q: ${r.question}`);
    r.subs.forEach((s, i) => console.log(`    ${i + 1}. ${s}`));
  }

  const artifact = {
    instrument: "scripts/t2ai-decompose-probe.js",
    arm,
    decisionArm: isDecision,
    dataPath,
    corpus: LOCOMO,
    baseline: BASELINE,
    result: { any: anyN, all: allN, n: 20, decomposeFailed },
    cost,
    rows: rows.map(({ perSub, ...rest }) => ({ ...rest, perSub })),
  };
  const outPath = path.join(DEBT_DIR, `t2ai-decompose-${arm}.json`);
  fs.writeFileSync(outPath, JSON.stringify(artifact, null, 1));
  console.log(`\nartifact: ${outPath}`);
}

main().catch((e) => fail(e && e.stack ? e.stack : String(e)));
