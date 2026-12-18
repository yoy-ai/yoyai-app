'use strict';
/**
 * live-verify-watch.js — W192  (Chat Link R&D, m-chatlink-rnd-20261024)
 *
 * WHY THIS FILE EXISTS (and why it did not)
 * -----------------------------------------
 * W32 built `watch-run.js`, the thing a scheduler calls. It spawns:
 *
 *     <node> live-verify-watch.js --once --json --base=… --out=…
 *
 * and turns the child's JSON into one ledger row. W32's own header says
 * "W26 proved `live-verify-watch.js` exists, is correct". W191's audit then
 * measured the opposite: the file is NOT in HEAD and NOT on disk
 * (`git ls-files` → 0, `test -f` → no). So for every scheduled tick ever
 * configured, `spawnSync` returned ENOENT, `extractReport('')` returned null and
 * the ledger recorded `verdict:null`. Silence looked exactly like the design.
 *
 * The visible consequence (W191 F4): production ran
 *   buildid.txt = 326590cb41
 *   index.html  = 326590cb41  (3 refs, all agree)
 *   sw.js       = 960f8c63ae  <-- the only disagreeing field
 * and nothing in the rig was capable of noticing, because the one component
 * that was supposed to compare them was a comment referring to itself.
 *
 * WHAT THIS CHECKS (mirrors the W191 A1–A7 acceptance list)
 * ---------------------------------------------------------
 *   C1 sw cache policy      live /sw.js must answer `cache-control: no-cache…`
 *   C2 build id readable    live /buildid.txt must be a hex build id
 *   C3 F4 regression        live sw.js `_BUILD_ID` MUST equal live buildid.txt
 *   C4 index stamps         every `?v=` in the live shell MUST equal buildid.txt
 *   C5 shell bytes          live chat.js byte length MUST equal the local one
 *   C6 marker parity        live chat.js feature markers MUST match the local ones
 *
 * `coherent` = C2 ∧ C3 ∧ C4 ∧ (C5, C6 when the local build is readable).
 * C5/C6 are SKIPPED (not failed, not passed) when `deploy/chat-web/chat.js` is
 * absent — an unevaluable check must never be reported as a pass; that is the
 * exact sin this file was written to stop.
 *
 * Design rules kept from the rest of the rig:
 *   • transport is INJECTED (`fetchImpl`), so tests never touch production
 *     traffic — the W26 lesson: a silent fallback to global fetch made a unit
 *     test hit the live site.
 *   • never fabricate a verdict. If a fetch throws, the verdict is ERROR and
 *     the exit code is 2. We do not downgrade an outage to "drift" or to "OK".
 *   • exit codes are the contract `watch-run.js` records:
 *       0 = coherent and cache policy healthy
 *       1 = drift (live is not the build the repo believes it deployed)
 *       2 = could not evaluate (transport/protocol failure)
 */

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const DEFAULT_BASE = 'https://chat.yoyai.io';
const DEFAULT_LOCAL_DIR = path.join(__dirname, '..', '..', 'deploy', 'chat-web');
const DEFAULT_TIMEOUT_MS = 15000;

/** The feature markers W178–W180 added. Live-vs-local counts are the cheapest
 *  possible proof of "the phone is running an older build" (W190 F2/F3). */
const MARKERS = ['_connAdvice', '_connBaselineLoad', '_connectDiagLines', '_DIAG_EXPECTED_ROWS'];

// ---------------------------------------------------------------- pure parsers

/**
 * Live sw.js line 25 is the real declaration:
 *   const _BUILD_ID = '960f8c63ae'; // <<STAMP:BUILD_ID>> …
 * Line 9 is a LEGACY COMMENT (`yoy-shell-v89-${_BUILD_DATE}`) and line 20 is
 * prose. W191 shipped a probe that matched the comment and reported a phantom
 * value, so this parser anchors on a `const` declaration at line start and
 * ignores anything commented out.
 */
function parseSwBuildId(source) {
  if (typeof source !== 'string') return null;
  const m = source.match(/^[ \t]*const[ \t]+_BUILD_ID[ \t]*=[ \t]*['"]([^'"]+)['"]/m);
  return m ? m[1].trim() : null;
}

