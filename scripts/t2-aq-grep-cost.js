#!/usr/bin/env node
/**
 * T2-AQ — Prove or refute: grep lane cost tracks FILE COUNT, not data size.
 *
 * Controlled measurement on three corpus variants holding the same content:
 *   (a) live layout copy          (David: 678 files = 135 .jsonl + 543 .json)
 *   (b) re-bucketed ~monthly      (.jsonl lines byte-exact concat; .json docs
 *                                  re-emitted as one NDJSON line each)
 *   (c) single file               (same, one bucket)
 *
 * Production-faithful: times DCIStore.grep() — the REAL ripgrep lane
 * (spawn rg + stream parse + session dedupe + IDF scoring) — end to end.
 * Query set: frozen t2-samples-v1.json ids, round-robin across categories.
 * Cache-warm: one full discarded pass, then the measured pass.
 *
 * Usage:
 *   node t2aq-grep-cost.js [--corpus <dir>] [--scratch <dir>] [--queries 12]
 */
const fs = require("fs");
const fsp = fs.promises;
const path = require("path");

const REPO = "/Users/andyliteco.com.au/YOY/source";
const SAMPLES = "/Users/andyliteco.com.au/YOY/Benchmark/data/t2-samples-v1.json";

function arg(name, def) {
  const i = process.argv.indexOf(name);
  return i >= 0 ? process.argv[i + 1] : def;
}
const corpusDir = arg("--corpus", "/Users/andyliteco.com.au/YOY/DavidParker/dci-corpus");
const scratch = arg("--scratch", path.join(process.env.HOME, "YOY/DavidParker/workspace/tmp/beat1631-t2aq"));
const NQ = parseInt(arg("--queries", "12"), 10);

function pct(arr, p) {
  const s = [...arr].sort((x, y) => x - y);
  return s[Math.min(s.length - 1, Math.floor((p / 100) * s.length))];
}

// ---------- corpus helpers ----------
async function listCorpus(dir) {
  return (await fsp.readdir(dir)).filter((f) => f.endsWith(".jsonl") || f.endsWith(".json")).sort();
}

async function dirStats(dir) {
  const files = await listCorpus(dir);
  let bytes = 0;
  for (const f of files) bytes += (await fsp.stat(path.join(dir, f))).size;
  return { files: files.length, bytes };
}

// (a) plain copy of the live layout
async function buildCopy(root) {
  const out = path.join(root, "dci-corpus");
  await fsp.mkdir(out, { recursive: true });
  for (const f of await listCorpus(corpusDir)) {
    await fsp.copyFile(path.join(corpusDir, f), path.join(out, f));
  }
  return root;
}

function monthOf(fname) {
  const m = fname.match(/(\d{4})-(\d{2})/);
  return m ? `${m[1]}-${m[2]}` : "misc";
}

// (b)/(c) re-bucket: .jsonl lines concatenated byte-exact; .json docs as one
// NDJSON line each (data-preserving; pretty-print whitespace normalised).
async function buildBucketed(root, single) {
  const out = path.join(root, "dci-corpus");
  await fsp.mkdir(out, { recursive: true });
  const streams = new Map();
  const w = (bucket) => {
    const key = single ? "all" : bucket;
    if (!streams.has(key)) {
      streams.set(key, fs.createWriteStream(path.join(out, key + ".jsonl")));
    }
    return streams.get(key);
  };
  let jsonlBytes = 0,
    jsonDocs = 0;
  for (const f of await listCorpus(corpusDir)) {
    const src = path.join(corpusDir, f);
    if (f.endsWith(".jsonl")) {
      let text = await fsp.readFile(src, "utf8");
      if (!text.endsWith("\n")) text += "\n";
      jsonlBytes += Buffer.byteLength(text);
      w(monthOf(f)).write(text);
    } else {
      const doc = JSON.parse(await fsp.readFile(src, "utf8"));
      jsonDocs += 1;
      w(monthOf(f)).write(JSON.stringify(doc) + "\n");
    }
  }
  await Promise.all([...streams.values()].map((s) => new Promise((r) => s.end(r))));
  return root;
}

