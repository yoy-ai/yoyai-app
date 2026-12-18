'use strict';
/**
 * live-fingerprint.js — W194  (Chat Link R&D, m-chatlink-rnd-20261024)
 *
 * WHY THIS FILE EXISTS (measured need, not a guess)
 * -------------------------------------------------
 * W194 heartbeat hit a question nobody in this rig could answer:
 *   "did the live chat.yoyai.io artifact set change, and WHEN?"
 * The ledger (`watch-ledger.jsonl`, 154 rows) records `swBuildId` and
 * `indexStamp` per tick, but NOT the bytes. So when live /sw.js turned out to be
 * the 17,097-byte v1.5.6 shell carrying a STALE id `960f8c63ae` while
 * buildid.txt said `326590cb41`, there was no way to say whether that happened
 * 3 minutes ago or 3 days ago — the ledger's ids were identical across both
 * states, so the mutation was invisible even to a probe that ran every 15 min.
 *
 * A build-id watcher cannot see a change that does not change the build id.
 * That is the exact class of defect Boss feels as "部電話卡住舊版, 冇人知幾時開始".
 *
 * WHAT THIS DOES
 * --------------
 * Fetches a fixed artifact set, records per artifact:
 *   status, redirect target, byte length, sha256, cache-control, and the build
 *   ids the artifact advertises (buildid.txt value / sw.js `_BUILD_ID` / every
 *   `?v=` stamp found in index.html).
 * Then diffs against the previous snapshot so a change is REPORTED WITH ITS
 * FIELD ("sw.js sha 49f4…→7c21…, 17097→17097 B, build id 960f8c63ae→f266de117b")
 * instead of being a mystery discovered three heartbeats later.
 *
 * HONESTY RULES (inherited from W192/W193 — they are not optional)
 *   • No snapshot ≠ unchanged. A first run reports `change.state = "BASELINE"`
 *     and `changed: null`. It is never laundered into `changed: []`.
 *   • Transport/protocol failure ⇒ verdict ERROR, exit 2. Never downgraded to
 *     DRIFT (which implies we measured the site) or OK.
 *   • `coherent` is a 3-value field: true / false / null. Missing inputs make it
 *     null, and null is never printed as a pass.
 *   • Exit codes stay the rig contract: 0 OK · 1 DRIFT · 2 cannot evaluate.
 *     A byte change that is coherent and labelled is NOT a failure — it is a
 *     deploy — so it stays exit 0 with `change.state = "CHANGED"`.
 *
 * Usage
 *   node live-fingerprint.js --json
 *   node live-fingerprint.js --json --snapshot=/tmp/fp.json      # diff + write
 *   node live-fingerprint.js --json --snapshot=/tmp/fp.json --no-write
 *   node live-fingerprint.js --base=https://chat.yoyai.io --json
 *
 * Transport is injectable (`fetchImpl`) so tests never touch production.
 */

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const DEFAULT_BASE = 'https://chat.yoyai.io';
const DEFAULT_ARTIFACTS = ['buildid.txt', 'sw.js', 'index.html', 'chat.js'];
const DEFAULT_TIMEOUT_MS = 15000;

// Same anchor as live-verify-watch.js: the DECLARATION at line start. The legacy
// comment `yoy-shell-v89-${_BUILD_DATE}` is NOT a build id and must not match.
const SW_ID_RE = /^[ \t]*const[ \t]+_BUILD_ID[ \t]*=[ \t]*['"]([^'"]+)['"]/m;
const INDEX_STAMP_RE = /\?v=([0-9a-z]{6,40})/g;
const HEX_ONLY = /^[0-9a-f]{6,40}$/;

// ------------------------------------------------------------------ parsers

function sha256(buf) {
  return crypto.createHash('sha256').update(buf).digest('hex');
}

/** Build id advertised by sw.js, or null. Never invents a value from comments. */
function parseSwBuildId(source) {
  if (typeof source !== 'string') return null;
  const m = source.match(SW_ID_RE);
  return m ? m[1].trim() : null;
}

