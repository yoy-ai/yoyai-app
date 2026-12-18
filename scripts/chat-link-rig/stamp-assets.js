#!/usr/bin/env node
/**
 * Chat Link — Asset stamp  [CHANGE 0005 — W170, 2026-10-27]
 * ===============================================================
 * WHY THIS REWRITE (F15, mechanically proven in W170)
 *   The v-W6b stamp computed the build id as
 *       sha256(chat.js + strings.js + sw.js)[0..10]
 *   while deploy/chat-web/sw.js EMBEDS that same id:
 *       const _BUILD_ID = '960f8c63ae'; // <<STAMP:BUILD_ID>>
 *   ⇒ SELF-REFERENCE. Injecting the id changes the bytes that produced it,
 *     so the sequence has no fixed point. Measured with the real production
 *     files (W170 evidence, evidence/W170/run-fixedpoint.txt):
 *         iter1 326590cb41 -> iter2 fe30acfaa9 -> iter3 3287d47c65
 *              -> iter4 ce9e0d1d23 -> iter5 83ee25f590 -> iter6 929567b489
 *     Not one iteration ever repeated. Consequence: NO script can legally
 *     stamp sw.js, so sw.js was hand-edited while index.html/buildid.txt were
 *     scripted — and production drifted:
 *         buildid.txt = 326590cb41 | index chip = 326590cb41
 *         sw.js _BUILD_ID = 960f8c63ae   ← WRONG (proves drift, 2026-10-27T22:57Z)
 *
 * FIX (0005)
 *   1. Hash sw.js in NORMALISED form (marker replaced by a fixed placeholder)
 *      ⇒ the id no longer depends on the id ⇒ a true fixed point exists and
 *        the stamp is idempotent (second run writes nothing).
 *   2. sw.js IS now stamped (marker injected) — one source of truth.
 *   3. buildid.txt IS now written by the same run (it never was before).
 *   4. index.html gets all FOUR references stamped — the pre-0005 script only
 *      touched `src=` refs and silently ignored:
 *         <span id="hdr-build">ID</span>                      (phone chip)
 *         navigator.serviceWorker.register('/sw.js?v=ID')     (SW update URL)
 *      A stale SW registration URL is what keeps a phone pinned to an old SW.
 *   5. `--check` verifies the 4-way invariant and exits 1 on ANY drift, naming
 *      the exact field. deploy-gate C6 hashed sw.js but never compared sw.js's
 *      marker against the id, so it structurally could not see this drift.
 *
 * FIX (W230 / PLAN unit D9b) — the precondition that was missing entirely
 *   6. Stamping now RUNS THE RECOVERY PREFLIGHT FIRST (offline, no network) and
 *      REFUSES to write when the 4-file recovery pack could not be built from
 *      this tree. Before this change `stamp:chat` had ZERO preconditions: on a
 *      tree with a MISSING upload file it minted a build id, created
 *      buildid.txt and printed success — after which `recovery-pack build`
 *      refuses forever, because a pack whose hashes lie is worse than no pack.
 *      W229 made "build succeeded <=> all 4 files certified" a deploy-gate
 *      precondition (C11); C11 cannot help the command that CREATES the drift.
 *      This is that other half.
 *
 *      Why refusing is correct and not a nuisance: the id is content-addressed,
 *      so in a CERTIFIED tree this id IS the manifest buildId, all six
 *      references already agree, and the run is a no-op (measured 2026-10-27:
 *      preflight buildId 3067236fbb === stamp expectedId 3067236fbb, IN_SYNC,
 *      exit 0 — pinned by w230 test 1). Therefore any run that WOULD write is by
 *      construction a run that moves bytes away from the certified baseline.
 *      That is legitimate during development; it just has to be said out loud
 *      (--allow-uncertified) and followed by a baseline re-emit.
 *
 *      `--check` is DELIBERATELY NOT GATED: the one tool that names the drifted
 *      field must keep working on a tree that has already drifted.
 *
 * Usage
 *   node stamp-assets.js                 # stamp (refuses if the pack is unbuildable)
 *   node stamp-assets.js --check         # exit 1 on drift, no writes, never gated
 *   node stamp-assets.js --json
 *   node stamp-assets.js --dir=<path>    # operate on another chat-web tree
 *   node stamp-assets.js --manifest=<p>  # gate a foreign tree against an explicit baseline
 *   node stamp-assets.js --allow-uncertified   # override DRIFT/STAMP_MISMATCH only
 *
 * Exit codes: 0 ok/fresh · 1 drift (--check) · 2 cannot run
 *             3 REFUSED by preflight (nothing written) · 4 stamped while
 *             uncertified (only reachable with --allow-uncertified)
 */