// ---------- measurement ----------
async function measure(dataDir, queries) {
  const { DCIStore } = require(path.join(REPO, "src/memory-dci-pure/store.js"));
  const store = new DCIStore(dataDir);
  await store.init();
  store._log = { debug() {}, info() {}, warn() {}, error() {} }; // silence for clean timing
  // warm pass — primes FS cache, discarded
  for (const q of queries) await store.grep(q.text, { maxResults: 15 });
  const rows = [];
  for (const q of queries) {
    const t0 = process.hrtime.bigint();
    const r = await store.grep(q.text, { maxResults: 15 });
    const ms = Number(process.hrtime.bigint() - t0) / 1e6;
    rows.push({ id: q.id, ms: +ms.toFixed(1), hits: r.length });
  }
  return rows;
}

// ---------- main ----------
(async () => {
  const samples = JSON.parse(fs.readFileSync(SAMPLES, "utf8")).samples;
  const byCat = Object.keys(samples)
    .sort()
    .map((k) => samples[k]);
  const queries = [];
  for (let i = 0; queries.length < NQ; i++) {
    for (const arr of byCat) {
      if (arr[i]) {
        queries.push({ id: arr[i].id, text: arr[i].question });
        if (queries.length >= NQ) break;
      }
    }
  }
  await fsp.mkdir(scratch, { recursive: true });
  await buildCopy(path.join(scratch, "a"));
  await buildBucketed(path.join(scratch, "b"), false);
  await buildBucketed(path.join(scratch, "c"), true);

  const out = { corpus: corpusDir, queries: queries.map((q) => q.id), n: NQ, ts: new Date().toISOString() };
  for (const [name, root] of [
    ["a_current", path.join(scratch, "a")],
    ["b_monthly", path.join(scratch, "b")],
    ["c_single", path.join(scratch, "c")],
  ]) {
    const st = await dirStats(path.join(root, "dci-corpus"));
    const rows = await measure(root, queries);
    const ms = rows.map((r) => r.ms);
    out[name] = {
      files: st.files,
      bytes: st.bytes,
      p50_ms: +pct(ms, 50).toFixed(1),
      mean_ms: +(ms.reduce((x, y) => x + y, 0) / ms.length).toFixed(1),
      per_query: rows,
    };
  }
  const fa = out.a_current.files, fb = out.b_monthly.files, fc = out.c_single.files;
  const pa = out.a_current.p50_ms, pb = out.b_monthly.p50_ms, pc = out.c_single.p50_ms;
  out.verdict = {
    file_ratio_a_over_b: +(fa / fb).toFixed(2),
    p50_ratio_a_over_b: +(pa / pb).toFixed(2),
    file_ratio_a_over_c: +(fa / fc).toFixed(2),
    p50_ratio_a_over_c: +(pa / pc).toFixed(2),
    per_file_ms_a: +(pa / fa).toFixed(2),
    per_file_ms_b: +(pb / fb).toFixed(2),
    linear_in_file_count: pa / pb >= (fa / fb) * 0.6 && pc <= pb * 1.5,
  };
  fs.writeFileSync(path.join(scratch, "t2aq-result.json"), JSON.stringify(out, null, 2));
  console.log(
    JSON.stringify(
      {
        ids: out.queries,
        a_current: { files: fa, bytes: out.a_current.bytes, p50_ms: pa, mean_ms: out.a_current.mean_ms },
        b_monthly: { files: fb, bytes: out.b_monthly.bytes, p50_ms: pb, mean_ms: out.b_monthly.mean_ms },
        c_single: { files: fc, bytes: out.c_single.bytes, p50_ms: pc, mean_ms: out.c_single.mean_ms },
        verdict: out.verdict,
      },
      null,
      2,
    ),
  );
})().catch((e) => {
  console.error("FATAL", e);
  process.exit(1);
});
