#!/usr/bin/env node
/**
 * [T2-AQ 2026-11-15] Controlled experiment: does grep cost scale with corpus
 * FILE COUNT or with data volume?
 *
 * Context (queue 5.1 src/memory-dci-pure/store.js): Charles measured two
 * MacBook agents on the same build — DavidParker grep_at ~1470ms (135 .jsonl /
 * 21MB corpus) vs Brian 75-97ms (3 files / 14MB). Hypothesis: per-file
 * overhead (~11ms/file at 135 files) dominates, i.e. cost is linear in file
 * count, not bytes.
 *
 * Method (no live-corpus mutation — variants (b)/(c) are built in a scratch
 * dir from a full read of the live corpus):
 *   (a) LIVE   — the real corpus dir, untouched, read-only access
 *   (b) MONTH  — same entries re-bucketed into ~monthly .jsonl files
 *   (c) ONE    — same entries in exactly 1 .jsonl file
 * Same machine, same 12 frozen queries (10 realistic 1-3 term, 1 x 8-term,
 * 1 x prompt-sized 70-term that crosses the AC_SLOW_LANE_MIN_TERMS=64 lane),
 * 3 interleaved measured rounds x 12 queries = 36 samples per variant,
 * cache-warm (2 unmeasured warmup rounds first).
 *
 * Output: JSON on stdout — per-variant p50/p90/min/max grep_at ms, file
 * counts, bytes, per-file slope estimate, and content-equivalence digests
 * (top-15 user-text sha256 per query per variant) proving the three variants
 * rank the same conversations.
 *
 * Usage: node scripts/t2aq-grep-filecount-bench.js [--corpus <liveDir>]
 */

"use strict";

const fs = require("fs");
const fsp = require("fs").promises;
const path = require("path");
const crypto = require("crypto");
const { DCIStore } = require("../src/memory-dci-pure/store");

// ---------------------------------------------------------------------------
// Frozen query set (2026-11-15). Real user-memory vocabulary from this host's
// actual usage; deliberately mixed frequency. DO NOT EDIT — numbers published
// in the PR refer to exactly these strings.
const QUERIES = [
  { id: "q01", q: "whisper cantonese tts" },
  { id: "q02", q: "oauth port conflict" },
  { id: "q03", q: "memory vector embedding" },
  { id: "q04", q: "schedule task persistence bug" },
  { id: "q05", q: "relay message delay offline queue" },
  { id: "q06", q: "cantonese voice test" },
  { id: "q07", q: "deep research engine dead code" },
  { id: "q08", q: "billing invoice" },
  { id: "q09", q: "telegram bot webhook" },
  { id: "q10", q: "dci corpus search ranking" },
  {
    id: "q11",
    q: "merge conflict resolution strategy branch rebase cherry-pick",
  },
  {
    id: "q12",
    q: "the user reported that the scheduled task was not persisted correctly after restart so we traced the wrapper arguments through tools.js into the actual scheduler implementation and found the parameter names did not match the documented tool schema which meant every create action silently dropped its schedule fields and left the task unsaved until the next manual sync fixed the mapping",
  },
];

const ROUNDS = 3;
const WARMUP_ROUNDS = 2;
const MAX_RESULTS = 15;

// ---------------------------------------------------------------------------
function sha(s) {
  return crypto.createHash("sha256").update(s).digest("hex").slice(0, 16);
}

function pct(sorted, p) {
  if (!sorted.length) return null;
  const idx = Math.min(sorted.length - 1, Math.ceil((p / 100) * sorted.length) - 1);
  return sorted[Math.max(0, idx)];
}

function stats(samples) {
  const s = [...samples].sort((a, b) => a - b);
  return {
    n: s.length,
    p50: pct(s, 50),
    p90: pct(s, 90),
    min: s[0],
    max: s[s.length - 1],
    mean: +(s.reduce((a, b) => a + b, 0) / s.length).toFixed(1),
  };
}

async function dirStats(dir) {
  const names = await fsp.readdir(dir);
  let files = 0,
    bytes = 0,
    jsonl = 0,
    json = 0;
  for (const n of names) {
    if (!n.endsWith(".jsonl") && !n.endsWith(".json")) continue;
    files++;
    if (n.endsWith(".jsonl")) jsonl++;
    else json++;
    const st = await fsp.stat(path.join(dir, n));
    bytes += st.size;
  }
  return { files, jsonl, json, bytes };
}

