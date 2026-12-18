#!/usr/bin/env node
/**
 * YOY Email — P5 auto-optimization loop (m-mvf4iq6c).
 * ──────────────────────────────────────────────────
 * bench → find worst metric → sweep fusion knobs → keep winner only if it
 * beats the baseline, otherwise ROLL BACK (discard candidates, reset the
 * persisted config).
 *
 * Why in-process: the hybrid bench re-boots the embedder and re-embeds all
 * 100 queries per run (>2 min cold). This loop boots ONCE, embeds queries
 * once, then sweeps EmailSemantic.search()'s per-call weight overrides —
 * the same knobs the env vars (YOY_EMAIL_W_*) set at deploy time.
 *
 * Score (composite, higher = better):
 *   0.5 * globalMRR + 0.25 * min-lang MRR + 0.25 * P@3
 * Guard: winner must keep p50 latency within 1.5x baseline.
 *
 * Rollback semantics ("分數不升即回滾"):
 *   - No candidate beats baseline composite by >= EPS → NO_IMPROVEMENT:
 *     any previously persisted winner config is DELETED (back to defaults).
 *   - Winner is persisted to workspace (machine-local, not the repo):
 *     ~/YOY/Brian/workspace/projects/scripts/email-optim-config.json
 *     (a YOY_EMAIL_* env map the runtime can source).
 *
 * Read-only on the mailbox: loads the local archive, never mutates it.
 *
 * Usage:
 *   node scripts/email-optim-loop.js            # live sweep (needs archive)
 *   node scripts/email-optim-loop.js --dry-run  # show plan, no sweep, no writes
 *   node scripts/email-optim-loop.js --reset    # delete persisted config, exit
 */
"use strict";

const fs = require("fs");
const path = require("path");

const SRC = process.env.HOME + "/YOY/source";
const DATA_DIR = process.env.HOME + "/YOY/Brian";
const WS_DIR = path.join(DATA_DIR, "workspace/projects/scripts");
const CONFIG_OUT = path.join(WS_DIR, "email-optim-config.json");
const RESULT_OUT = path.join(WS_DIR, "email-optim-loop.json");
const TOPK = 10;
const EPS = 0.005; // minimum composite gain to accept a candidate
const P50_TOLERANCE = 1.5; // winner p50 may not exceed baseline * this
const MAX_EMAILS = 5000;

// ── Ground truth: identical concept table to scripts/email-hybrid-bench.js
// (frozen 2026-10-19; kept in sync deliberately — do not "improve" one side).
const CONCEPTS = require("./email-optim-concepts.js");
const LANGS = ["en", "zh", "ja", "ko", "es"];

