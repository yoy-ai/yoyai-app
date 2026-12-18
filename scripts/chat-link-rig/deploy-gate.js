#!/usr/bin/env node
/**
 * Chat Link — Deploy Gate (W5)
 * ---------------------------------------------------------------
 * Single command that answers: "is the phone PWA that users actually
 * load the SAME code that is in this repo?"
 *
 * Why this exists
 *   The 2026-10-24 audit found the live site frozen at the Sept 21 build
 *   while `deploy/chat-web/` had moved on, plus `_headers` fixes that were
 *   committed but never deployed. Every "looks fixed" report was therefore
 *   untrustworthy. This gate makes the drift a hard, repeatable FAIL instead
 *   of a thing a human has to remember to eyeball.
 *
 * Checks
 *   C1  local `_headers` declares no-cache for sw.js / chat.js / index.html
 *   C2  EDGE Cache-Control on the custom domain (INFO when ?v= stamp neutralises it)
 *   C2o ORIGIN (pages.dev) Cache-Control — must be no-cache, this is a deployable fault
 *   C6  index.html ?v= stamp matches the current asset content (sw.js marker
 *       normalised — change 0006, so C6 agrees with stamp-assets.js 0005)
 *   C7  LOCAL build id agrees across all SIX stamp sites (buildid.txt, sw.js
 *       _BUILD_ID, chat.js?v=, strings.js?v=, /sw.js?v=, hdr-build chip)
 *   C7L LIVE build id agrees across the same six sites — this is the check
 *       C6 structurally could not do: C6 hashes sw.js into the expected id
 *       but never compares that id with the marker sw.js actually ships.
 *   C3  live chat.js body hash == local deploy/chat-web/chat.js hash
 *   C0  every required marker exists in the LOCAL artifact (gate-config sanity)
 *   C4  live chat.js contains the phone-side fix markers that must be deployed
 *   C5  live sw.js build marker == local sw.js build marker
 *   C11 PACKAGING PRECONDITION (W229/D9): the 4-file recovery pack must be
 *       BUILDABLE from this tree. W226 proved production can regress to a
 *       lineage that exists in no commit; the only way back is that pack. A
 *       green gate that cannot build the pack lies exactly when it is needed,
 *       so a not-certified tree is reported as ERROR (this repo's packaging
 *       state), never as FAIL (a claim about production).
 *
 * Usage
 *   node scripts/chat-link-rig/deploy-gate.js              # human summary
 *   node scripts/chat-link-rig/deploy-gate.js --json       # machine output
 *   node scripts/chat-link-rig/deploy-gate.js --offline    # local checks only
 *   node scripts/chat-link-rig/deploy-gate.js --base=https://staging.example
 *
 * Exit code 0 = in sync (safe to call a fix "live"), 1 = drift (nobody may
 * claim the fix is live), 2 = gate could not run (network/config error).
 */

'use strict';

const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

// W229/D9 — the packaging precondition. See C11 below. Imported (not restated):
// the upload set and the certification rule live in recovery-pack.js only.
const { preflight: recoveryPreflight } = require('./recovery-preflight');
// W234/P9-3 D9c — C12. The classifier is a separate pure module because the one
// thing that matters here is testable without a filesystem: WHICH KIND of drift.
const baselineFreshness = require('./baseline-freshness');
const { stripStamps } = require('./prod-lineage-guard');
const { RECOVERY_SET } = require('./recovery-pack');
// W245/D17 — C13. The only check in this gate that reads MEANING rather than
// bytes: a hash comparison can never catch a symbol that is undefined in both
// the repo and production (W244/D16b shipped `_scrollBottom()` exactly so).
const { analyzeOne } = require('./undefined-symbols');
const BASELINE_MANIFEST = path.join(__dirname, 'manifests', 'prod-lineage.head.json');

const ARGS = process.argv.slice(2);
const JSON_OUT = ARGS.includes('--json');
const OFFLINE = ARGS.includes('--offline');
const BASE = (ARGS.find((a) => a.startsWith('--base=')) || '').split('=')[1] || 'https://chat.yoyai.io';

const ROOT = path.resolve(__dirname, '..', '..');
const WEB = path.join(ROOT, 'deploy', 'chat-web');

// Files whose cache policy must never regress to a long TTL.
const CACHE_POLICY = [
  { file: '/sw.js', forbid: [/max-age=(?!0)\d{3,}/i, /immutable/i] },
  { file: '/chat.js', forbid: [/max-age=(?!0)\d{3,}/i, /immutable/i] },
  { file: '/index.html', forbid: [/max-age=(?!0)\d{3,}/i, /immutable/i] },
];