// ---------------------------------------------------------------------------
// Build scratch variants from a full read of the live corpus.
// Entries = every parsable .jsonl line + every .json document (array or
// single) — exactly the document population store.grep() scans.
async function readLiveEntries(corpusDir) {
  const names = (await fsp.readdir(corpusDir)).filter(
    (n) => n.endsWith(".jsonl") || n.endsWith(".json"),
  );
  const entries = [];
  let badLines = 0;
  for (const n of names) {
    const full = path.join(corpusDir, n);
    if (n.endsWith(".jsonl")) {
      const lines = (await fsp.readFile(full, "utf8")).split("\n");
      for (const ln of lines) {
        const t = ln.trim();
        if (!t) continue;
        try {
          entries.push(JSON.parse(t));
        } catch {
          badLines++;
        }
      }
    } else {
      try {
        const doc = JSON.parse(await fsp.readFile(full, "utf8"));
        if (Array.isArray(doc)) entries.push(...doc);
        else if (doc && typeof doc === "object") entries.push(doc);
      } catch {
        badLines++;
      }
    }
  }
  return { entries, sourceFiles: names.length, badLines };
}

function entryMonth(e) {
  // entry.date observed as "2026-05-07 ..." — fall back to undated bucket
  const m = String(e?.date || "").match(/^(\d{4}-\d{2})/);
  return m ? m[1] : "undated";
}

async function buildBucketed(scratchRoot, entries, mode) {
  const dataDir = path.join(scratchRoot, mode);
  const corpusDir = path.join(dataDir, "dci-corpus");
  await fsp.mkdir(corpusDir, { recursive: true });
  await fsp.mkdir(path.join(dataDir, "legacyMemory"), { recursive: true });

  const handles = new Map(); // bucket -> fd
  for (const e of entries) {
    const key = mode === "monthly" ? entryMonth(e) : "all";
    let h = handles.get(key);
    if (!h) {
      h = await fsp.open(path.join(corpusDir, `${key}.jsonl`), "w");
      handles.set(key, h);
    }
    await h.write(JSON.stringify(e) + "\n");
  }
  for (const h of handles.values()) await h.close();
  return dataDir;
}

// ---------------------------------------------------------------------------
async function runVariant(store, label, measured) {
  const perQuery = new Map(); // qid -> samples[]
  const digests = new Map(); // qid -> sha of top-15 user text
  for (let round = 0; round < (measured ? ROUNDS : WARMUP_ROUNDS); round++) {
    for (const { id, q } of QUERIES) {
      const t0 = process.hrtime.bigint();
      const res = await store.grep(q, { maxResults: MAX_RESULTS });
      const ms = Number(process.hrtime.bigint() - t0) / 1e6;
      if (measured) {
        if (!perQuery.has(id)) perQuery.set(id, []);
        perQuery.get(id).push(+ms.toFixed(1));
        if (round === 0) {
          // Content digest, order-sensitive: proves variants rank the same
          // conversations even though session_id derives from the filename.
          const text = res.map((r) => (r.user || "").slice(0, 120)).join("\u0000");
          digests.set(id, sha(text));
        }
      }
    }
  }
  const all = [];
  for (const s of perQuery.values()) all.push(...s);
  const byQuery = {};
  for (const [qid, s] of perQuery) byQuery[qid] = stats(s);
  return { label, overall: stats(all), byQuery, digests: Object.fromEntries(digests) };
}