'use strict';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const ARGS = process.argv.slice(2);
const CHECK = ARGS.includes('--check');
const JSON_OUT = ARGS.includes('--json');
const DIR_ARG = (ARGS.find((a) => a.startsWith('--dir=')) || '').split('=')[1];
// W230: explicit baseline + the single documented override for the preflight gate.
const MANIFEST_ARG = ((ARGS.find((a) => a.startsWith('--manifest=')) || '').split('=')[1] || '');
const ALLOW_UNCERTIFIED = ARGS.includes('--allow-uncertified');

const WEB = DIR_ARG ? path.resolve(DIR_ARG) : path.resolve(__dirname, '..', '..', 'deploy', 'chat-web');
const INDEX = path.join(WEB, 'index.html');
const SW = path.join(WEB, 'sw.js');
const BUILDID_FILE = path.join(WEB, 'buildid.txt');
const ID_LEN = 10;

const MARK_RE = /const _BUILD_ID = '[0-9a-f]{6,40}';/;
const MARK_CAPTURE = /const _BUILD_ID = '([0-9a-f]{6,40})';/;
const PLACEHOLDER = "const _BUILD_ID = '__BUILD_ID__';";

function die(msg) {
  // W187: every "cannot run" path is exit 2 WITH verdict=ERROR in the payload,
  // so no consumer has to infer truth from an exit code (W186 lesson).
  if (JSON_OUT) console.log(JSON.stringify({ ok: false, mode: CHECK ? 'check' : 'stamp', verdict: 'ERROR', error: msg }));
  else console.error('stamp-assets: CANNOT RUN \u2014 ' + msg + ' (this is NOT drift)');
  process.exit(2);
}

// W187 P3: Node's default for an uncaught throw is exit 1 — the SAME code as
// genuine drift. Measured before this handler: chmod 000 chat.js produced a raw
// EACCES stack and exit 1, i.e. "your tree drifted" for a permissions problem.
process.on('uncaughtException', (err) => {
  die('uncaught ' + ((err && err.code) || 'exception') + ': ' + ((err && err.message) || err));
});

const HEX = '[0-9a-f]{6,40}';

/**
 * All four places index.html carries the build id.
 * NOTE (W170 bug found in harness run #1): replacements are TEMPLATE STRINGS,
 * not callbacks. A callback receives (match, p1..pn, offset, wholeString) and
 * appending the id as an extra argument silently landed on `offset` —
 * producing `chat.js?v=63ca6a3dbc55418`. Templates have no such trap.
 */