// Markers that MUST be present in the *live* chat.js once the phone-side
// fixes are really deployed. Adding here is how a fix becomes verifiable.
const REQUIRED_LIVE_MARKERS = [
  { needle: '[FIX R5-E2E', why: 'W2b/R5 — token_rotated only after successful registration' },
  // NOTE (2026-10-24 W6): 'controlEnvelope' is a DESKTOP-side symbol
  // (src/chatroom/yoy-link-delivery.js). The phone bundle encodes/decodes
  // 'yoyControl'. The old marker demanded a symbol the phone bundle can
  // never contain, so C4 was permanently red — a gate that can never pass
  // is worse than no gate. C0 below keeps this honest: every marker must
  // exist in the LOCAL artifact first, else the gate reports CONFIG ERROR.
  { needle: 'yoyControl', why: 'R5 — yoyControl envelope decode on the phone side' },
];

const results = [];
function record(id, name, status, detail, extra) {
  results.push({ id, name, status, detail, ...(extra || {}) });
}
const pass = (id, name, detail, extra) => record(id, name, 'PASS', detail, extra);
const fail = (id, name, detail, extra) => record(id, name, 'FAIL', detail, extra);
const info = (id, name, detail, extra) => record(id, name, 'INFO', detail, extra);

function sha256(buf) {
  return crypto.createHash('sha256').update(buf).digest('hex');
}

// ── change 0006: build-id helpers ──────────────────────────────────────────
// stamp-assets.js (old) hashed RAW sw.js, but sw.js EMBEDS the id ⇒ the id was
// a function of itself ⇒ no fixed point ⇒ no script could legally stamp sw.js
// and buildid.txt vs the sw.js marker drifted in production. change 0005
// normalises the marker before hashing. C6 must use the SAME algorithm or it
// recomputes the old impossible id and goes permanently red the moment 0005
// lands, so both live here, once.
const HEX_ID = '[0-9a-f]{6,40}';
const SW_MARK_RE = /const _BUILD_ID = '[0-9a-f]{6,40}';/;
const SW_MARK_PLACEHOLDER = "const _BUILD_ID = '__BUILD_ID__';";

// [W342 2026-11-07] MUST mirror stamp-assets.buildId(): the shell assets that
// ride on `?v=<buildId>` contribute their bytes too. Keeping two copies of this
// algorithm is a known hazard — if they disagree, C6 goes red on a correct tree
// (observed: gate expected 83af213956 while stamp produced f019d80b3a).
const ID_SHELL_ASSETS = ['settings-hub.js', 'conversations-sheet.js', 'offline-queue.js'];

function contentBuildId(dir) {
  for (const f of ['chat.js', 'strings.js', ...ID_SHELL_ASSETS]) {
    const p = path.join(dir, f);
    if (!fs.existsSync(p)) throw new Error('missing ' + p);
  }
  const swPath = path.join(dir, 'sw.js');
  const h = crypto.createHash('sha256');
  for (const f of ['chat.js', 'strings.js', ...ID_SHELL_ASSETS]) h.update(fs.readFileSync(path.join(dir, f)));
  if (fs.existsSync(swPath)) {
    const swText = fs.readFileSync(swPath, 'utf8');
    if (!SW_MARK_RE.test(swText)) {
      throw new Error('sw.js has no `const _BUILD_ID = \'<hex>\';` marker — cannot compute a self-independent id (apply stamp-assets change 0005)');
    }
    h.update(Buffer.from(swText.replace(SW_MARK_RE, SW_MARK_PLACEHOLDER), 'utf8'));
  }
  return h.digest('hex').slice(0, 10);
}

/** The six places a single build id must be written, read back from text. */
function stampFields(idxText, swText, buildidTxt) {
  const one = (t, re) => {
    const m = (t || '').match(re);
    return m ? m[1] : null;
  };
  return [
    ['buildid.txt', (buildidTxt || '').trim() || null],
    ['sw.js _BUILD_ID', one(swText, new RegExp("const _BUILD_ID = '(" + HEX_ID + ")'"))],
    ['index chat.js?v', one(idxText, new RegExp('src\\s*=\\s*["\']chat\\.js\\?v=(' + HEX_ID + ')'))],
    ['index strings.js?v', one(idxText, new RegExp('src\\s*=\\s*["\']strings\\.js\\?v=(' + HEX_ID + ')'))],
    ['index /sw.js?v', one(idxText, new RegExp('/sw\\.js\\?v=(' + HEX_ID + ')'))],
    ['index hdr-build chip', one(idxText, new RegExp('id="hdr-build"[^>]*>(' + HEX_ID + ')'))],
  ];
}

/** Reference id = most common non-null value; every site must equal it. */
function agreement(fields) {
  const counts = new Map();
  for (const [, v] of fields) if (v) counts.set(v, (counts.get(v) || 0) + 1);
  let id = null;
  let best = -1;
  for (const [v, c] of counts) if (c > best) { best = c; id = v; }
  const drift = fields.filter(([, v]) => v !== id).map(([n, v]) => n + '=' + (v || '(missing)'));
  return { id, drift, present: fields.filter(([, v]) => v).length, distinct: [...counts.keys()] };
}

