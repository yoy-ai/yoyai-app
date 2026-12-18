"use strict";
/**
 * T2-E memory_search latency A/B harness (2026-11-15, HugoDay) — measures the
 * queue item "T2-E memory_search latency 4-5s -> <1.5s" on the LOCAL REAL
 * corpus (read-only): sequential (HEAD) vs parallel-lanes (branch) impls.
 *
 * Why local corpus, not t2-samples-v1.json: that frozen sample is an ACCURACY
 * artifact (LoCoMo Q/A pairs for the ranker probes, t2f/t2j family) — it does
 * not exist on this host, and the debt here is LATENCY of the real pipeline
 * (rg child process + ONNX embedder + fact ranker + topic-card format) which
 * only reproduces on a real agent corpus. This host's real corpus is
 * ~/YOY/HugoDay/dci-corpus (699 files / 252 facts.json — the agent's own).
 * Both arms run IDENTICAL queries on IDENTICAL data; per-arm outputs are
 * sha256-compared so a latency win that changed answers is a FAIL, not a win.
 *
 * MEASUREMENT ONLY: no default changes, no corpus writes (grep/FactIndex.load/
 * loadCache are read-only; store.init() only mkdirs an existing dir).
 *
 * Usage:
 *   node scripts/t2e-ab-measure.js --impl src/memory-dci-pure/tools.js \
 *        --label B --out /tmp/t2e-B.json
 *   node scripts/t2e-ab-measure.js --impl src/memory-dci-pure/tools-old-tmp.js \
 *        --label A --out /tmp/t2e-A.json
 * Stage numbers ([MEM:SLOW] per-lane vs t0) land on stderr; the runner greps
 * them out of the redirected log, so keep the log next to the JSON.
 */
const fs = require("fs");
const path = require("path");
const crypto = require("crypto");

const ROOT = path.resolve(__dirname, "..");

function arg(name, dflt) {
  const i = process.argv.indexOf("--" + name);
  return i > -1 && process.argv[i + 1] ? process.argv[i + 1] : dflt;
}

const IMPL = arg("impl", "src/memory-dci-pure/tools.js");
const LABEL = arg("label", "?");
const OUT = arg("out", null);
const HOME = "/Users/macmini1/YOY/HugoDay"; // this host's real corpus (read-only use)
const QUERIES_N = 30;

async function main() {
  const { DCIStore } = require(path.join(ROOT, "src/memory-dci-pure/store.js"));
  const { DCITools } = require(path.resolve(IMPL));
  const { SessionSummarizer } = require(path.join(ROOT, "src/memory-dci-pure/summarizer.js"));
  const { FactIndex } = require(path.join(ROOT, "src/memory-dci-pure/fact-extractor.js"));
  let SemanticSearch = null;
  try {
    const sem = require(path.join(ROOT, "src/memory-dci-pure/semantic.js"));
    SemanticSearch = sem.DCISemantic || sem.SemanticSearch || sem.default || null;
    if (typeof SemanticSearch !== "function") SemanticSearch = null;
  } catch (e) {
    console.error("[t2e] semantic module unavailable:", e.message);
  }

  // ── real corpus, read-only ────────────────────────────────────────────────
  const corpusDir = path.join(HOME, "dci-corpus");
  const store = new DCIStore(HOME);
  await store.init();

  let semantic = null;
  let semanticMode = "off";
  if (SemanticSearch) {
    try {
      semantic = new SemanticSearch();
      const tI = Date.now();
      await semantic.init({ vectorsPath: path.join(HOME, "vectors"), corpusDir });
      semanticMode = "on(" + (Date.now() - tI) + "ms init)";
    } catch (e) {
      console.error("[t2e] semantic init failed (lane will no-op):", e.message);
      semantic = null;
    }
  }

  const summarizer = new SessionSummarizer({ dataDir: HOME });
  const tools = new DCITools(store, semantic, summarizer);
  const factIndex = new FactIndex(HOME);
  await factIndex.load();
  tools._factIndex = factIndex;

  // ── 30 fixed queries derived from the corpus's OWN facts (deterministic) ──
  const factFiles = fs.readdirSync(corpusDir).filter((f) => f.endsWith(".facts.json")).sort();
  const queries = [];
  for (const f of factFiles) {
    if (queries.length >= QUERIES_N) break;
    try {
      const data = JSON.parse(fs.readFileSync(path.join(corpusDir, f), "utf8"));
      const facts = Array.isArray(data) ? data : data.facts || [];
      for (const fact of facts) {
        const obj = String(fact.object || "").trim();
        const words = obj.split(/\s+/).filter((w) => w.length > 3);
        if (words.length >= 4) {
          queries.push(words.slice(0, 6).join(" "));
          break;
        }
      }
    } catch (_) { /* skip unreadable fact file — measurement must not die */ }
  }
  while (queries.length < QUERIES_N) queries.push("memory search " + queries.length);
  fs.writeFileSync("/tmp/t2e-queries.json", JSON.stringify(queries, null, 1));

  // Warm caches ONCE (JIT + first rg spawn + lance open) so both arms measure
  // steady-state search cost, not one-time load. Same queries re-run after.
  await tools.executeTool("memory_search", { query: queries[0], max_results: 15 });

  const totalMs = [];
  const outShas = [];
  const mergedCounts = [];
  for (const q of queries) {
    const t0 = process.hrtime.bigint();
    const res = await tools.executeTool("memory_search", { query: q, max_results: 15 });
    const ms = Number(process.hrtime.bigint() - t0) / 1e6;
    totalMs.push(Math.round(ms * 10) / 10);
    outShas.push(crypto.createHash("sha256").update(String(res)).digest("hex").slice(0, 16));
    mergedCounts.push((String(res).match(/conversation/g) || []).length);
  }

  const sorted = [...totalMs].sort((a, b) => a - b);
  const median = sorted[Math.floor(sorted.length / 2)];
  const p95 = sorted[Math.min(sorted.length - 1, Math.ceil(sorted.length * 0.95) - 1)];
  const summary = {
    label: LABEL,
    impl: IMPL,
    semanticMode,
    corpus: { files: fs.readdirSync(corpusDir).length, factFiles: factFiles.length },
    n: queries.length,
    totalMedianMs: median,
    totalP95Ms: p95,
    totalMinMs: sorted[0],
    totalMaxMs: sorted[sorted.length - 1],
    sumMs: totalMs.reduce((a, b) => a + b, 0),
    totalMs,
    mergedCounts,
    outShas,
  };
  const json = JSON.stringify(summary, null, 1);
  if (OUT) fs.writeFileSync(OUT, json);
  console.log(json);
  if (semantic && typeof semantic.dispose === "function") semantic.dispose();
  process.exit(0);
}

main().catch((e) => {
  console.error("[t2e] FATAL", e);
  process.exit(1);
});