// ---------------------------------------------------------------------------
async function main() {
  const args = process.argv.slice(2);
  const corpusIdx = args.indexOf("--corpus");
  const liveCorpusDir =
    corpusIdx >= 0 ? path.resolve(args[corpusIdx + 1]) : path.join(process.env.HOME, "YOY/DavidParker/dci-corpus");

  if (!fs.existsSync(liveCorpusDir)) {
    console.error(`corpus dir not found: ${liveCorpusDir}`);
    process.exitCode = 1;
    return;
  }

  const scratchRoot = "/tmp/t2aq-scratch";
  await fsp.rm(scratchRoot, { recursive: true, force: true });
  await fsp.mkdir(scratchRoot, { recursive: true });

  // (a) LIVE — read-only DCIStore pointed straight at the real data dir.
  // grep() never writes (WriteQueue only fires on write paths) and we never
  // call init(), so the live corpus is untouched.
  const liveDataDir = path.dirname(liveCorpusDir);
  const storeLive = new DCIStore(liveDataDir);

  // (b)/(c) scratch variants from the same entries
  const { entries, sourceFiles, badLines } = await readLiveEntries(liveCorpusDir);
  const monthDataDir = await buildBucketed(scratchRoot, entries, "monthly");
  const oneDataDir = await buildBucketed(scratchRoot, entries, "single");
  const storeMonth = new DCIStore(monthDataDir);
  const storeOne = new DCIStore(oneDataDir);

  const variants = [
    { label: "live", store: storeLive, dir: liveCorpusDir },
    { label: "monthly", store: storeMonth, dir: path.join(monthDataDir, "dci-corpus") },
    { label: "single", store: storeOne, dir: path.join(oneDataDir, "dci-corpus") },
  ];

  // Warmup (unmeasured) — every variant, cache-warm requirement.
  for (const v of variants) await runVariant(v.store, v.label, false);

  // Measured rounds, interleaved variant-by-variant (round-robin whole-set).
  const perQuery = variants.map(() => new Map());
  const digestsAll = variants.map(() => new Map());
  for (let round = 0; round < ROUNDS; round++) {
    for (let vi = 0; vi < variants.length; vi++) {
      const v = variants[vi];
      for (const { id, q } of QUERIES) {
        const t0 = process.hrtime.bigint();
        const res = await v.store.grep(q, { maxResults: MAX_RESULTS });
        const ms = Number(process.hrtime.bigint() - t0) / 1e6;
        if (!perQuery[vi].has(id)) perQuery[vi].set(id, []);
        perQuery[vi].get(id).push(+ms.toFixed(1));
        if (round === 0) {
          const text = res.map((r) => (r.user || "").slice(0, 120)).join("\u0000");
          digestsAll[vi].set(id, sha(text));
        }
      }
    }
  }

  const out = {
    bench: "t2aq-grep-filecount",
    seed: "t2aq-queries-20261115",
    host: require("os").hostname(),
    rg: (() => {
      try {
        return require("child_process").execSync("rg --version").toString().split("\n")[0].trim();
      } catch {
        return "unavailable";
      }
    })(),
    liveCorpusDir,
    source: { files: sourceFiles, entries: entries.length, badLines },
    variants: await Promise.all(
      variants.map(async (v, vi) => {
        const st = await dirStats(v.dir);
        const all = [];
        for (const s of perQuery[vi].values()) all.push(...s);
        const byQuery = {};
        for (const [qid, s] of perQuery[vi]) byQuery[qid] = stats(s);
        return {
          label: v.label,
          files: st.files,
          jsonl: st.jsonl,
          json: st.json,
          bytes: st.bytes,
          overall: stats(all),
          byQuery,
          digests: Object.fromEntries(digestsAll[vi]),
        };
      }),
    ),
  };

  // Linearity: per-file slope between variants on p50.
  const [live, month, one] = out.variants;
  const slope = {
    perFileMs_live: +(live.overall.p50 / live.files).toFixed(3),
    perFileMs_month: +(month.overall.p50 / month.files).toFixed(3),
    perFileMs_single: +(one.overall.p50 / Math.max(1, one.files)).toFixed(3),
    ratio_live_vs_month_files: +(live.files / month.files).toFixed(2),
    ratio_live_vs_month_p50: +(live.overall.p50 / month.overall.p50).toFixed(2),
    ratio_live_vs_single_p50: +(live.overall.p50 / one.overall.p50).toFixed(2),
  };

  // Content equivalence across variants (digest match per query).
  const equiv = {};
  for (const { id } of QUERIES) {
    equiv[id] = {
      live_vs_month: live.digests[id] === month.digests[id],
      live_vs_single: live.digests[id] === one.digests[id],
    };
  }

  const report = { ...out, slope, equivalence: equiv };
  fs.writeFileSync(
    path.join(__dirname, "t2aq-grep-filecount-results.json"),
    JSON.stringify(report, null, 2),
  );
  console.log(JSON.stringify(report, null, 2));

  await fsp.rm(scratchRoot, { recursive: true, force: true });
}

main().catch((e) => {
  console.error(e);
  process.exitCode = 1;
});