function explainDrift(fields, ag) {
  return fields.map(([n, v]) => n + '=' + (v || '(missing)')).join(' | ') +
    ' → ' + ag.drift.length + '/' + fields.length + ' of 6 site(s) disagree with reference ' + (ag.id || 'none');
}

/**
 * Does the repo's stamp-assets.js still hash RAW sw.js (the F15 self-reference)?
 * Purely diagnostic: it explains WHY C7 is red and what to apply.
 */
function stamperSelfReferential() {
  const p = path.join(ROOT, 'scripts', 'chat-link-rig', 'stamp-assets.js');
  if (!fs.existsSync(p)) return null;
  const t = fs.readFileSync(p, 'utf8');
  const hashesRawSw = /h\.update\(\s*fs\.readFileSync\(\s*sw(Path)?\s*\)\s*\)/.test(t);
  const normalises = /SW_MARK_PLACEHOLDER|__BUILD_ID__|normalis/i.test(t) && /\.replace\(\s*(SW_)?MARK/i.test(t);
  if (normalises) return false;
  if (hashesRawSw) return true;
  return null;
}

function readLocal(rel) {
  const p = path.join(WEB, rel.replace(/^\//, ''));
  return fs.existsSync(p) ? fs.readFileSync(p) : null;
}

function parseHeaderBlocks(text) {
  // Cloudflare _headers format: "/path" line followed by indented "Key: value".
  const blocks = {};
  let current = null;
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.replace(/\s+$/, '');
    if (!line.trim() || line.trim().startsWith('#')) continue;
    if (!/^\s/.test(line) && line.startsWith('/')) {
      current = line.trim();
      blocks[current] = blocks[current] || {};
      continue;
    }
    const m = line.match(/^\s+([A-Za-z-]+):\s*(.*)$/);
    if (m && current) blocks[current][m[1].toLowerCase()] = m[2];
  }
  return blocks;
}

async function fetchText(url) {
  const res = await fetch(url, { redirect: 'follow', headers: { 'cache-control': 'no-cache' } });
  const body = Buffer.from(await res.arrayBuffer());
  return { status: res.status, headers: res.headers, body };
}

async function main() {
  // ── C1: local _headers ────────────────────────────────────────
  const headersPath = path.join(WEB, '_headers');
  if (!fs.existsSync(headersPath)) {
    fail('C1', 'local _headers present', `missing ${headersPath}`);
  } else {
    const blocks = parseHeaderBlocks(fs.readFileSync(headersPath, 'utf8'));
    const missing = [];
    for (const { file } of CACHE_POLICY) {
      const cc = (blocks[file] && blocks[file]['cache-control']) || '';
      if (!/no-cache/i.test(cc)) missing.push(`${file} => ${cc || '(none)'}`);
    }
    if (missing.length) fail('C1', 'local _headers declares no-cache', missing.join(' | '));
    else pass('C1', 'local _headers declares no-cache', CACHE_POLICY.map((c) => c.file).join(', '));
  }

  // ── C13: no call to a symbol defined nowhere (W245/D17) ────────────────
  // WHY THIS EARNS ITS PLACE:
  //   On 2026-10-27 `_streamAppend()` in the phone bundle called
  //   `_scrollBottom()` — a function that existed in no file, no commit, no
  //   era of deploy/chat-web/. The real helper is `scrollBottom()`.
  //   A classic (non-module) script makes that a RUNTIME ReferenceError, not a
  //   parse error: thrown once per streaming frame — i.e. precisely while the
  //   user waits for an AI reply. Observed symptoms: blank assistant bubble, no
  //   auto-scroll, and the "done" settle never arming.
  //   Every other check in this gate stayed GREEN through all of it, and was
  //   right to: C3/C5/C7L compare bytes, and repo bytes equalled prod bytes.
  //   Both were broken the same way. Drift detection structurally cannot see a
  //   defect that was uploaded faithfully. This check reads meaning instead.
  //
  // Status is FAIL (like C1) because the finding is certain and blocking: an
  // undefined call target is a guaranteed ReferenceError on the phone. It is
  // NOT a claim about live drift, so the detail says so explicitly.
  {
    const id = 'C13';
    const name = 'no call to an undefined symbol (local artifacts)';
    const targets = ['chat.js', 'sw.js', 'strings.js']
      .map((f) => path.join(WEB, f))
      .filter((p) => fs.existsSync(p));
    const findings = [];
    const parseErrors = [];
    const scanned = [];
    const valueNotes = [];
    for (const p of targets) {
      const file = path.basename(p);
      let report;
      try {
        report = analyzeOne(fs.readFileSync(p, 'utf8'), { filename: file });
      } catch (err) {
        parseErrors.push(`${file}: analyzer threw ${String((err && err.message) || err)}`);
        continue;
      }
      if (report.verdict === 'PARSE_ERROR') {
        // Unparsable is not clean. Say so rather than reporting a pass.
        parseErrors.push(`${file}: ${String(report.error).slice(0, 90)}`);
        continue;
      }
      scanned.push(`${file} (${report.counts.declared} decl / ${report.counts.refs} refs)`);
      for (const c of report.undefinedCalls) findings.push(`${file}:${c.line} ${c.name}${c.kind === 'new' ? ' (new)' : '()'}`);
      if (report.counts.undefinedValues) {
        // Tier B: reported, never failing. Classic scripts legitimately touch
        // globals no static list knows (e.g. MAX_MB, a top-level const in
        // strings.js, shared across classic scripts at runtime).
        valueNotes.push(`${file}: ` +
          report.undefinedValues.slice(0, 6).map((v) => `${v.name}@${v.line}`).join(', ') +
          (report.undefinedValues.length > 6 ? ` (+${report.undefinedValues.length - 6} more)` : ''));
      }
    }
    if (parseErrors.length) {
      record(id, name, 'ERROR', `could not analyse: ${parseErrors.join(' | ')}`);
    } else if (findings.length) {
      fail(id, name,
        `${findings.length} undefined call target(s) in LOCAL code: ${findings.join(', ')} — ` +
        'a classic script throws ReferenceError at runtime (W244/D16b was exactly this: ' +
        '_scrollBottom() shipped and phones threw once per stream frame). ' +
        'This is a LOCAL code fault, not a live-drift claim: hash checks cannot see it because ' +
        'repo and prod match byte-for-byte.');
    } else {
      pass(id, name,
        `${scanned.join(', ')} — 0 undefined call targets ` +
        '(window/self/globalThis.X = fn counts as a definition; bare assignments included)');
    }
  }

  // ── C11: packaging precondition (W229/D9) ──────────────────────────────
  // Invariant: "recovery-pack build succeeds" <=> "all four upload files are
  // certified". Before W229 a human had to remember to run the builder, and
  // W226 showed what that is worth: an upload "succeeded", production regressed
  // to a lineage in no commit, and nothing said so. Now a green gate means the
  // 4-file pack CAN be built from this exact tree.
  //
  // Status is ERROR, not FAIL, on purpose: this is a statement about THIS repo's
  // packaging state, not about production. Reporting it as FAIL would produce the
  // W184 disease — sending someone to hunt a live-site bug that does not exist.
  // Exit code is still non-zero, so the invariant is not softened: a gate that
  // cannot build the pack can never say IN SYNC.
  {
    const id = 'C11';
    const name = 'recovery pack buildable from this tree (4-file upload set certified)';
    try {
      const pre = recoveryPreflight({ artifactDir: WEB });
      const cert = pre.files.filter((f) => f.state === 'CERTIFIED').length;
      if (pre.verdict === 'CERTIFIED') {
        pass(id, name, `${cert}/${pre.files.length} files byte-identical to baseline ${pre.buildId}` +
          ` (buildid.txt/sw.js/manifest all ${pre.stamps.manifestBuildId})`);
      } else {
        record(id, name, 'ERROR',
          `preflight verdict ${pre.verdict} — recovery-pack build would REFUSE, so this repo cannot` +
          ` produce the pack that fixes production. ` + (pre.reasons.join('; ') || '(no reason given)') +
          (pre.remedy ? ` — remedy: ${pre.remedy}` : ''),
          { verdict: pre.verdict, drifted: pre.drifted, missing: pre.missing, stamps: pre.stamps });
      }
    } catch (err) {
      record(id, name, 'ERROR', 'preflight crashed: ' + String((err && err.message) || err));
    }
  }

  // ── C12: the certified baseline describes the WHOLE tree, not just the pack ──
  // W234/P9-3 D9c. Two facts measured 2026-10-27, neither a guess:
  //   1. recovery-preflight (behind C11) compares exactly FOUR files —
  //      chat.js, index.html, sw.js, buildid.txt. The baseline describes TEN.
  //      So strings.js / manifest.json / the icons can silently fall behind the
  //      baseline while C11 stays green.
  //   2. A re-stamp after an emit makes the baseline older than the tree. Until
  //      now the only thing that noticed was the w227 #30 unit test — i.e. a
  //      red test, not a blocked deploy.
  //
  // C12 does NOT re-report C11's red: drift inside the pack set arrives as INFO
  // with its CAUSE NAMED (STALE_MANIFEST vs MATERIAL_DRIFT), because the two
  // have opposite remedies and telling someone to revert a re-stamp deletes
  // work. Drift OUTSIDE the pack set is this check's FAIL, because nothing else
  // in the gate can see it.
  {
    const id = 'C12';
    const name = 'certified baseline describes every asset (stamp vs code drift named)';
    try {
      if (!fs.existsSync(BASELINE_MANIFEST)) {
        record(id, name, 'INFO',
          'no baseline yet at ' + path.relative(ROOT, BASELINE_MANIFEST) +
          ' — nothing to be stale against; C11 already decides whether a pack is buildable');
      } else {
        const manifest = JSON.parse(fs.readFileSync(BASELINE_MANIFEST, 'utf8'));
        const disk = {};
        for (const a of manifest.assets || []) {
          const p = path.join(WEB, a.file);
          if (fs.existsSync(p)) disk[a.file] = fs.readFileSync(p);
        }
        const bf = baselineFreshness.classify(manifest, disk, {
          inPack: RECOVERY_SET.map((s) => s.file),
          stripStamps,
        });
        const outsideRows = bf.outside.map((r) => `${r.file} [${r.kind}] — ${r.why}`);
        const inPackRows = bf.inPack.map((r) => `${r.file} [${r.kind}]`);
        if (bf.verdict === 'BASELINE_DRIFTED') {
          fail(id, name,
            `${bf.outside.length} asset(s) outside the 4-file pack set no longer match baseline ` +
            `${manifest.buildId} (${baselineFreshness.summarize(bf)}): ` + outsideRows.join(' | ') +
            ' — remedy: node scripts/chat-link-rig/prod-lineage-guard.js emit' +
            (bf.inPack.length ? ' | pack-set drift is C11\'s to report: ' + inPackRows.join(', ') : ''),
            { verdict: bf.verdict, counts: bf.counts, outside: bf.outside, inPack: bf.inPack });
        } else if (bf.verdict === 'PACK_SET_ONLY') {
          info(id, name,
            'only pack-set files drifted from baseline ' + manifest.buildId + ' (' +
            baselineFreshness.summarize(bf) + '): ' + inPackRows.join(', ') +
            ' — C11 owns this red; listed here only so the CAUSE is not guessed at');
        } else {
          pass(id, name,
            `${bf.certifiedCount}/${bf.compared} comparable asset(s) byte-identical to baseline ${manifest.buildId}` +
            ' — no stamp-after-emit gap');
        }
      }
    } catch (err) {
      record(id, name, 'ERROR', 'baseline freshness could not be classified: ' + String((err && err.message) || err));
    }
  }

  // ── local build fingerprints (always computed; used by C3/C4/C5) ──
  const localChat = readLocal('/chat.js');
  const localSw = readLocal('/sw.js');
  const localIndex = readLocal('/index.html');
  info('L0', 'local build fingerprint', [
    localChat ? `chat.js sha256=${sha256(localChat).slice(0, 12)} bytes=${localChat.length}` : 'chat.js MISSING',
    localSw ? `sw.js sha256=${sha256(localSw).slice(0, 12)} bytes=${localSw.length}` : 'sw.js MISSING',
    localIndex ? `index.html sha256=${sha256(localIndex).slice(0, 12)} bytes=${localIndex.length}` : 'index.html MISSING',
  ].join(' | '));

  // ── C0: gate config sanity — every required marker must exist in the LOCAL
  // artifact. If it does not, the gate is misconfigured (someone asked for a
  // symbol the phone bundle can never hold) and the correct answer is ERROR,
  // not a fake 'production is broken' FAIL. Added 2026-10-24 (W6).
  if (localChat) {
    const localTextC0 = localChat.toString('utf8');
    const unverifiable = REQUIRED_LIVE_MARKERS.filter((m) => !localTextC0.includes(m.needle));
    if (unverifiable.length) {
      record('C0', 'gate config verifiable', 'ERROR',
        'marker(s) absent from local chat.js — gate is misconfigured, this is NOT a production fault: ' +
        unverifiable.map((m) => `${m.needle} (${m.why})`).join(' | '));
    } else {
      record('C0', 'gate config verifiable', 'PASS',
        'all ' + REQUIRED_LIVE_MARKERS.length + ' required marker(s) exist in the local artifact');
    }
  } else {
    record('C0', 'gate config verifiable', 'ERROR', 'local chat.js missing — cannot validate gate markers');
  }

  // ── C6: cache-busting stamp freshness (LOCAL) ─────────────
  // The custom domain rewrites static-asset Cache-Control to max-age=14400,
  // so the ONLY thing that guarantees phones get the new build is a changed
  // ?v= URL in index.html. If the stamp is stale, a fresh deploy is invisible
  // to users for up to 4h — that is a real production fault, so it FAILs.
  let stampOk = false;
  let localBuildId = null;
  try {
    const stampDeps = ['chat.js', 'strings.js'].map((f) => path.join(WEB, f));
    if (stampDeps.every((f) => fs.existsSync(f))) {
      // change 0006: hash the sw.js marker NORMALISED, exactly like
      // stamp-assets.js change 0005. The old raw hash made C6 unable to ever
      // agree with a stamped tree — it recomputed the impossible id.
      localBuildId = contentBuildId(WEB);
      const idxText = localIndex ? localIndex.toString('utf8') : '';
      const need = ['chat.js?v=' + localBuildId, 'strings.js?v=' + localBuildId];
      const absent = need.filter((n) => !idxText.includes(n));
      stampOk = absent.length === 0;
      if (stampOk) pass('C6', 'index.html asset stamp current', 'chat.js/strings.js pinned to ?v=' + localBuildId);
      else fail('C6', 'index.html asset stamp current', 'local index.html does not reference ?v=' + localBuildId + ' — run: node scripts/chat-link-rig/stamp-assets.js');
    } else {
      record('C6', 'index.html asset stamp current', 'ERROR', 'chat.js/strings.js missing from local artifact');
    }
  } catch (err) {
    record('C6', 'index.html asset stamp current', 'ERROR', String((err && err.message) || err));
  }

  // ── C7: build-id agreement across all six stamp sites (LOCAL) ──────────
  // C6 only asked "does index.html reference the hash of the files?", i.e. it
  // compared the tree against itself. It never asked "do the SIX places that
  // carry the id agree with each other?": buildid.txt and sw.js's _BUILD_ID are
  // written by nobody's script, so a hand-edit drifts them silently and the SW
  // then reports the wrong build to every phone (the /build-id marker and the
  // SW_UPDATED broadcast are both fed by it).
  const localFields = stampFields(
    localIndex ? localIndex.toString('utf8') : '',
    localSw ? localSw.toString('utf8') : '',
    readLocal('/buildid.txt') ? readLocal('/buildid.txt').toString('utf8') : ''
  );
  {
    const ag = agreement(localFields);
    if (!localIndex || !localSw) {
      record('C7', 'build id agrees across all 6 stamp sites (local)', 'ERROR',
        'local index.html/sw.js missing — cannot read the stamp sites');
    } else if (ag.drift.length === 0 && ag.present === localFields.length) {
      pass('C7', 'build id agrees across all 6 stamp sites (local)', 'all six sites say ' + ag.id);
    } else {
      fail('C7', 'build id agrees across all 6 stamp sites (local)',
        explainDrift(localFields, ag) + ' — run: node scripts/chat-link-rig/stamp-assets.js');
    }
  }

  // ── C7s: why C7 is red (diagnostic, never blocks) ──────────────────────
  {
    const selfRef = stamperSelfReferential();
    if (selfRef === true) {
      info('C7s', 'stamper can reach a fixed point',
        'NO — scripts/chat-link-rig/stamp-assets.js hashes RAW sw.js, but sw.js embeds the id it is given, so the id is a function of itself and no script may legally stamp sw.js. This is the root cause of the production drift; fix = apply change 0005 (normalise the marker before hashing) then re-stamp.');
    } else if (selfRef === false) {
      pass('C7s', 'stamper can reach a fixed point',
        'yes — stamp-assets.js normalises the sw.js marker before hashing (change 0005 present), so one run can satisfy all six sites');
    } else {
      info('C7s', 'stamper can reach a fixed point', 'undetermined — could not classify scripts/chat-link-rig/stamp-assets.js');
    }
  }

  if (OFFLINE) {
    info('NET', 'offline mode', 'live checks C2–C5 skipped (--offline)');
    return finish();
  }

  // ── C2: cache policy — ORIGIN (pages.dev) vs EDGE (custom domain) ───
  // Proven 2026-10-24: the Pages origin honours the Worker's no-cache, but the
  // chat.yoyai.io zone rewrites it to max-age=14400 (cf-cache-status REVALIDATED).
  // A zone rule cannot be fixed from this repo, so the gate separates the two
  // layers instead of crying DRIFT about something no commit can change:
  //   origin wrong            -> FAIL (deployable bug)
  //   edge wrong + stamp OK   -> INFO (neutralised by ?v= cache-busting)
  //   edge wrong + stamp BAD  -> FAIL (users really do get stale code)
  let liveChat, liveSw, liveIndex;
  const ORIGIN = (ARGS.find((a) => a.startsWith('--origin=')) || '').split('=')[1] || 'https://yoy-chat.pages.dev';

  async function headPolicy(host) {
    const heads = {};
    for (const { file } of CACHE_POLICY) {
      const res = await fetch(host + file, { method: 'HEAD', redirect: 'follow' });
      heads[file] = { cc: res.headers.get('cache-control') || '', cf: res.headers.get('cf-cache-status') || '', status: res.status };
    }
    return heads;
  }

  function staleOnes(heads) {
    const bad = [];
    for (const { file, forbid } of CACHE_POLICY) {
      const cc = heads[file].cc;
      const hit = forbid.filter((re) => re.test(cc));
      if (!cc) bad.push(`${file} => (no cache-control)`);
      else if (hit.length) bad.push(`${file} => ${cc}`);
    }
    return bad;
  }

  try {
    const originHeads = await headPolicy(ORIGIN);
    const badOrigin = staleOnes(originHeads);
    if (badOrigin.length) fail('C2o', `origin Cache-Control @ ${ORIGIN}`, badOrigin.join(' | '), { heads: originHeads });
    else pass('C2o', `origin Cache-Control @ ${ORIGIN}`, 'all three assets no-cache (Worker header honoured)', { heads: originHeads });

    const edgeHeads = await headPolicy(BASE);
    const badEdge = staleOnes(edgeHeads);
    if (!badEdge.length) {
      pass('C2', `edge Cache-Control @ ${BASE}`, 'all three assets no-cache', { heads: edgeHeads });
    } else if (ORIGIN !== BASE && stampOk) {
      info('C2', `edge Cache-Control @ ${BASE}`, `zone overrides origin for ${badEdge.length} asset(s) (${badEdge.join(' | ')}) but ?v=${localBuildId} cache-busting neutralises it — dashboards-only fix: Cache Rules/Page Rules on the chat.yoyai.io zone`);
    } else {
      fail('C2', `edge Cache-Control @ ${BASE}`, badEdge.join(' | ') + (stampOk ? '' : ' AND the asset stamp is stale (see C6) — users WILL get stale JS'));
    }
  } catch (err) {
    record('C2', `live Cache-Control policy @ ${BASE}`, 'ERROR', String((err && err.message) || err));
    return finish(2);
  }

  // ── C3: live body hash vs local ───────────────────────────────
  try {
    liveIndex = await fetchText(BASE + '/index.html');
    // Phones load the STAMPED url from index.html, not the bare asset path.
    // Comparing the stamped url is the only honest "what users get" check.
    const idxText = liveIndex.body.toString('utf8');
    const m = idxText.match(/src=["']chat\.js\?(v=[^"'&]+)["']/);
    const versioned = m ? '/chat.js?' + m[1] : null;
    liveChat = await fetchText(BASE + (versioned || '/chat.js'));
    liveChat.url = BASE + (versioned || '/chat.js');
    liveSw = await fetchText(BASE + '/sw.js');
  } catch (err) {
    record('C3', 'live bodies fetchable', 'ERROR', String(err && err.message || err));
    return finish(2);
  }

  const liveChatHash = sha256(liveChat.body);
  const localChatHash = localChat ? sha256(localChat) : null;
  const chatBytes = { live: liveChat.body.length, local: localChat ? localChat.length : null };
  if (!localChatHash) fail('C3', 'live chat.js matches repo', 'local chat.js missing');
  else if (liveChatHash === localChatHash) pass('C3', 'live chat.js matches repo', `sha256 ${liveChatHash.slice(0, 12)} (${chatBytes.live} bytes) via ${liveChat.url || BASE + '/chat.js'}`);
  else fail('C3', 'live chat.js matches repo', `live sha256 ${liveChatHash.slice(0, 12)} (${chatBytes.live}B) via ${liveChat.url || BASE + '/chat.js'} != local ${localChatHash.slice(0, 12)} (${chatBytes.local}B)`);

  // ── C4: required fix markers present in LIVE chat.js ──────────
  const liveText = liveChat.body.toString('utf8');
  const missingMarkers = REQUIRED_LIVE_MARKERS.filter((m) => !liveText.includes(m.needle));
  if (missingMarkers.length) {
    fail('C4', 'phone-side fix markers are LIVE', missingMarkers.map((m) => `${m.needle} (${m.why})`).join(' | '));
  } else {
    pass('C4', 'phone-side fix markers are LIVE', REQUIRED_LIVE_MARKERS.map((m) => m.needle).join(', '));
  }

  // ── C5: sw.js build marker parity ─────────────────────────────
  // change 0006: the old regex matched `postMessage({ type: 'SW_UPDATED', build:
  // _BUILD_ID })` and reported the literal string "_BUILD_ID", so C5's marker
  // diagnostic was meaningless. Prefer the real marker declaration.
  const markerOf = (buf) => {
    const t = buf ? buf.toString('utf8') : '';
    const m =
      t.match(/const\s+_BUILD_ID\s*=\s*['"]([0-9a-f]{6,40})['"]/) ||
      t.match(/BUILD_ID\s*[:=]\s*['"]?([0-9a-f]{6,40})/) ||
      t.match(/v(\d+\.\d+\.\d+)/);
    return m ? m[1] : null;
  };
  const liveSwMarker = markerOf(liveSw.body);
  const localSwMarker = markerOf(localSw);
  if (localSw && sha256(liveSw.body) === sha256(localSw)) {
    pass('C5', 'live sw.js matches repo', `sha256 ${sha256(localSw).slice(0, 12)}`);
  } else {
    fail('C5', 'live sw.js matches repo', `live sha256 ${sha256(liveSw.body).slice(0, 12)} vs local ${localSw ? sha256(localSw).slice(0, 12) : 'missing'} (marker live=${liveSwMarker || 'n/a'} local=${localSwMarker || 'n/a'})`);
  }

  // ── C7L: build-id agreement across the same six sites, LIVE ────────────
  // This is what C6 structurally could not see: on 2026-10-27 production served
  // buildid.txt/index/chip = 326590cb41 while sw.js shipped _BUILD_ID =
  // 960f8c63ae, and C6 still said PASS because it only compared index's ?v=
  // against a hash that already contained sw.js.
  try {
    const liveBid = await fetchText(BASE + '/buildid.txt');
    const liveFields = stampFields(
      liveIndex.body.toString('utf8'),
      liveSw.body.toString('utf8'),
      liveBid.body.toString('utf8')
    );
    const ag = agreement(liveFields);
    const localBidTxt = readLocal('/buildid.txt') ? readLocal('/buildid.txt').toString('utf8').trim() : null;
    const localSwMarker = localSw ? markerOf(localSw) : null;
    const vsRepo = [];
    if (localBidTxt && ag.id && ag.id !== localBidTxt) vsRepo.push('live id ' + ag.id + ' != repo buildid.txt ' + localBidTxt);
    if (localSwMarker && localSwMarker !== (ag.drift.length === 0 ? ag.id : (liveFields[1][1]))) vsRepo.push('live sw.js marker ' + liveFields[1][1] + ' != repo sw.js marker ' + localSwMarker);
    if (ag.drift.length === 0 && ag.present === liveFields.length) {
      pass('C7L', 'build id agrees across all 6 stamp sites (live)', 'all six live sites say ' + ag.id + (vsRepo.length ? ' (NOTE: ' + vsRepo.join('; ') + ')' : ''));
    } else {
      fail('C7L', 'build id agrees across all 6 stamp sites (live)',
        explainDrift(liveFields, ag) + (vsRepo.length ? ' — also ' + vsRepo.join('; ') : '') +
        ' — phones read this id back from the SW, so the stale-version detector itself is wrong until the site is re-stamped and re-deployed');
    }
  } catch (err) {
    record('C7L', 'build id agrees across all 6 stamp sites (live)', 'ERROR', String((err && err.message) || err));
  }

  return finish();
}

function finish(forced) {
  const failed = results.filter((r) => r.status === 'FAIL');
  const errored = results.filter((r) => r.status === 'ERROR');
  const code = typeof forced === 'number' ? forced : failed.length ? 1 : errored.length ? 2 : 0;
  const payload = {
    gate: 'chat-link-deploy',
    base: BASE,
    offline: OFFLINE,
    verdict: code === 0 ? (OFFLINE ? 'LOCAL_ONLY' : 'IN_SYNC') : code === 1 ? 'DRIFT' : 'ERROR',
    exitCode: code,
    checkedAt: new Date().toISOString(),
    localRoot: WEB,
    checks: results,
  };

  if (JSON_OUT) {
    process.stdout.write(JSON.stringify(payload, null, 2) + '\n');
  } else {
    const icon = { PASS: '✅', FAIL: '❌', INFO: '·', ERROR: '⚠️' };
    console.log(`\nChat Link Deploy Gate — ${payload.verdict}  (${BASE}${OFFLINE ? ', offline' : ''})`);
    console.log('─'.repeat(78));
    for (const r of results) console.log(`${icon[r.status] || ' '} ${r.id}  ${r.name}\n      ${r.detail}`);
    console.log('─'.repeat(78));
    if (code === 1) {
      console.log('VERDICT: DRIFT — the live phone PWA is NOT the code in this repo.');
      console.log('         No fix may be reported as "live" until this gate is green.');
    } else if (code === 0 && OFFLINE) {
      console.log('VERDICT: LOCAL_ONLY — local checks passed; live checks were skipped (--offline).');
      console.log('         This does NOT prove the live site is in sync.');
    } else if (code === 0) {
      console.log('VERDICT: IN SYNC — live assets match the repo.');
    } else {
      console.log('VERDICT: ERROR — gate could not complete (network/config).');
    }
    console.log(`exit=${code}\n`);
  }
  process.exitCode = code;
}

main().catch((err) => {
  console.error('deploy-gate crashed:', err && err.stack || err);
  process.exitCode = 2;
});