// Fusion knob grid. Keys mirror EmailSemantic.search() opts.weights + rrfK.
// Targeted at the known weak spots (zh MRR, global MRR) rather than a full
// cross-product, so a sweep stays under a couple of minutes.
function candidateGrid(base) {
  const c = [];
  const mk = (over) => Object.assign({}, base, over);
  for (const k of [40, 60, 80, 100]) c.push(mk({ rrfK: k }));
  for (const w of [1.1, 1.2, 1.3, 1.45, 1.6]) c.push(mk({ weights: Object.assign({}, base.weights, { bm25: w }) }));
  for (const w of [0.85, 1.0, 1.15, 1.3]) c.push(mk({ weights: Object.assign({}, base.weights, { bridge: w }) }));
  for (const w of [0.4, 0.5, 0.65, 0.8]) c.push(mk({ weights: Object.assign({}, base.weights, { literal: w }) }));
  for (const w of [0.9, 1.0, 1.1, 1.25]) c.push(mk({ weights: Object.assign({}, base.weights, { semantic: w }) }));
  for (const w of [0.2, 0.35, 0.5]) c.push(mk({ weights: Object.assign({}, base.weights, { expanded: w }) }));
  // de-dup identical configs (overlaps from mk defaults)
  const seen = new Set();
  return c.filter((cfg) => {
    const key = JSON.stringify([cfg.rrfK, cfg.weights]);
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

// Baseline MUST mirror the shipped runtime defaults in
// src/email/email-semantic.js — otherwise a sweep could "improve" on a stale
// baseline and roll the runtime back to weights that are worse than what
// deploy is actually using.
const DEFAULT_CFG = {
  rrfK: 60,
  weights: { bm25: 1.3, semantic: 1.0, literal: 0.5, expanded: 0.35, bridge: 1.3 },
};

function composite(m) {
  return +(0.5 * m.mrr + 0.25 * m.minLangMrr + 0.25 * m.p3).toFixed(4);
}

/** rows: [{lang, rel:Set, got:[ids]}] → metrics (same shape as hybrid bench). */
function metricsFromRows(rows) {
  const byLang = {};
  let rr = 0, p3 = 0, n = 0, top1 = 0;
  for (const r of rows) {
    if (!r.rel || r.rel.size === 0) continue; // concepts with no relevant mail
    n++;
    rr += r.rr;
    p3 += r.p3;
    if (r.top1) top1++;
    (byLang[r.lang] = byLang[r.lang] || []).push(r.rr);
  }
  if (!n) return { n: 0, mrr: 0, p3: 0, top1Rate: 0, minLangMrr: 0, byLangMrr: {} };
  const byLangMrr = {};
  for (const l of Object.keys(byLang)) byLangMrr[l] = +(byLang[l].reduce((a, b) => a + b, 0) / byLang[l].length).toFixed(4);
  const minLangMrr = Math.min(...Object.values(byLangMrr));
  return {
    n,
    mrr: +(rr / n).toFixed(4),
    p3: +(p3 / n).toFixed(4),
    top1Rate: +((top1 / n) * 100).toFixed(1),
    minLangMrr: +minLangMrr.toFixed(4),
    worstLang: Object.keys(byLangMrr).find((l) => byLangMrr[l] === minLangMrr) || "?",
    byLangMrr,
  };
}

/**
 * Archive-scale guard (found in live run 2026-10-24): the semantic index pool
 * (_listArchiveFiles, MAX_INDEX_FILES/MAX_EMBED_EMAILS, oldest-mtime first) and
 * _loadArchiveEmails (newest-date first) enumerate DISJOINT pools at large
 * archive scale (96k files on disk). Ground truth must be restricted to ids the
 * retriever can actually return, otherwise every metric reads 0 and the loop
 * can never accept a winner (permanent false NO_IMPROVEMENT). Pure + tested.
 */
function restrictGtToPool(gt, pool) {
  const poolSet = pool instanceof Set ? pool : new Set(pool);
  let keptConcepts = 0;
  const out = gt.map((g) => {
    const ids = new Set([...g.ids].filter((id) => poolSet.has(id)));
    if (ids.size > 0) keptConcepts++;
    return Object.assign({}, g, { ids });
  });
  return { gt: out, keptConcepts };
}

/** Accept/reject decision — pure, unit-tested. */
function decide(baseM, candM) {
  const gain = +(composite(candM) - composite(baseM)).toFixed(4);
  const latencyOk = candM.p50ms <= baseM.p50ms * P50_TOLERANCE;
  const improved = gain >= EPS && latencyOk && candM.mrr >= baseM.mrr - EPS; // never trade away global MRR
  return { gain, latencyOk, improved };
}

function cfgToEnv(cfg) {
  return {
    YOY_EMAIL_RRF_K: String(cfg.rrfK),
    YOY_EMAIL_W_BM25: String(cfg.weights.bm25),
    YOY_EMAIL_W_SEM: String(cfg.weights.semantic),
    YOY_EMAIL_W_LITERAL: String(cfg.weights.literal),
    YOY_EMAIL_W_EXPANDED: String(cfg.weights.expanded),
    YOY_EMAIL_W_BRIDGE: String(cfg.weights.bridge),
  };
}

function resetConfig() {
  if (fs.existsSync(CONFIG_OUT)) {
    fs.unlinkSync(CONFIG_OUT);
    return true;
  }
  return false;
}

async function evalCfg(sem, qset, gt, cfg) {
  const rows = [];
  const times = [];
  for (const g of gt) {
    for (const lang of LANGS) {
      const q = String(g.concept[lang]);
      const t0 = Date.now();
      const res = await sem.search(q, Object.assign({ limit: TOPK }, cfg));
      times.push(Date.now() - t0);
      const got = (res && res.emails ? res.emails : []).map((e) => e.id);
      const rel = g.ids;
      let rr = 0, p3 = 0, top1Hit = false;
      for (let i = 0; i < got.length && i < TOPK; i++) {
        if (rel.has(got[i])) {
          if (rr === 0) rr = 1 / (i + 1);
          if (i < 3) p3++;
          if (i === 0) top1Hit = true;
        }
      }
      rows.push({ lang, rel, rr, p3: p3 / 3, top1: top1Hit });
    }
  }
  times.sort((a, b) => a - b);
  const m = metricsFromRows(rows);
  m.p50ms = times[Math.floor(times.length / 2)] || 0;
  return m;
}

async function main() {
  const dryRun = process.argv.includes("--dry-run");
  const reset = process.argv.includes("--reset");
  if (reset) {
    const removed = resetConfig();
    console.log(removed ? "RESET: persisted optim config deleted (back to defaults)." : "RESET: no persisted config found.");
    process.exit(0);
  }

  const intel = require(SRC + "/src/email/email-intelligence.js");
  const { EmailSemantic } = require(SRC + "/src/email/email-semantic.js");
  const embedder = require(SRC + "/src/memory/local-embedder");

  await intel.init({ dataDir: DATA_DIR, config: {} });
  const entries = intel._loadArchiveEmails(MAX_EMAILS);
  console.log("ARCHIVE: " + entries.length + " emails");


  // Boot sequence identical to scripts/email-hybrid-bench.js (proven harness).
  const sem = new EmailSemantic({ intelligence: intel, log: { info() {}, warn() {}, error() {} } });
  sem.setEmbedder(embedder);
  sem.setCacheDir(path.join(DATA_DIR, "system", "email-semantic"));
  const ok = await sem._ensureIndex();
  if (!ok) throw new Error("semantic index not ready");
  console.log("INDEX ready vectors=" + sem._vectors.size);

  // Ground truth is built FROM the indexed pool (self-consistency at any archive
  // scale): the deployed retriever can only ever return pool ids, so the bench
  // must score against pool ids. Reading the pool files directly (via _meta.file)
  // gives full textBody for matching — same field convention as the hybrid bench.
  // Ids are identical by construction; restrictGtToPool() re-asserts that invariant.
  const poolText = new Map();
  for (const [id, m] of sem._meta) {
    try {
      const e = JSON.parse(fs.readFileSync(m.file, "utf-8"));
      const to = Array.isArray(e.to) ? e.to.join(" ") : e.to || "";
      const atts = Array.isArray(e.attachments) ? e.attachments.map((a) => (a && a.filename) || "").join(" ") : "";
      poolText.set(id, [e.subject, e.from, to, atts, e.textBody || e.snippet || ""].join(" ").toLowerCase());
    } catch (_) {
      /* unreadable pool file → excluded from ground truth */
    }
  }
  const gt = CONCEPTS.map((c) => {
    const terms = LANGS.map((l) => String(c[l]).toLowerCase());
    const ids = new Set();
    for (const [id, txt] of poolText) if (terms.some((t) => txt.includes(t))) ids.add(id);
    return { concept: c, ids };
  });

  const poolRes = restrictGtToPool(gt, sem._meta.keys()); // invariant: identity
  let poolDrift = 0;
  for (let i = 0; i < gt.length; i++) if (gt[i].ids.size !== poolRes.gt[i].ids.size) poolDrift++;
  if (poolDrift > 0) console.log("⚠️ pool id drift on " + poolDrift + " concepts (index meta mismatch — investigate)");
  console.log(
    "INDEXED POOL: " +
      sem._meta.size +
      " emails (of " +
      entries.length +
      " archive) | concepts score-able: " +
      poolRes.keptConcepts +
      "/" +
      gt.length +
      (poolRes.keptConcepts < 5 ? "  ⚠️ few reachable concepts — raise YOY_EMAIL_MAX_EMBED to widen the pool" : ""),
  );

  const qset = [];
  for (const g of poolRes.gt) for (const lang of LANGS) qset.push({ q: String(g.concept[lang]), g, lang });
  console.log("GROUND TRUTH: " + poolRes.gt.filter((g) => g.ids.size > 0).length + "/" + poolRes.gt.length + " concepts have relevant mail in the indexed pool");

  const cands = candidateGrid(DEFAULT_CFG);
  console.log("CANDIDATES: " + cands.length + " configs" + (dryRun ? " (dry-run: listing only)" : ""));
  if (dryRun) {
    for (const cfg of cands) console.log("  rrfK=" + cfg.rrfK + " " + Object.entries(cfg.weights).map(([k, v]) => k + "=" + v).join(" "));
    console.log("DRY_RUN: no sweep, no writes.");
    process.exit(0);
  }

  const t0 = Date.now();
  const baseM = await evalCfg(sem, qset, gt, DEFAULT_CFG);
  console.log("BASELINE  " + JSON.stringify(baseM));

  let best = null; // {cfg, m, gain}
  let tried = 0;
  for (const cfg of cands) {
    if (JSON.stringify([cfg.rrfK, cfg.weights]) === JSON.stringify([DEFAULT_CFG.rrfK, DEFAULT_CFG.weights])) continue; // baseline itself
    tried++;
    const m = await evalCfg(sem, qset, gt, cfg);
    const d = decide(baseM, m);
    const tag = "rrfK=" + cfg.rrfK + " " + Object.entries(cfg.weights).map(([k, v]) => k + "=" + v).join(" ");
    console.log("  [" + tried + "/" + (cands.length - 1) + "] " + tag + " → comp=" + composite(m) + " gain=" + d.gain + (d.improved ? " ✅" : ""));
    if (d.improved && (!best || d.gain > best.gain)) best = { cfg, m, gain: d.gain };
  }

  const payload = {
    at: new Date().toISOString(),
    archiveEmails: entries.length,
    candidates: tried,
    baseline: baseM,
    baselineComposite: composite(baseM),
    elapsedMs: Date.now() - t0,
  };

  if (best) {
    payload.result = "IMPROVED";
    payload.winner = { cfg: best.cfg, metrics: best.m, gain: best.gain, env: cfgToEnv(best.cfg) };
    fs.writeFileSync(CONFIG_OUT, JSON.stringify({ at: payload.at, env: cfgToEnv(best.cfg), metrics: best.m }, null, 2));
    console.log("\nWINNER " + JSON.stringify(best.cfg) + "  gain=" + best.gain + "  → " + CONFIG_OUT);
  } else {
    payload.result = "NO_IMPROVEMENT";
    const rolled = resetConfig(); // rollback: drop any stale winner
    payload.rolledBackPersisted = rolled;
    console.log("\nNO_IMPROVEMENT — rolling back" + (rolled ? " (deleted stale persisted config)" : "") + ". Defaults stand.");
  }
  fs.writeFileSync(RESULT_OUT, JSON.stringify(payload, null, 2));
  console.log("RESULT_FILE=" + RESULT_OUT);
  console.log("TOTAL_MS=" + payload.elapsedMs);
  process.exit(payload.result === "IMPROVED" ? 0 : 2);
}

if (require.main === module) {
  main().catch((e) => {
    console.error("OPTIM_LOOP_ERR: " + (e && e.message));
    console.error(e && e.stack);
    process.exit(1);
  });
}

module.exports = {
  _internals: { CONCEPTS, LANGS, candidateGrid, DEFAULT_CFG, composite, metricsFromRows, decide, cfgToEnv, resetConfig, restrictGtToPool, EPS, P50_TOLERANCE },
};