/** buildid.txt is a bare id; anything else is not a build id. */
function parseBuildIdTxt(source) {
  if (typeof source !== 'string') return null;
  const t = source.trim();
  return HEX_ONLY.test(t) ? t : null;
}

/** Every distinct `?v=` stamp in the shell, in document order. */
function parseIndexStamps(html) {
  if (typeof html !== 'string') return [];
  const out = [];
  let m;
  INDEX_STAMP_RE.lastIndex = 0;
  while ((m = INDEX_STAMP_RE.exec(html)) !== null) {
    if (!out.includes(m[1])) out.push(m[1]);
  }
  return out;
}

/**
 * Coherence of the ids the phone would actually see.
 * Returns { coherent: true|false|null, driftFields: [...] }.
 * null = we do not have the inputs, so we may not answer.
 */
function evaluateCoherence(ids) {
  const buildidTxt = ids.buildidTxt || null;
  const swBuildId = ids.swBuildId || null;
  const stamps = Array.isArray(ids.indexStamps) ? ids.indexStamps.filter(Boolean) : [];
  if (!buildidTxt || stamps.length === 0) {
    return { coherent: null, driftFields: [], reason: 'missing buildid.txt or index ?v= stamps' };
  }
  const driftFields = [];
  if (swBuildId !== buildidTxt) {
    driftFields.push(`sw.js _BUILD_ID=${swBuildId === null ? 'unreadable' : swBuildId} != buildid.txt=${buildidTxt}`);
  }
  for (const s of stamps) {
    if (s !== buildidTxt) driftFields.push(`index ?v=${s} != buildid.txt=${buildidTxt}`);
  }
  return { coherent: driftFields.length === 0, driftFields, reason: null };
}

// ------------------------------------------------------------------ transport

async function fetchOne(base, name, { fetchImpl, timeoutMs }) {
  const url = base.replace(/\/+$/, '') + '/' + name;
  const doFetch = fetchImpl || globalThis.fetch;
  if (typeof doFetch !== 'function') {
    return { name, url, ok: false, error: 'no fetch implementation available' };
  }
  const ctrl = typeof AbortController === 'function' ? new AbortController() : null;
  const timer = ctrl ? setTimeout(() => ctrl.abort(), timeoutMs || DEFAULT_TIMEOUT_MS) : null;
  try {
    const res = await doFetch(url, ctrl ? { signal: ctrl.signal, redirect: 'follow' } : { redirect: 'follow' });
    const buf = Buffer.from(await res.arrayBuffer());
    const headers = res.headers && typeof res.headers.get === 'function'
      ? (h) => res.headers.get(h)
      : () => null;
    return {
      name,
      url,
      status: res.status,
      ok: res.ok,
      redirected: !!res.redirected,
      finalUrl: res.url || url,
      bytes: buf.length,
      sha256: sha256(buf),
      cacheControl: headers('cache-control'),
      etag: headers('etag'),
      text: buf.length <= 512 * 1024 ? buf.toString('utf8') : null,
    };
  } catch (err) {
    return { name, url, ok: false, error: (err && err.message) || String(err) };
  } finally {
    if (timer) clearTimeout(timer);
  }
}

/** Fetch the whole artifact set and reduce it to a comparable snapshot. */
async function fingerprint(opts = {}) {
  const base = opts.base || DEFAULT_BASE;
  const names = opts.artifacts || DEFAULT_ARTIFACTS;
  const generatedAt = new Date().toISOString();
  const results = [];
  for (const n of names) {
    results.push(await fetchOne(base, n, { fetchImpl: opts.fetchImpl, timeoutMs: opts.timeoutMs }));
  }

  const failures = results.filter((r) => !r.ok);
  const byName = Object.fromEntries(results.map((r) => [r.name, r]));
  const text = (n) => (byName[n] && byName[n].text) || null;

  const ids = {
    buildidTxt: parseBuildIdTxt(text('buildid.txt')),
    swBuildId: parseSwBuildId(text('sw.js')),
    indexStamps: parseIndexStamps(text('index.html')),
  };
  const coh = evaluateCoherence(ids);

  return {
    ok: failures.length === 0,
    base,
    generatedAt,
    artifacts: results.map((r) => ({
      name: r.name,
      url: r.url,
      status: r.status === undefined ? null : r.status,
      ok: !!r.ok,
      redirected: !!r.redirected,
      finalUrl: r.finalUrl || null,
      bytes: r.bytes === undefined ? null : r.bytes,
      sha256: r.sha256 || null,
      cacheControl: r.cacheControl === undefined ? null : r.cacheControl,
      error: r.error || null,
    })),
    ids,
    coherent: coh.coherent,
    driftFields: coh.driftFields,
    coherenceReason: coh.reason,
    fetchErrors: failures.map((r) => `${r.name}: ${r.error || 'HTTP ' + r.status}`),
  };
}