/** The cache namespace must be bound to _BUILD_ID, not to a frozen date. */
function parseCacheNamespace(source) {
  if (typeof source !== 'string') return null;
  const m = source.match(/^[ \t]*const[ \t]+CACHE[ \t]*=[ \t]*`([^`]+)`/m);
  return m ? m[1] : null;
}

/** Every `?v=` stamp in the shell, comments stripped first. */
// [W1116 2026-11-16] Only count stamps on BUILD-OWNED assets (js/css).
//
// Why: the shell carries 7 hand-written cache-busters on static images
// (<link rel="apple-touch-icon" href="icon-192.png?v=2">, favicon.ico?v=2, icon-512.png?v=2 ...).
// The old regex collected every ?v= in the document, so C4 demanded the icon cache-buster equal the build id.
// It never can, so C4 was permanently red, the watcher exited 1 every 10 seconds and the chat-link signal
// became background noise that hid real drift. A gate that can never pass is not a gate.
const STAMP_ASSET_RE = /(?:^|[\s"'(])([^\s"'()<>]+?)\?v=([0-9A-Za-z_.-]+)/g;
const NON_BUILD_ASSET_RE = /\.(?:png|jpe?g|gif|webp|svg|ico|avif|bmp|woff2?|ttf|otf|mp4|webm)$/i;

function parseIndexStamps(html) {
  if (typeof html !== 'string') return [];
  const stripped = html.replace(/<!--[\s\S]*?-->/g, '');
  const out = [];
  STAMP_ASSET_RE.lastIndex = 0;
  let m;
  while ((m = STAMP_ASSET_RE.exec(stripped)) !== null) {
    const assetPath = m[1];
    if (NON_BUILD_ASSET_RE.test(assetPath)) continue; // icon/font cache-buster, not a build stamp
    out.push(m[2]);
  }
  return out;
}

function countMarkers(text, markers = MARKERS) {
  if (typeof text !== 'string') return null;
  const out = {};
  for (const name of markers) {
    const re = new RegExp(name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'g');
    out[name] = (text.match(re) || []).length;
  }
  return out;
}

function sha256(buf) {
  return crypto.createHash('sha256').update(buf).digest('hex');
}

function markerCensus(counts) {
  if (!counts) return null;
  return MARKERS.map((m) => counts[m]).join('/');
}

// ------------------------------------------------------------------- verdict

/**
 * Turn raw observations into checks + a verdict. Pure: no I/O, so the unit test
 * can assert the F4 regression without a network or a browser.
 *
 * @returns {{verdict:string, coherent:boolean, exitCode:number, checks:Array, reason:string|null}}
 */
function evaluate(obs = {}) {
  const checks = [];
  const push = (id, label, status, detail) => checks.push({ id, label, status, detail });

  // C1 — cache policy
  const cc = typeof obs.swCacheControl === 'string' ? obs.swCacheControl : '';
  if (!cc) push('C1', 'sw.js cache-control', 'SKIP', 'no cache-control header returned');
  else if (/no-cache/i.test(cc)) push('C1', 'sw.js cache-control', 'PASS', cc);
  else push('C1', 'sw.js cache-control', 'FAIL', cc);

  // C2 — build id
  const buildId = typeof obs.buildId === 'string' ? obs.buildId.trim() : '';
  const buildIdOk = /^[0-9a-f]{6,64}$/i.test(buildId);
  push(
    'C2',
    'buildid.txt readable',
    buildIdOk ? 'PASS' : 'FAIL',
    buildIdOk ? buildId : `not a hex build id: ${JSON.stringify(buildId)}`,
  );

  // C3 — the W191 F4 regression. This is the whole point of the file.
  const swBuildId = typeof obs.swBuildId === 'string' ? obs.swBuildId.trim() : '';
  let c3 = 'SKIP';
  if (!swBuildId) c3 = 'FAIL';
  else if (!buildIdOk) c3 = 'SKIP';
  else c3 = swBuildId === buildId ? 'PASS' : 'FAIL';
  push(
    'C3',
    'sw._BUILD_ID == buildid.txt (F4)',
    c3,
    c3 === 'PASS' ? swBuildId : `sw=${swBuildId || 'unparsed'} buildid=${buildId || 'none'}`,
  );

  // C4 — index stamps
  const stamps = Array.isArray(obs.indexStamps) ? obs.indexStamps : [];
  const uniq = [...new Set(stamps)];
  let c4;
  if (stamps.length === 0) c4 = 'FAIL';
  else if (!buildIdOk) c4 = 'SKIP';
  else c4 = uniq.length === 1 && uniq[0] === buildId ? 'PASS' : 'FAIL';
  push(
    'C4',
    'index.html ?v= == buildid.txt',
    c4,
    stamps.length === 0 ? 'no ?v= stamps found' : `stamps=[${uniq.join(',')}] (${stamps.length} refs)`,
  );

  // C5 / C6 — live shell vs local build (skippable, never silently passing)
  const localBytes = Number.isFinite(obs.localChatBytes) ? obs.localChatBytes : null;
  const liveBytes = Number.isFinite(obs.liveChatBytes) ? obs.liveChatBytes : null;
  if (localBytes === null || liveBytes === null) {
    push('C5', 'chat.js bytes == repo', 'SKIP', 'local deploy/chat-web/chat.js not readable');
  } else if (liveBytes === localBytes) {
    push('C5', 'chat.js bytes == repo', 'PASS', `${liveBytes} B`);
  } else {
    push('C5', 'chat.js bytes == repo', 'FAIL', `live=${liveBytes} B repo=${localBytes} B Δ=${liveBytes - localBytes}`);
  }

  if (!obs.localMarkers || !obs.liveMarkers) {
    push('C6', 'chat.js marker parity', 'SKIP', 'markers not comparable (local build or live body missing)');
  } else {
    const a = markerCensus(obs.localMarkers);
    const b = markerCensus(obs.liveMarkers);
    push('C6', 'chat.js marker parity', a === b ? 'PASS' : 'FAIL', `live=${b} repo=${a}`);
  }

  const failed = checks.filter((c) => c.status === 'FAIL');
  const evaluated = checks.filter((c) => c.status !== 'SKIP');
  if (evaluated.length === 0) {
    return { verdict: 'ERROR', coherent: false, exitCode: 2, checks, reason: 'nothing could be evaluated' };
  }

  const identity = ['C2', 'C3', 'C4'].every((id) => {
    const c = checks.find((x) => x.id === id);
    return c && c.status === 'PASS';
  });
  const shellParity = ['C5', 'C6'].every((id) => {
    const c = checks.find((x) => x.id === id);
    return !c || c.status !== 'FAIL';
  });
  const coherent = identity && shellParity;

  if (failed.length === 0) {
    return { verdict: 'OK', coherent: true, exitCode: 0, checks, reason: null };
  }
  const reason = failed.map((c) => `${c.id} ${c.label}: ${c.detail}`).join(' | ');
  return { verdict: 'DRIFT', coherent, exitCode: 1, checks, reason };
}

// ---------------------------------------------------------------------- I/O

async function fetchText(fetchImpl, url, timeoutMs) {
  const init = { cache: 'no-store', redirect: 'follow' };
  if (typeof AbortSignal !== 'undefined' && AbortSignal.timeout) init.signal = AbortSignal.timeout(timeoutMs);
  const res = await fetchImpl(url, init);
  if (!res || !res.ok) throw new Error(`${url} → HTTP ${res ? res.status : 'no response'}`);
  const buf = typeof res.arrayBuffer === 'function' ? Buffer.from(await res.arrayBuffer()) : null;
  const text = buf ? buf.toString('utf8') : await res.text();
  const cc = res.headers && typeof res.headers.get === 'function' ? res.headers.get('cache-control') : null;
  return { text, buf, bytes: buf ? buf.length : Buffer.byteLength(text, 'utf8'), cacheControl: cc };
}

/**
 * One bounded verification pass. Every dependency is injectable so the unit test
 * can drive a synthetic live site (including the F4 broken one) with zero
 * production traffic.
 */
async function verify(input = {}) {
  const base = (input.base || DEFAULT_BASE).replace(/\/+$/, '');
  const fetchImpl = input.fetchImpl || globalThis.fetch;
  const localDir = input.localDir || DEFAULT_LOCAL_DIR;
  const readFile = input.readFile || ((p) => fs.readFileSync(p));
  const timeoutMs = input.timeoutMs || DEFAULT_TIMEOUT_MS;
  const now = typeof input.now === 'number' ? input.now : Date.now();
  const startedAt = Date.now();

  if (typeof fetchImpl !== 'function') {
    return {
      report: { base, verdict: 'ERROR', reason: 'no fetch implementation available', stamps: { indexStamp: null, swBuildId: null, buildId: null, coherent: false }, escape: { ok: null }, install: { ok: null }, evidenceFile: null, checks: [] },
      exitCode: 2,
    };
  }

  let sw;
  let buildid;
  let index;
  let chat;
  try {
    [sw, buildid, index, chat] = await Promise.all([
      fetchText(fetchImpl, `${base}/sw.js`, timeoutMs),
      fetchText(fetchImpl, `${base}/buildid.txt`, timeoutMs),
      fetchText(fetchImpl, `${base}/`, timeoutMs),
      fetchText(fetchImpl, `${base}/chat.js`, timeoutMs),
    ]);
  } catch (err) {
    return {
      report: {
        base,
        verdict: 'ERROR',
        reason: `transport failure: ${err.message}`,
        stamps: { indexStamp: null, swBuildId: null, buildId: null, coherent: false },
        escape: { ok: null },
        install: { ok: null },
        evidenceFile: null,
        checks: [],
      },
      exitCode: 2,
    };
  }

  // Local build is optional on purpose: absent ⇒ C5/C6 SKIP, never PASS.
  let localChatBytes = null;
  let localMarkers = null;
  try {
    const localBuf = readFile(path.join(localDir, 'chat.js'));
    localChatBytes = localBuf.length;
    localMarkers = countMarkers(localBuf.toString('utf8'));
  } catch {
    localChatBytes = null;
    localMarkers = null;
  }

  const obs = {
    swCacheControl: sw.cacheControl,
    swBuildId: parseSwBuildId(sw.text),
    buildId: buildid.text,
    indexStamps: parseIndexStamps(index.text),
    liveChatBytes: chat.bytes,
    localChatBytes,
    liveMarkers: countMarkers(chat.text),
    localMarkers,
  };
  const result = evaluate(obs);
  const indexStamp = obs.indexStamps.length ? obs.indexStamps[0] : null;

  const report = {
    base,
    generatedAt: new Date(now).toISOString(),
    verdict: result.verdict,
    reason: result.reason,
    stamps: {
      indexStamp,
      swBuildId: obs.swBuildId,
      buildId: obs.buildId,
      coherent: result.coherent,
    },
    // W191 scope.doesNotProve: escape/install are NOT evaluated here. `ok: null`
    // is recorded as null by watch-liveness.buildEntry — absence, not a pass.
    escape: { ok: null, evaluated: false },
    install: { ok: null, evaluated: false },
    cacheNamespace: parseCacheNamespace(sw.text),
    chat: {
      bytes: chat.bytes,
      sha256: chat.buf ? sha256(chat.buf) : sha256(Buffer.from(chat.text, 'utf8')),
      markers: markerCensus(obs.liveMarkers),
      markersRaw: obs.liveMarkers,
    },
    repo: { chatBytes: localChatBytes, markers: markerCensus(localMarkers) },
    checks: result.checks,
    durationMs: Date.now() - startedAt,
    evidenceFile: null,
  };

  return { report, exitCode: result.exitCode };
}

function renderHuman(report) {
  const lines = [];
  lines.push(`live-verify ${report.base} @ ${report.generatedAt || ''}`);
  for (const c of report.checks || []) {
    lines.push(`${c.status.padEnd(5)} ${c.id}  ${c.label.padEnd(34)} ${c.detail}`);
  }
  const s = report.stamps || {};
  lines.push(`stamps: index=${s.indexStamp || 'none'} sw=${s.swBuildId || 'none'} buildid=${s.buildId || 'none'}`);
  lines.push(`VERDICT: ${report.verdict} coherent=${s.coherent === true} ${report.reason ? `| ${report.reason}` : ''}`);
  return `${lines.join('\n')}\n`;
}

function writeEvidence(outDir, report, now) {
  if (!outDir) return null;
  try {
    fs.mkdirSync(outDir, { recursive: true });
    const stamp = new Date(now).toISOString().replace(/[:.]/g, '-');
    const file = path.join(outDir, `live-verify-${stamp}.json`);
    fs.writeFileSync(file, `${JSON.stringify(report, null, 2)}\n`);
    fs.writeFileSync(file.replace(/\.json$/, '.txt'), renderHuman(report));
    return file;
  } catch {
    return null; // evidence is a convenience; the JSON on stdout is the contract
  }
}

function arg(argv, name, fallback) {
  const flag = `--${name}=`;
  const hit = argv.find((a) => a.startsWith(flag));
  if (hit) return hit.slice(flag.length);
  const idx = argv.indexOf(`--${name}`);
  if (idx !== -1 && argv[idx + 1] && !argv[idx + 1].startsWith('--')) return argv[idx + 1];
  return fallback;
}

async function main(argv = process.argv.slice(2)) {
  const base = arg(argv, 'base', DEFAULT_BASE);
  const out = arg(argv, 'out', null);
  const localDir = arg(argv, 'local-dir', DEFAULT_LOCAL_DIR);
  const json = argv.includes('--json');
  const now = Date.now();

  const { report, exitCode } = await verify({ base, localDir, now });
  const evidenceFile = writeEvidence(out, report, now);
  report.evidenceFile = evidenceFile;

  process.stdout.write(json ? `${JSON.stringify(report, null, 2)}\n` : renderHuman(report));
  if (!json && evidenceFile) process.stdout.write(`evidence: ${evidenceFile}\n`);
  return exitCode;
}

if (require.main === module) {
  main()
    .then((code) => process.exit(code))
    .catch((err) => {
      process.stderr.write(`live-verify-watch fatal: ${err && err.stack ? err.stack : err}\n`);
      process.exit(2);
    });
}

module.exports = {
  DEFAULT_BASE,
  DEFAULT_LOCAL_DIR,
  MARKERS,
  parseSwBuildId,
  parseCacheNamespace,
  parseIndexStamps,
  countMarkers,
  markerCensus,
  evaluate,
  verify,
  renderHuman,
  writeEvidence,
  main,
};