const INDEX_STAMPERS = [
  {
    name: 'chat.js src',
    re: new RegExp('(src\\s*=\\s*["\']chat\\.js)(\\?v=' + HEX + ')?(["\'])', 'g'),
    tpl: (id) => '$1?v=' + id + '$3',
  },
  {
    name: 'strings.js src',
    re: new RegExp('(src\\s*=\\s*["\']strings\\.js)(\\?v=' + HEX + ')?(["\'])', 'g'),
    tpl: (id) => '$1?v=' + id + '$3',
  },
  {
    name: 'conversations-sheet.js src',
    re: new RegExp('(src\\s*=\\s*["\x27]conversations-sheet\\.js)(\\?v=' + HEX + ')?(["\x27])', 'g'),
    tpl: (id) => '$1?v=' + id + '$3',
  },
  {
    name: 'settings-hub.js src',
    re: new RegExp('(src\\s*=\\s*["\x27]settings-hub\\.js)(\\?v=' + HEX + ')?(["\x27])', 'g'),
    tpl: (id) => '$1?v=' + id + '$3',
  },
  {
    name: 'offline-queue.js src',
    re: new RegExp('(src\\s*=\\s*[\"\\x27]offline-queue\\.js)(\\?v=' + HEX + ')?([\"\\x27])', 'g'),
    tpl: (id) => '$1?v=' + id + '$3',
  },
  {
    name: 'sw.js register',
    re: new RegExp('(/sw\\.js)(\\?v=' + HEX + ')?', 'g'),
    tpl: (id) => '$1?v=' + id,
  },
  {
    name: 'hdr-build chip',
    re: new RegExp('(id="hdr-build"[^>]*>)(' + HEX + ')(<)', 'g'),
    tpl: (id) => '$1' + id + '$3',
  },
];

function readOr(file, fallback) {
  try {
    return fs.readFileSync(file, 'utf8');
  } catch (e) {
    // W187 P1: only "genuinely absent" is evidence of drift. A permission/IO
    // error says NOTHING about the artifact, so it must not be laundered into
    // `actual: null` and then reported as a drift field.
    if (e && e.code === 'ENOENT') return fallback;
    die('cannot read ' + file + ' (' + ((e && e.code) || (e && e.message) || e) + ')');
  }
}

/**
 * Content-derived id that is INDEPENDENT of the id itself.
 * sw.js is hashed with its marker blanked to a fixed placeholder, so changes
 * anywhere else in sw.js still move the id, but the injected value cannot.
 */
function buildId() {
  // [W342 2026-11-07] SHELL_ASSETS are loaded as `<script src="x.js?v=<buildId>">`
  // and are listed in sw.js VERSIONED_SHELL, but they were NOT part of the hash.
  // Consequence (measured, Boss report 2026-11-07): editing ONLY settings-hub.js
  // left buildId unchanged → the ?v= URL was identical → the Cloudflare zone
  // cache (max-age=14400) and the phone's SW cache kept serving the OLD sheet,
  // so a shipped fix looked like it "came back". Any shell asset that rides on
  // the buildId must therefore contribute its bytes to it.
  const SHELL_ASSETS = ['settings-hub.js', 'conversations-sheet.js', 'offline-queue.js'];
  for (const f of ['chat.js', 'strings.js', 'sw.js', ...SHELL_ASSETS]) {
    if (!fs.existsSync(path.join(WEB, f))) die('missing ' + path.join(WEB, f));
  }
  const swText = fs.readFileSync(SW, 'utf8');
  if (!MARK_RE.test(swText)) die('sw.js has no `const _BUILD_ID = \'<hex>\';` marker to stamp');
  const h = crypto.createHash('sha256');
  for (const f of ['chat.js', 'strings.js', ...SHELL_ASSETS]) h.update(fs.readFileSync(path.join(WEB, f)));
  h.update(Buffer.from(swText.replace(MARK_RE, PLACEHOLDER), 'utf8'));
  return h.digest('hex').slice(0, ID_LEN);
}