// ------------------------------------------------------------------ change set

/**
 * Diff two snapshots. Returns change.state:
 *   BASELINE  — no previous snapshot; `changed` is null ON PURPOSE
 *   UNCHANGED — every compared artifact has the same sha256
 *   CHANGED   — at least one artifact differs (named, with old→new sha and bytes)
 * Artifacts missing from either side are reported as added/removed, never
 * silently ignored.
 */
function diffSnapshots(prev, cur) {
  if (!prev || !Array.isArray(prev.artifacts) || prev.artifacts.length === 0) {
    return { state: 'BASELINE', since: null, changed: null, added: (cur.artifacts || []).map((a) => a.name), removed: [] };
  }
  const prevMap = new Map(prev.artifacts.map((a) => [a.name, a]));
  const curMap = new Map((cur.artifacts || []).map((a) => [a.name, a]));
  const changed = [];
  const added = [];
  const removed = [];
  for (const [name, c] of curMap) {
    const p = prevMap.get(name);
    if (!p) {
      added.push(name);
      continue;
    }
    if (p.sha256 !== c.sha256) {
      changed.push({
        name,
        from: p.sha256,
        to: c.sha256,
        bytesFrom: p.bytes,
        bytesTo: c.bytes,
        idFrom: p.name === 'sw.js' ? prev.ids && prev.ids.swBuildId : p.name === 'buildid.txt' ? prev.ids && prev.ids.buildidTxt : null,
        idTo: c.name === 'sw.js' ? cur.ids && cur.ids.swBuildId : c.name === 'buildid.txt' ? cur.ids && cur.ids.buildidTxt : null,
      });
    }
  }
  for (const name of prevMap.keys()) if (!curMap.has(name)) removed.push(name);
  const state = changed.length || added.length || removed.length ? 'CHANGED' : 'UNCHANGED';
  return { state, since: prev.generatedAt || null, changed, added, removed };
}

/**
 * The three-valued verdict. NEVER invents OK when the site could not be read;
 * NEVER calls a coherent, labelled change a failure.
 */
function classify(fp, change) {
  if (!fp.ok) {
    return { verdict: 'ERROR', exitCode: 2, ok: false, reason: 'cannot evaluate: ' + fp.fetchErrors.join('; ') };
  }
  if (fp.coherent === false) {
    return { verdict: 'DRIFT', exitCode: 1, ok: false, reason: 'live artifact set disagrees with itself: ' + fp.driftFields.join(' · ') };
  }
  if (fp.coherent === null) {
    return { verdict: 'ERROR', exitCode: 2, ok: false, reason: 'cannot decide coherence: ' + (fp.coherenceReason || 'missing inputs') };
  }
  return { verdict: 'OK', exitCode: 0, ok: true, reason: change.state === 'CHANGED' ? 'live changed, and the change is coherent' : 'live is coherent' };
}

// ------------------------------------------------------------------ snapshot io

function readSnapshot(file) {
  try {
    const raw = fs.readFileSync(file, 'utf8');
    return JSON.parse(raw);
  } catch (err) {
    if (err && err.code === 'ENOENT') return null; // genuinely absent -> BASELINE
    throw new Error('cannot read snapshot ' + file + ': ' + ((err && err.message) || err));
  }
}

function writeSnapshot(file, fp) {
  fs.mkdirSync(path.dirname(path.resolve(file)), { recursive: true });
  fs.writeFileSync(file, JSON.stringify(fp, null, 2) + '\n');
  return file;
}

// ------------------------------------------------------------------ rendering

function renderHuman(report) {
  const lines = [];
  lines.push(`live-fingerprint ${report.generatedAt}  base=${report.base}`);
  lines.push(`verdict=${report.verdict} exit=${report.exitCode} coherent=${String(report.coherent)}`);
  lines.push(`change.state=${report.change.state}${report.change.since ? ` since=${report.change.since}` : ''}`);
  for (const a of report.artifacts) {
    lines.push(
      `  ${a.name.padEnd(20)} ${String(a.status).padEnd(4)} ${String(a.bytes).padStart(8)} B  ${String(a.sha256).slice(0, 12)}  ${a.cacheControl || '(no cache-control)'}`
    );
  }
  lines.push(`  ids: buildid.txt=${report.ids.buildidTxt} sw.js=${report.ids.swBuildId} index=${report.ids.indexStamps.join(',') || '(none)'}`);
  if (report.change.state === 'CHANGED') {
    for (const c of report.change.changed) {
      lines.push(`  Δ ${c.name}: ${String(c.from).slice(0, 12)}→${String(c.to).slice(0, 12)} (${c.bytesFrom}→${c.bytesTo} B)${c.idFrom !== null && c.idFrom !== c.idTo ? ` id ${c.idFrom}→${c.idTo}` : ''}`);
    }
  }
  lines.push(`  why: ${report.reason}`);
  return lines.join('\n') + '\n';
}

// ------------------------------------------------------------------ main

function parseArgs(argv) {
  const args = argv.slice(2);
  const get = (prefix) => {
    const a = args.find((x) => x.startsWith(prefix));
    return a ? a.slice(prefix.length) : null;
  };
  return {
    base: get('--base=') || DEFAULT_BASE,
    snapshot: get('--snapshot='),
    json: args.includes('--json'),
    noWrite: args.includes('--no-write'),
    timeoutMs: Number(get('--timeout=')) || DEFAULT_TIMEOUT_MS,
  };
}

async function run(opts = {}) {
  const fp = await fingerprint(opts);
  // `previous` lets a caller diff in memory (tests, multi-sample watchers) without
  // touching disk. A snapshot FILE is only a serialisation of the same idea.
  let prev = opts.previous || null;
  if (!prev && opts.snapshot) {
    try {
      prev = readSnapshot(opts.snapshot);
    } catch (err) {
      // A corrupt snapshot must not be read as "unchanged", and must not stop a
      // measurement of the live site either: record it, keep previous = null.
      fp.snapshotError = (err && err.message) || String(err);
      prev = null;
    }
  }
  const change = diffSnapshots(prev, fp);
  const cls = classify(fp, change);
  const report = {
    ...cls,
    base: fp.base,
    generatedAt: fp.generatedAt,
    coherent: fp.coherent,
    driftFields: fp.driftFields,
    ids: fp.ids,
    artifacts: fp.artifacts,
    change,
    snapshotError: fp.snapshotError || null,
  };
  if (opts.snapshot && !opts.noWrite) {
    try {
      report.snapshotPath = writeSnapshot(opts.snapshot, fp);
    } catch (err) {
      report.snapshotError = 'cannot write snapshot: ' + ((err && err.message) || err);
    }
  }
  return report;
}

async function main(argv = process.argv) {
  const opts = parseArgs(argv);
  const report = await run(opts);
  process.stdout.write(opts.json ? JSON.stringify(report, null, 2) + '\n' : renderHuman(report));
  return report.exitCode;
}

if (require.main === module) {
  main()
    .then((code) => process.exit(code))
    .catch((err) => {
      process.stderr.write('live-fingerprint fatal: ' + ((err && err.stack) || err) + '\n');
      process.exit(2);
    });
}

module.exports = {
  DEFAULT_BASE,
  DEFAULT_ARTIFACTS,
  sha256,
  parseSwBuildId,
  parseBuildIdTxt,
  parseIndexStamps,
  evaluateCoherence,
  fingerprint,
  diffSnapshots,
  classify,
  readSnapshot,
  writeSnapshot,
  renderHuman,
  parseArgs,
  run,
  main,
};