/** Read the four current values (what the phone / SW would actually see). */
function readState() {
  const idx = readOr(INDEX, '');
  const swText = readOr(SW, '');
  const pick = (re) => {
    const m = idx.match(re);
    return m ? m[1] : null;
  };
  // Capture the id itself. Stripping non-hex from the WHOLE match was wrong:
  // the literal word "const" contains hex letters (c,s,t) so the marker read
  // back as "c960f8c63ae" and every comparison failed spuriously.
  const swMarker = (swText.match(MARK_CAPTURE) || [])[1] || null;
  return {
    buildidTxt: (readOr(BUILDID_FILE, '').trim() || null),
    swMarker: swMarker,
    chatRef: pick(new RegExp('src\\s*=\\s*["\']chat\\.js\\?v=(' + HEX + ')')),
    stringsRef: pick(new RegExp('src\\s*=\\s*["\']strings\\.js\\?v=(' + HEX + ')')),
    swRegisterRef: pick(new RegExp('/sw\\.js\\?v=(' + HEX + ')')),
    chip: pick(new RegExp('id="hdr-build"[^>]*>(' + HEX + ')<')),
  };
}

const id = buildId();
const before = readState();

// ── stamp index.html (all four references) ───────────────────────────────────
const originalIndex = readOr(INDEX, null);
if (originalIndex === null) die('missing ' + INDEX);
let nextIndex = originalIndex;
const indexChanges = [];
for (const s of INDEX_STAMPERS) {
  // Count first, then replace with a STRING template.
  // Bug found in W170 run #2: a replacer FUNCTION returns its value literally —
  // `$1`/`$3` are NOT expanded — so `<script src="chat.js?v=…">` was replaced by
  // the literal text `$1?v=63ca6a3dbc$3` and the tag vanished (index −37B,
  // zero `chat.js` refs left). String replacement expands groups correctly.
  const hits = (nextIndex.match(s.re) || []).length;
  if (hits === 0) die('index.html: no ' + s.name + ' reference found — refusing to claim a stamp');
  nextIndex = nextIndex.replace(s.re, s.tpl(id));
  indexChanges.push({ field: s.name, hits: hits });
}

// ── stamp sw.js marker + buildid.txt ────────────────────────────────────────
const originalSw = readOr(SW, '');
const nextSw = originalSw.replace(MARK_RE, "const _BUILD_ID = '" + id + "';");
const buildidText = id + '\n';

const writes = [];
if (nextIndex !== originalIndex) writes.push({ file: 'index.html', bytes: nextIndex.length });
if (nextSw !== originalSw) writes.push({ file: 'sw.js', bytes: nextSw.length });
if (readOr(BUILDID_FILE, '') !== buildidText) writes.push({ file: 'buildid.txt', bytes: buildidText.length });

// ── --check: the 4-way invariant (the thing deploy-gate could not see) ───────
const FIELDS = [
  ['buildid.txt', before.buildidTxt],
  ['sw.js _BUILD_ID', before.swMarker],
  ['index chat.js?v=', before.chatRef],
  ['index strings.js?v=', before.stringsRef],
  ['index /sw.js?v=', before.swRegisterRef],
  ['index hdr-build chip', before.chip],
];

if (CHECK) {
  const drift = FIELDS.filter((f) => f[1] !== id);
  const payload = {
    ok: drift.length === 0,
    mode: 'check',
    verdict: drift.length === 0 ? 'IN_SYNC' : 'DRIFT',
    expectedId: id,
    drift: drift.map((f) => ({ field: f[0], actual: f[1] })),
    fields: FIELDS.map((f) => f[0] + '=' + f[1]),
  };
  if (JSON_OUT) console.log(JSON.stringify(payload, null, 2));
  else {
    console.log('Chat Link build-id check — expected ' + id);
    for (const f of FIELDS) {
      const ok = f[1] === id;
      console.log('  ' + (ok ? 'OK  ' : 'DRIFT') + '  ' + f[0].padEnd(22) + ' ' + (f[1] || '(missing)'));
    }
    if (drift.length) console.log('  → ' + drift.length + ' of ' + FIELDS.length + ' fields disagree; run: node scripts/chat-link-rig/stamp-assets.js');
    else console.log('  all ' + FIELDS.length + ' references agree — fixed point reached');
  }
  process.exit(drift.length === 0 ? 0 : 1);
}

// ── W230 (D9b): recovery preflight is a PRECONDITION of writing ──────────────
// Placed AFTER the --check block on purpose: `--check` writes nothing, so it
// must stay runnable on a tree that already drifted (that is when you need it).
// Placed BEFORE every write on purpose: a refusal must not have already
// half-stamped the tree.
const REPO_ARTIFACT = path.resolve(__dirname, '..', '..', 'deploy', 'chat-web');
const isRepoArtifact = WEB === REPO_ARTIFACT;

function runRecoveryGate() {
  const manifestPath = MANIFEST_ARG ? path.resolve(MANIFEST_ARG) : null;
  // A foreign tree is only gated when a baseline is explicitly named. Without
  // one nothing describes it, and silently returning CERTIFIED would be the
  // W184 empty green; so we say SKIPPED out loud, in the payload and on stdout.
  if (!isRepoArtifact && !manifestPath) {
    return {
      active: false,
      verdict: 'SKIPPED',
      buildable: null,
      manifestPath: null,
      reasons: [],
      reason: '--dir points at a foreign tree and no --manifest was given, so no baseline describes it',
    };
  }
  let pre;
  try {
    // Imported, never re-implemented: the upload set and the certification rule
    // have exactly one definition (recovery-pack.js), same as W229.
    const { preflight } = require('./recovery-preflight');
    pre = preflight({ artifactDir: WEB, manifestPath: manifestPath || undefined });
  } catch (err) {
    // Fail closed. A gate that cannot look is not evidence that the tree is fine.
    return {
      active: true,
      verdict: 'UNVERIFIABLE',
      buildable: false,
      manifestPath: manifestPath,
      reasons: [],
      reason: 'preflight could not run: ' + ((err && err.message) || err),
      remedy: 'repair the preflight first: node scripts/chat-link-rig/recovery-preflight.js',
    };
  }
  return {
    active: true,
    verdict: pre.verdict,
    buildable: pre.buildable === true,
    buildId: pre.buildId || null,
    manifestPath: (pre.paths && pre.paths.manifestPath) || manifestPath,
    reasons: pre.reasons || [],
    reason: null,
    remedy: pre.remedy || null,
  };
}

const gate = runRecoveryGate();
const gateView = {
  active: gate.active,
  verdict: gate.verdict,
  buildable: gate.buildable,
  buildId: gate.buildId || null,
  manifest: gate.manifestPath || null,
  reasons: gate.reasons || [],
  reason: gate.reason || null,
};
const gateOk = gate.verdict === 'CERTIFIED' || gate.verdict === 'SKIPPED';
// A flag may only rescue the two verdicts a re-emit can actually repair.
// MISSING (files absent) and UNVERIFIABLE (baseline unreadable) stay hard stops:
// overriding those is exactly the W226 shape — a green log over a broken artifact.
const overridable = gate.verdict === 'DRIFT' || gate.verdict === 'STAMP_MISMATCH';

if (!gateOk && !(overridable && ALLOW_UNCERTIFIED)) {
  const remedy = gate.remedy || (gate.verdict === 'MISSING'
    ? 'restore the named file(s) from the certified commit: git checkout -- deploy/chat-web/<file>'
    : 're-emit the certified baseline: node scripts/chat-link-rig/prod-lineage-guard.js emit');
  const payload = {
    ok: false,
    mode: 'stamp',
    verdict: 'REFUSED',
    buildId: id,
    wouldWrite: writes.map((w) => w.file),
    preflight: gateView,
    remedy: remedy,
    summary: 'refusing to stamp: the 4-file recovery pack could not be built from this tree (preflight ' + gate.verdict + ')',
  };
  if (JSON_OUT) console.log(JSON.stringify(payload, null, 2));
  else {
    console.error('stamp-assets: REFUSED \u2014 nothing was written (this is NOT drift in the stamps)');
    console.error('  preflight   ' + gate.verdict + (gate.buildId ? '  (baseline buildId ' + gate.buildId + ')' : ''));
    for (const r of gateView.reasons) console.error('  \u00b7 ' + r);
    if (gate.reason) console.error('  \u00b7 ' + gate.reason);
    console.error('  why         a stamp here would mint a build id for an artifact the recovery pack cannot package,');
    console.error('              so the pack would refuse to build afterwards and the reason would live in no commit.');
    console.error('  would have written: ' + (payload.wouldWrite.join(', ') || '(nothing \u2014 stamps already current)'));
    console.error('  remedy      ' + remedy);
    if (overridable) {
      console.error('  override    node scripts/chat-link-rig/stamp-assets.js --allow-uncertified');
      console.error('              then commit and re-emit: node scripts/chat-link-rig/prod-lineage-guard.js emit');
    } else {
      console.error('  override    none for ' + gate.verdict + ' \u2014 a flag cannot rescue a tree whose upload');
      console.error('              files are absent or whose baseline is unreadable');
    }
  }
  process.exit(3);
}

if (!gateOk) {
  // Reached only with --allow-uncertified on DRIFT/STAMP_MISMATCH.
  console.error('stamp-assets: PROCEEDING UNCERTIFIED (' + gate.verdict + ') \u2014 the recovery pack will NOT be buildable until you re-emit the baseline');
  if (gate.remedy) console.error('  remedy      ' + gate.remedy);
}
// 0 when the pack is buildable (or the gate was legitimately skipped);
// 4 when the operator overrode an uncertified tree, so success is never silently
// identical to a certified stamp.
const uncertifiedExit = gateOk ? 0 : 4;

// ── stamp mode ───────────────────────────────────────────────────────────────
if (writes.length === 0) {
  if (JSON_OUT) console.log(JSON.stringify({ ok: true, mode: 'stamp', verdict: 'FRESH', buildId: id, stale: false, writes: [], changes: indexChanges, preflight: gateView, packBuildable: gate.buildable }, null, 2));
  else {
    console.log('Chat Link asset stamp — buildId ' + id + '\n  already current — nothing written (idempotent)');
    console.log('  preflight: ' + gateView.verdict + (gateView.active ? '' : ' (' + (gate.reason || 'no baseline for this tree') + ')'));
  }
  process.exit(uncertifiedExit);
}

for (const w of writes) {
  if (w.file === 'index.html') fs.writeFileSync(INDEX, nextIndex);
  else if (w.file === 'sw.js') fs.writeFileSync(SW, nextSw);
  else fs.writeFileSync(BUILDID_FILE, buildidText);
}

// Post-write self-verification: never report success on a drifted tree.
const after = readState();
const bad = FIELDS.map((f) => f[0]).filter((name, i) => {
  const key = ['buildidTxt', 'swMarker', 'chatRef', 'stringsRef', 'swRegisterRef', 'chip'][i];
  return after[key] !== id;
});

const payload = { ok: bad.length === 0, mode: 'stamp', verdict: bad.length === 0 ? 'STAMPED' : 'DRIFT', buildId: id, stale: true, writes: writes, changes: indexChanges, mismatchedAfterWrite: bad, preflight: gateView, packBuildable: gate.buildable };
if (JSON_OUT) console.log(JSON.stringify(payload, null, 2));
else {
  console.log('Chat Link asset stamp — buildId ' + id);
  for (const c of indexChanges) console.log('  index.html ' + c.field + ': ' + c.hits + ' ref(s) stamped');
  for (const w of writes) console.log('  wrote ' + w.file + ' (' + w.bytes + ' bytes)');
  if (bad.length) console.log('  ✗ post-write verification FAILED: ' + bad.join(', '));
  else console.log('  ✓ post-write verification: all 6 references agree on ' + id);
  console.log('  preflight: ' + gateView.verdict + (gate.buildable ? ' — recovery pack still buildable' : ' — recovery pack NOT buildable until the baseline is re-emitted'));
}
process.exit(bad.length === 0 ? uncertifiedExit : 1);
