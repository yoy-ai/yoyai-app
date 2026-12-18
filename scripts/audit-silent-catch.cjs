#!/usr/bin/env node
/**
 * audit-silent-catch.cjs — AST audit for swallowed errors (W50)
 *
 * Failure class: a `catch` block that neither logs, nor rethrows, nor returns a
 * signal — the error is destroyed. The caller then proceeds with an undefined /
 * stale value and the failure surfaces FAR from the cause (or never).
 * This is the same "silent death" family as ghost-tools / unbound-callee /
 * unbounded-fetch, but on the *error path* instead of the happy path.
 *
 * Deliberately NOT regex: brace counting and `} catch` inside template strings
 * produce exactly the false-positive storm we hit in audit-fetch-timeout.cjs.
 *
 * Classification per catch clause:
 *   - EMPTY          : body has zero statements                -> always reported
 *   - SILENT         : statements exist but none of the handler forms
 *                      (console, logger, log, warn, error, throw, return)
 *                      and no process.emit / reject / report  -> reported
 *   - EXEMPT         : body contains a log call, throw, return, or an explicit
 *                      RETHROW sentinel comment  rethrow:              -> skipped
 *   - PARAMLESS-EXEMPT: `catch {` cannot reference the error, but is still
 *                      treated the same as above (logging is what matters)
 *
 * Exit 1 if any EMPTY/SILENT site exists. Floor assertions guard against a
 * silent parse failure (the audit itself lying).
 */
'use strict';

const fs = require('fs');
const path = require('path');
const os = require('os');
const crypto = require('crypto');
const espree = require('espree');

const ROOT = path.resolve(__dirname, '..');
const DIRS = ['src'];
const EXT = new Set(['.js', '.cjs', '.mjs']);
const SKIP_DIRS = new Set([
  'node_modules', '.git', 'dist', 'build', 'coverage', '.next',
  'vendor', 'test-results', 'playwright-report',
  // Tests deliberately swallow (assertion helpers, cleanup in afterEach) and
  // would make this ratchet self-referential: adding a test would raise the
  // count. Only production paths are graded here.
  'tests', '__tests__', 'fixtures', '__mocks__',
]);

// ── Census cache (2026-11-25) ────────────────────────────────────────────────
// ~28 unit tests each spawn this audit over ~1,500 files. Alone that is seconds;
// inside a full `vitest run` (8+ workers) the same audit took 31,299ms and every
// one of those tests timed out at 15s — which made the full suite report ~30 RED
// tests that all passed in isolation. A gate nobody can trust is worse than no gate.
// The parse result depends only on (path, mtime, size), so we key a cache on that
// signature: computing it is a stat walk (~50ms) instead of an espree parse (~3-30s).
const CACHE_ENABLED = !process.argv.includes('--no-cache') && !process.argv.includes('--write-baseline');

function _sigWalk(dir, rows) {
  let ents = [];
  try {
    ents = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return;
  }
  for (const ent of ents) {
    const full = path.join(dir, ent.name);
    if (ent.isDirectory()) {
      if (SKIP_DIRS.has(ent.name)) continue;
      _sigWalk(full, rows);
      continue;
    }
    if (!EXT.has(path.extname(ent.name))) continue;
    try {
      const st = fs.statSync(full);
      rows.push(`${path.relative(ROOT, full)}:${st.mtimeMs}:${st.size}`);
    } catch {
      continue;
    }
  }
}

function treeSignature() {
  const rows = [];
  for (const d of DIRS) _sigWalk(path.resolve(ROOT, d), rows);
  rows.sort();
  return crypto.createHash('sha256').update(rows.join('\n')).digest('hex').slice(0, 32);
}

// [2026-12-11 w1110] The cache READ and WRITE now live below the `require.main`
// gate (see `_installCensusCache`). They used to sit here, above it, which meant:
//   - a warm `require()` of this file printed the report and process.exit()ed
//     instead of returning the exported vocabulary;
//   - even a cold `require()` installed the exit handler, so the REQUIRING
//     process wrote its own console output into the cache slot and the next CLI
//     run replayed that instead of auditing (measured: exit 0, 15 bytes, no
//     verdict). This audit is a merge gate (pre-push + catch-ratchet CI).
// The helpers stay here because they are pure and side-effect free.

// The program side of the key. [2026-12-11 w1110 P1] The key used to stop at the tree:
// a change to THIS file did not invalidate a warm entry, so the next run replayed the
// verdict of the program that had just been replaced (measured: comment-only append,
// then 41 ms stale replay; a classifier change would replay the OLD classifier's verdict).
// The verdict is a function of (tree, program, parser, command line), so all four are keyed.
// Content only - never mtime, so a checkout that rewrites identical bytes stays a hit.
function _contentHash(file) {
  try {
    return crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex').slice(0, 16);
  } catch {
    return 'unreadable'; // keyed as unreadable: a distinct, stable value that cannot alias a real hash
  }
}

// The parser actually loaded, as files. Resolved through `espree` itself so the key follows
// whatever this checkout installed (version strings lie across registries and overrides).
function parserInputs() {
  const espreeEntry = require.resolve('espree');
  const basedir = path.dirname(espreeEntry);
  const files = [espreeEntry];
  for (const dep of ['acorn', 'acorn-jsx', 'eslint-visitor-keys']) {
    try {
      files.push(require.resolve(dep, { paths: [basedir] }));
    } catch {
      files.push(path.join('<unresolved>', dep)); // keyed as a distinct string; the audit will fail the same way
    }
  }
  return files.map((f) => `${path.basename(f)}=${f.startsWith('<') ? f : _contentHash(f)}`).join(',');
}

// Every command-line input the verdict depends on. The tree signature alone was
// the whole key, so a warm entry answered a question the caller never asked:
// with a default-verdict entry present, `--baseline=1` returned PASS exit 0 while
// the truth was FAIL exit 1 (and the reverse). `--json` / `--verbose` only shape
// the report, but they are in the key too so an entry can never replay a report
// of a different shape.
function cacheKeyInputs() {
  const argv = process.argv.slice(2);
  const baselineArg = argv.find((a) => a.startsWith('--baseline='));
  const baselineFile = path.resolve(__dirname, '..', 'docs/audits/silent-catch-baseline.json');
  let baselineFileVerdict = 'absent';
  try {
    const parsed = JSON.parse(fs.readFileSync(baselineFile, 'utf8'));
    baselineFileVerdict = `total=${parsed.total}`;
  } catch {
    /* absent or unreadable: the audit itself says so below ("no baseline recorded") */
  }
  return [
    `tree=${treeSignature()}`,
    `program=${_contentHash(__filename)}`,
    `parser=${parserInputs()}`,
    `baselineArg=${baselineArg ? baselineArg.split('=')[1] : 'none'}`,
    `baselineFile=${baselineFileVerdict}`,
    `json=${argv.includes('--json') ? '1' : '0'}`,
    `verbose=${argv.includes('--verbose') ? '1' : '0'}`,
  ].join('|');
}

// Reads a warm entry and, on a hit, replays it and returns true (the caller
// must stop: the report is out and the exit code is set). Returns false on a
// miss (or when caching is off) so the caller runs the real parse. Any cache
// failure falls through to the parse: a broken cache must cost time, never truth.
function _replayCensusCache() {
  if (!CACHE_ENABLED) return false;
  let cachePath;
  try {
    cachePath = path.join(os.tmpdir(), `yoy-silent-catch-${crypto.createHash('sha256').update(cacheKeyInputs()).digest('hex').slice(0, 32)}.json`);
    const hit = JSON.parse(fs.readFileSync(cachePath, 'utf8'));
    // Only a well-formed verdict is replayed. Anything else is treated as a miss
    // (and overwritten by the real run below).
    if (hit && typeof hit.stdout === 'string' && Number.isInteger(hit.exitCode)) {
      // Drain, don't cut: on POSIX a pipe is asynchronous and process.exit()
      // would drop writes still queued in that pipe (ledger OPS row 178). The
      // pending write keeps the event loop alive until the reader has it all;
      // the exit code is set first, so nothing has to run after the write.
      process.stdout.write(hit.stdout);
      process.exitCode = hit.exitCode;
      return true;
    }
    return false;
  } catch (cacheErr) {
    // Never fatal; but never silent either (this is the exact class of bug the
    // audit exists to catch). --verbose surfaces it.
    if (process.argv.includes('--verbose')) {
      console.error('[audit-silent-catch] cache disabled:', cacheErr && cacheErr.message);
    }
    return false;
  }
}

// Captures what this CLI run printed and stores it under the same key. Installed
// only on the CLI path, so a process that merely `require`s this file never
// writes an entry.
function _installCensusCache() {
  if (!CACHE_ENABLED) return;
  let cachePath;
  try {
    cachePath = path.join(os.tmpdir(), `yoy-silent-catch-${crypto.createHash('sha256').update(cacheKeyInputs()).digest('hex').slice(0, 32)}.json`);
  } catch {
    return; /* cannot derive a key: run uncached */
  }
  const _buf = [];
  const _log = console.log.bind(console);
  console.log = (...args) => {
    const line = args.map((a) => (typeof a === 'string' ? a : String(a))).join(' ');
    _buf.push(line);
    _log(...args);
  };
  process.on('exit', (code) => {
    try {
      fs.writeFileSync(
        cachePath,
        JSON.stringify({ stdout: _buf.join('\n') + '\n', exitCode: Number(code) || 0 }),
      );
    } catch {
      /* a cache write failure must never change the audit verdict */
    }
  });
}


// A catch body is "handled" if it does any of these.
const HANDLER_MEMBERS = new Set([
  'log', 'warn', 'error', 'info', 'debug', 'trace', 'fatal', 'verbose',
  'emit', 'reject', 'report', 'capture', 'track', 'notify', 'showToast',
  'handleError', 'onError', 'alert',
  // [2026-11-24 02:40] yoyWarnOnce is NOT here. A bare name in this set is an
  // UNCONDITIONAL credit: isHandlerCall(n, allowTrail=FALSE) still returns true,
  // so w1117/w1118's negative controls proved a stub module named once-log could
  // bootstrap a swallow to clean (measured: stub owner -> SILENT 0). The name is
  // admitted per file only after the on-disk body check below
  // (warnOnceOwnerVerified), same discipline as once-log.
]);
const HANDLER_CALLEES = new Set([
  'showToast', 'notify', 'reportError', 'handleError', 'onError',
  'logError', 'throwError', 'sendToRenderer', 'debugLog',
  // Settling a promise/callback IS handling the error — the consumer sees it.
  // (Missing these three produced ~all the 'SILENT' hits in stripe/supabase,
  //  which were false positives: they call reject(new Error(...)).)
  'reject', 'resolve', 'next', 'done', 'setFailed', 'fail',
  // [2026-11-16] Bounded swallow-log indirection. A file-local `_logCatch(site, e)`
  // MAY be a real logger the audit can't see through (isHandler only inspects the
  // call, never the callee body), producing 11 SILENT hits in
  // tool-handlers/shell-exec-engine-family.js for catches that already log.
  // Recognised only because this owner's body was fixed in the same commit to log
  // unconditionally — a debug-gated wrapper is a swallow, not a handler, and must
  // stay reported.
  '_logCatch',
  // [2026-11-16] Two more in-repo bounded log owners, same discipline as
  // _logCatch: recognised ONLY because both log unconditionally (a debug-gated
  // wrapper is a swallow, not a handler).
  //   swallowed(scope, err, fallback)  src/tools/browser-privacy-filter.js:108
  //     -> per-scope counter + process.stderr.write, capped at SWALLOW_CAP then
  //        one "further errors suppressed" line = bounded.
  //   noteIssue(issue, detail)        src/tools/cdp-launch.js:32
  //     -> launchIssues[issue] counter + warn-once console.warn, wrapped in its
  //        own "logging must never throw" guard = bounded.
  'swallowed', 'noteIssue',
  // [2026-11-23 23:20] The two bounded once-per-site loggers this repo actually ships:
  // `noteOnce(site, err)` (src/runtime/once-log.js) and `yoyWarnOnce(tag, err)`
  // (src/renderer/js/warn-once.js, renderer mirror). Both log UNCONDITIONALLY on
  // first occurrence, so a catch that routes its error there is a trail.
  // [2026-11-24 02:40 FIX] They are NOT in this name-only set. #4512 put both here
  // to clear the w1109 pins, which silently deleted the body verification this
  // file's own comment promises: a stub `once-log` (or a deleted warn-once.js)
  // credited every catch, and w1117/w1118's negative controls caught the lie on
  // main. Credit now comes from the per-file admission below, gated on
  // onceLogOwnerVerified() / warnOnceOwnerVerified(). A name without a verified
  // body credits NOTHING, which is the whole point of a ratchet.
  // file-local bounded warn-once used by the behaviour handlers' OS-refusal path (src/ipc/behaviour-handlers.js)
  'warnOnce',
  // [2026-11-16] Fourth in-repo bounded log owner, same discipline as _logCatch:
  // first hit per label logs unconditionally (logger.warn), repeats counted, cap at 10.
  //   nonCritical(label, err)  src/account/account-manager-usage.js:9
  'nonCritical',
  // [2026-11-16] Fifth in-repo bounded log owner, same discipline as _logCatch:
  //   noteSwallow(site, err)  src/runtime/sdk/support-queue-poller.js:48
  //     -> first hit logs unconditionally (console.warn); repeats counted in a module-private map, no accessor.
  // Credited ONLY because it logs unconditionally — it is NOT debug-gated. A gated
  // wrapper is a swallow and must stay reported.
  'noteSwallow',
  // [2026-11-17] Three more in-repo log owners, same discipline as _logCatch and
  // for the same reason: isHandler() only inspects the CALL, never the callee
  // body, so a file-local owner that really does surface the error still showed
  // up as SILENT. Each was credited ONLY after reading its body and confirming
  // it surfaces UNCONDITIONALLY — a debug-gated wrapper is a swallow and must
  // stay reported (see the explicit non-credit below).
  //   _noteFailure(kind, target)          src/runtime/util/atomic-write.js:47
  //     -> per-kind counter, console.warn on the FIRST hit only ("warned once
  //        per process; further failures only counted") = bounded. NOTE this
  //        name is NOT single-owner: src/tools/cdp-session-store.js:42 also
  //        defines _noteFailure, but that one COUNTS and returns a first-hit
  //        boolean its callers log on, and that file currently reports 0 sites,
  //        so crediting the name adds no false negative there today.
  //   _noteParseFailure(name, e)          src/ai/archive-extractor.js:109
  //     -> increments archiveParseFailures + records the payload, and the
  //        enclosing extractor then emits one console.warn ("archive entry
  //        parser failures: N (last: <name>)") AND returns archiveParseFailures
  //        /lastArchiveParseFailure to the caller. Bounded warn-once-per-scan +
  //        machine-readable signal, both pinned by archive-extractor.test.js.
  //   logSwallowed(logger, what, err)     src/runtime/automation/orchestrator-adapters.js:38
  //     -> logger.debug(line) when a logger is present, else console.warn(line);
  //        unconditional on every hit (no gate, no counter) = surfaced.
  //   _swallowOnce(site, err)            src/email/digest-engine.js:52
  //     -> [2026-11-17 debt beat] was _swallow, DELIBERATELY NOT credited while
  //        it opened with `if (!global.YOY_DEBUG) return;` (debug-gated reporter
  //        = prod swallow, same class as _noteSwallowed). This beat un-gated it:
  //        first hit per site console.warn (bounded slice 80) + module counter
  //        exported as _swallowStats() for tests — unconditional, bounded, and
  //        single-owner (name verified unique across src/ + scripts/).
  // DELIBERATELY NOT CREDITED: _noteSwallowed (src/ai/document-extractor.js:13)
  //   starts with `if (!global.YOY_DEBUG) return;` — debug-gated, therefore a
  //   swallow. Its 3 sites stay reported. Whitelisting it would be the ratchet
  //   lie this file exists to prevent.
  '_noteFailure', '_noteParseFailure', 'logSwallowed', '_swallowOnce',
]);

// Sentinel comment vocabulary (single source of truth — mirrored by
// src/tests/unit/helpers/silent-catch-common.js, which derives its regex from
// the exported sets instead of hand-copying; a125 and siblings consume that).
const SENTINEL_RE = /rethrow:|intentional|expected|not an error|best-effort|optional|cleanup|non-fatal|safe to ignore|nothing left/i;

function walk(dir, out) {
  let ents;
  try { ents = fs.readdirSync(dir, { withFileTypes: true }); } catch { return; }
  for (const e of ents) {
    if (SKIP_DIRS.has(e.name)) continue;
    const p = path.join(dir, e.name);
    if (e.isDirectory()) { walk(p, out); continue; }
    if (!EXT.has(path.extname(e.name))) continue;
    out.push(p);
  }
}

// Walk AST generically, tracking the enclosing named function for reporting.
function scan(node, cb, parentName) {
  if (!node || typeof node.type !== 'string') return;
  let name = parentName;
  if (/Function/.test(node.type) || node.type === 'ArrowFunctionExpression') {
    name = (node.id && node.id.name) ||
      (node.key && (node.key.name || node.key.value)) || parentName;
  }
  if (node.type === 'CatchClause') cb(node, name);
  for (const k of Object.keys(node)) {
    if (k === 'parent') continue;
    const v = node[k];
    if (Array.isArray(v)) { for (const c of v) if (c && typeof c.type === 'string') scan(c, cb, name); }
    else if (v && typeof v.type === 'string') scan(v, cb, name);
  }
}

// [2026-11-10 W1110-1717] Trail-helper recognition — a measured false positive,
// not a softening of the ratchet.
// Five production files route every swallow through one bounded warn-once
// helper (`_accTrail`, `_imgTrail`, `_ddTrail`, `_welcomeTrail`, `_attTrail`):
// code-only, cap-per-page, mark-before-cap so a broken dep cannot retry-storm,
// and the reporter itself cannot throw. Measured: those five files own 36
// catch sites that all record the failure, yet every one scored SILENT — the
// classifier only knew console/logger member names, so the *helper indirection*
// was invisible and the number (1046) overstated real silence by 36.
// The rule is deliberately not a name whitelist: a helper only counts if it is
// declared in the SAME file and its own body calls a real handler. A do-nothing
// stub called `fooTrail` still scores SILENT for every site that uses it.

// [2026-11-16 debt-beat measured re-class] CROSS-FILE once-log owner.
// Same measured-false-positive class as the in-file *Trail/*Once/[Qq]uiet rules
// above, one indirection further out: src/runtime/once-log.js owns the bounded
// once-per-site trace that 3 src/tools sites now route their EMPTY catches
// through. The in-file check cannot see it (the owner is declared in another
// file), so those 3 sites scored SILENT purely because of where the owner lives
// — the exact phantom-debt loop the `[Qq]uiet` note warns about.
// The check stays strict, just relocated: the importing file must actually
// require once-log AND the owner module must be body-verified on disk — a real
// logger sink call, first-occurrence marking, and a hard site cap. A stub module
// named once-log cannot bootstrap itself into the whitelist.
const ONCE_LOG_IMPORT_RE = /require\(\s*['"][^'"]*once-log(?:\.js)?['"]\s*\)/;
const ONCE_LOG_OWNER_PATH = path.join(__dirname, '..', 'src', 'runtime', 'once-log.js');
// [2026-11-24 02:40] Renderer mirror of the once-log owner. Same rule as
// onceLogOwnerVerified: a name is worth nothing until the body on disk proves the
// discipline (warn unconditionally on first occurrence, bounded cap, no throw out).
const WARN_ONCE_OWNER_PATH = path.join(__dirname, '..', 'src', 'renderer', 'js', 'warn-once.js');
let _warnOnceOwnerVerified = null;
function warnOnceOwnerVerified() {
  if (_warnOnceOwnerVerified !== null) return _warnOnceOwnerVerified;
  try {
    const o = fs.readFileSync(WARN_ONCE_OWNER_PATH, 'utf8');
    _warnOnceOwnerVerified =
      /window\.yoyWarnOnce\s*=\s*function\s*\(/.test(o) &&
      /console\.warn\s*\(/.test(o) &&
      /seen\[/.test(o) &&
      /MAX/.test(o);
  } catch (e) {
    _warnOnceOwnerVerified = false;
  }
  return _warnOnceOwnerVerified;
}

let _onceLogOwnerVerified = null;
function onceLogOwnerVerified() {
  if (_onceLogOwnerVerified !== null) return _onceLogOwnerVerified;
  try {
    const o = fs.readFileSync(ONCE_LOG_OWNER_PATH, 'utf8');
    _onceLogOwnerVerified =
      /function\s+noteOnce\s*\(/.test(o) &&
      /logger\.(?:debug|warn|error)\s*\(/.test(o) &&
      /_seen\.has\(site\)/.test(o) &&
      /MAX_SITES/.test(o) &&
      /module\.exports\s*=\s*\{[^}]*noteOnce/.test(o);
  } catch (e) {
    _onceLogOwnerVerified = false;
  }
  return _onceLogOwnerVerified;
}

let LOCAL_TRAIL_HELPERS = new Set();
// Callees admitted for the CURRENT file only, after an import + on-disk body
// check (see the once-log note at the call site below). Cleared per file so no
// credit can leak from a file that legitimately imported a verified owner.
const VERIFIED_CROSS_FILE_CALLEES = new Set();

// [2026-11-16 11:48 debt beat] FACTORY-PRODUCT helper sinks — one indirection
// further out than the once-log owner above, same measured-false-positive class
// as W1110-1717. warn-once-owner.js exports makeWarnOnce(); each consumer binds
// `const _warnOnce = makeWarnOnce('tag')` and routes its bounded catches through
// that closure product. The in-file pass cannot credit the binding (its init is
// a CallExpression, not a function), so 7 body-verified live sites scored SILENT
// purely because the sink lives behind a factory: desktop-sense.js L113/114/115/
// 152/189 + hover-primitive.js L110/156 (measured 11:48 on d03fe9686; every
// catch body calls _warnOnce(key, msg) and the owner's terminal console.warn is
// unconditional — first-occurrence dedup only, no debug gate). Credit stays
// mechanical, never by consumer name: the factory import is resolved to a real
// file, that owner is body-verified ON DISK, and only then are the closure
// product binding names credited. Delete console.warn from the owner and the
// verification fails, so every one of these sites re-reports on the next run —
// the ratchet cannot go blind silently. A do-nothing factory that merely shares
// the name fails the body check and still credits nothing.
const FACTORY_NAME_RE = /^(?:make|create|build)?_?(?:warn|log|note|report|trace)/i;
const _factoryOwnerVerified = new Map(); // resolved owner path -> boolean
function factoryOwnerVerified(ownerPath) {
  if (_factoryOwnerVerified.has(ownerPath)) return _factoryOwnerVerified.get(ownerPath);
  let ok = false;
  try {
    const o = fs.readFileSync(ownerPath, 'utf8');
    ok =
      /function\s+(?:make|create|build)?_?warn/i.test(o) &&    // the factory is declared
      /\[\s*\w+\s*\]\s*=\s*true/.test(o) &&                    // first-occurrence mark-before-warn
      /console\.(?:warn|error|info)\s*\(/.test(o) &&           // terminal sink call
      !/if\s*\([^)]*(?:DEBUG|debug)[^)]*\)\s*return/.test(o);  // sink must be unconditional
  } catch { ok = false; }
  _factoryOwnerVerified.set(ownerPath, ok);
  return ok;
}
function collectFactorySinkHelpers(ast, file, out) {
  out = out || new Set();
  if (!ast || !file) return out;
  // Pass 1: map factory imports to resolved owner modules. Candidates are
  // narrowed by the EXPORTED name's vocabulary only (same discipline as
  // HANDLER_CALLEES); the on-disk body check is what actually decides.
  const factoryAliases = new Set();
  (function findImports(node) {
    if (!node || typeof node.type !== 'string') return;
    if (node.type === 'VariableDeclarator' && node.id && node.id.type === 'ObjectPattern' &&
        node.init && node.init.type === 'CallExpression' &&
        node.init.callee.type === 'Identifier' && node.init.callee.name === 'require' &&
        (node.init.arguments || []).length === 1 &&
        node.init.arguments[0].type === 'Literal' && typeof node.init.arguments[0].value === 'string') {
      const spec = node.init.arguments[0].value;
      for (const p of node.id.properties || []) {
        if (!p || p.type !== 'Property' || !p.key || p.key.type !== 'Identifier' ||
            !p.value || p.value.type !== 'Identifier') continue;
        if (!FACTORY_NAME_RE.test(p.key.name)) continue;
        const owner = path.resolve(path.dirname(file), spec.replace(/\.(?:js|cjs|mjs)$/, '') + '.js');
        if (!fs.existsSync(owner)) continue;
        if (factoryOwnerVerified(owner)) factoryAliases.add(p.value.name);
      }
    }
    for (const k of Object.keys(node)) {
      if (k === 'parent') continue;
      const v = node[k];
      if (Array.isArray(v)) { for (const c of v) if (c && typeof c.type === 'string') findImports(c); }
      else if (v && typeof v.type === 'string') findImports(v);
    }
  })(ast);
  if (!factoryAliases.size) return out;
  // Pass 2: every closure product of a verified factory is a credited reporter.
  (function findProducts(node) {
    if (!node || typeof node.type !== 'string') return;
    if (node.type === 'VariableDeclarator' && node.id && node.id.type === 'Identifier' &&
        node.init && node.init.type === 'CallExpression' &&
        node.init.callee.type === 'Identifier' && factoryAliases.has(node.init.callee.name)) {
      out.add(node.id.name);
    }
    for (const k of Object.keys(node)) {
      if (k === 'parent') continue;
      const v = node[k];
      if (Array.isArray(v)) { for (const c of v) if (c && typeof c.type === 'string') findProducts(c); }
      else if (v && typeof v.type === 'string') findProducts(v);
    }
  })(ast);
  return out;
}

function isHandlerCall(n, allowTrail = true) {
  if (!n || n.type !== 'CallExpression') return false;
  const c = n.callee;
  // [2026-11-04] Capture-into-a-collector IS handling, and the audit was blind to it.
  // `result.errors.push(e.message)` records the failure for the caller to report; the
  // pre-merge tree already contained 500+ of these, but every one inside a file that
  // arrived later was scored SILENT. That made the ratchet measure file ARRIVAL, not
  // swallowing (measured: +21 after the sandbox<->windows convergence, all of them
  // result.errors.push in dci-index-migrate / ame QA harnesses). Narrow on purpose:
  // only a push() onto something named like a problem collector counts, never push()
  // onto a generic array.
  if (c.type === 'MemberExpression' && c.property && c.property.name === 'push') {
    const obj = c.object;
    const nm = obj && (obj.name || (obj.property && obj.property.name) || '');
    if (/error|warning|fail|issue|problem|reason|note|skip/i.test(String(nm))) return true;
  }
  if (c.type === 'Identifier') {
    if (HANDLER_CALLEES.has(c.name)) return true;
    return allowTrail && LOCAL_TRAIL_HELPERS.has(c.name);
  }
  if (c.type === 'MemberExpression' && c.property && c.property.name) {
    if (HANDLER_MEMBERS.has(c.property.name)) return true;
    // [2026-11-16 13:16 debt beat] A credited in-file helper may be reached as a
    // member (`this._warnOnce(...)`) — see the MethodDefinition note above.
    // allowTrail is false while collecting helpers, so stubs cannot bootstrap.
    return allowTrail && LOCAL_TRAIL_HELPERS.has(c.property.name);
  }
  return false;
}

// [2026-11-09] Counter-capture is the same handling family as push()-into-a-
// collector, in increment form: `corrupted++` / `skipped += 1` record the
// failure into a counter the enclosing function surfaces (warn, result
// object). Found as a live false positive when readJournal()'s corrupted
// counter (src/runtime/ame/mission-store-replan.js) scored SILENT despite the
// console.warn two statements later. Narrow on purpose (same discipline as the
// push() rule): only ++ / compound-assign onto an identifier — or a member of
// one — named like a problem counter counts.
const COUNTER_NAME_RE = /error|warning|fail|issue|problem|reason|note|skip|corrupt/i;
// Single owner for "is this a reference to a problem NAMED like a counter?".
// Resolves identifier -> property -> container: for `obj.statFailures++` the
// meaningful name is the property (`statFailures`), never the container
// (`result`). Testing the container was the long-standing bug that made every
// result-object counter score SILENT, and it is why #3314's sweep() phase
// split appeared to add 3 swallows that were in fact already recorded.
function _isProblemCounterRef(node) {
  if (!node) return false;
  if (node.type === 'Identifier') return COUNTER_NAME_RE.test(node.name);
  if (node.type === 'MemberExpression') {
    const prop = node.property && (node.property.name || node.property.value);
    if (prop && COUNTER_NAME_RE.test(String(prop))) return true;
    if (node.object && node.object.type === 'Identifier') return COUNTER_NAME_RE.test(node.object.name);
  }
  return false;
}

function isCounterCapture(n) {
  if (!n) return false;
  if (n.type === 'UpdateExpression') {
    if (n.operator !== '++') return false;
    // `x++` / `obj.x++` — one owner, property before container.
    return _isProblemCounterRef(n.argument);
  }
  if (n.type === 'AssignmentExpression' && /^[+*|&]=$/.test(n.operator)) {
    // `x += 1` / `obj.x += 1` — same family, same sink, one owner (property
    // first: the old `+=` branch tested only the CONTAINER, the exact bug
    // _isProblemCounterRef exists to fix).
    return _isProblemCounterRef(n.left);
  }
  return false;
}

// Does this subtree contain a handling construct?
function hasHandler(node, allowTrail = true) {
  let found = false;
  (function w(n) {
    if (found || !n || typeof n.type !== 'string') return;
    if (n.type === 'ThrowStatement' || n.type === 'ReturnStatement' ||
        n.type === 'AwaitExpression' && false) { found = true; return; }
    if (isHandlerCall(n, allowTrail)) { found = true; return; }
    if (isCounterCapture(n)) { found = true; return; }
    for (const k of Object.keys(n)) {
      if (k === 'parent') continue;
      const v = n[k];
      if (Array.isArray(v)) { for (const c of v) if (c && typeof c.type === 'string') w(c); }
      else if (v && typeof v.type === 'string') w(v);
    }
  })(node);
  return found;
}

// A `*Trail` helper counts only when (a) it is declared in this file and
// (b) its own body calls a real handler (strict check, trail rule disabled so
// a chain of stubs can never bootstrap itself into the whitelist).
// [2026-11-15 LaneB measured re-class] `*Once` joins `*Trail`/`*Warn` as a
// trail-helper naming convention — same measured-false-positive class, same
// strict check (declared in-file, body calls a real handler, trail rule
// disabled inside so stub chains can never bootstrap). The codebase already
// owns ten *Once single owners (cdp-interact _failOpenOnce, emotional-engine
// _warnOnce, turn-settlement _warnSettleDepOnce, dci-index _warnSilentFsOnce,
// context-prompt-family _warnLessonsScanOnce, launch-readiness-panel _warnOnce,
// model-handlers _warnDiscoveryOnce, creative-python-sheet _sheetWarnOnce,
// registry-data-plane warnStatOnce, project-intelligence-lint
// _warnOptionalOnce, generation-registry _warnOnce) — every one body-verified:
// counter (or cap-guarded set) + a real console.warn/logger.warn, mark before
// warn, reporter cannot throw. Measured delta: -28 SILENT across 11 files
// (7 of them cdp-interact); ratchet total 419 -> 391, far under baseline 424.
// [2026-11-14 red-light re-pin] `*Warn` joins `*Trail` as a trail-helper
// naming convention: _sttWarn (ipc/stt-local-transcribe.js, 11 catch sites)
// routes every swallow through one bounded warn whose own body calls a real
// handler — same measured-false-positive class as W1110-1717, same strict
// check (declared in-file, body calls a real handler, trail rule disabled
// inside so stub chains cannot bootstrap). Measured delta: -1 SILENT (the
// lang_mapper site); ratchet total 415→413, still far under baseline 424.
// [2026-11-16 beat88c524cf1b measured re-class] `*quiet` joins
// `*Trail`/`*Warn`/`*Once` as a trail-helper naming convention — same
// measured-false-positive class, same strict check (declared in-file, body must
// call a real handler with the trail rule disabled inside, so stub chains can
// not bootstrap). src/runtime/screen-recorder.js owns one bounded once-log
// helper, `_quiet` (L46): counter bump, cap guard on `!== 1`, then a real
// `console.warn` carrying the site + error — mark before warn, reporter cannot
// throw. It was added by that file's own [DEBT 2026-11-13] fix to give its
// swallows a trace, yet every site routing through it still scored SILENT
// purely because the classifier only knew Trail/Warn/Once names. That phantom
// debt is what kept telling later beats there was work in that file.
// Case matters: the live helper is lowercase `_quiet`, so the convention is
// [Qq]uiet — a capital-only `Quiet` matches nothing (verified: delta 0, which
// is how the first attempt at this fix was caught). Measured delta: -8 SILENT
// (384 -> 376); screen-recorder 11 -> 3, and the 3 survivors are genuinely
// silent catches elsewhere in that file (L107 listDevices, L182 capabilities,
// L457 _finish) — not muted by this rule. Ratchet total 384 -> 376 (baseline 424).
// [2026-11-16 10:11 Hugo debt beat] NAME-AGNOSTIC forwarding-helper recognition.
// The four naming conventions above (Trail/Warn/Once/[Qq]uiet) are all still
// NAME whitelists in disguise: a file that routes every swallow through
// `noteSwallowed(where, err)` stays scored SILENT forever because the helper is
// not called *Warn/*Trail. That is exactly the phantom-debt loop the [Qq]uiet
// note warns about — measured on src/tools/download-guard.js, whose
// noteSwallowed is called from all 3 of its catch sites yet credited none.
// The fix is body-verified and name-agnostic, not another name added to a set:
// a file-local helper counts ONLY if it FORWARDS one of its own parameters into
// a real handler call AND that call sits on an unconditional path (top-level of
// the helper body, never inside the helper's own try/catch). So:
//   - `function noteSwallowed(where, err){ ...; logger.warn(`${where}: ${err}`) }`
//     counts — the swallowed error itself reaches a real sink.
//   - `function parseX(raw){ try{...}catch(e){ logger.warn(e) } }` does NOT
//     count — its warn is its own recovery, not a report about the caller's
//     error, so crediting callers would mask real silence.
//   - a do-nothing stub, or one that only pushes into a plain array (the
//     download-guard/yoy-link shape BEFORE their fix), does NOT count.
const MAX_HELPER_BODY_NODES = 60;

// Two extra body-verified conditions, both learned from measured false credits
// while building this rule (kept because they are the difference between a
// reporter and a swallow):
//  (1) DEBUG-GATED helper is a swallow, never a reporter. Measured:
//      src/app-control/app-discovery-family.js `warnCaught` is
//      `if (!global.YOY_DEBUG) return; console.warn(...)` — in production it
//      logs nothing, so crediting its 4 catch sites would have hidden 4
//      genuinely silent swallows, exactly the trap the `_logCatch` note above
//      documents. Any debug/verbose flag mentioned in the helper body rejects it.
//  (2) CONDITIONAL sink is not a report path. Measured: src/chatroom/yoy-link.js
//      `_dlyMark` calls logger.warn only under `if (_rh.changed && _rh.dead)`
//      (the room-death circuit breaker), so a plain ws-fallback failure logged
//      nothing. A handler call nested inside any conditional/loop is credited 0.
const DEBUG_FLAG_RE = /debug|verbose/i;
const CONDITIONAL_NODES = new Set([
  'IfStatement', 'ConditionalExpression', 'SwitchStatement', 'SwitchCase',
  'LogicalExpression', 'WhileStatement', 'DoWhileStatement',
  'ForStatement', 'ForOfStatement', 'ForInStatement',
]);

function mentionsDebugFlag(node) {
  let hit = false;
  (function w(n) {
    if (hit || !n || typeof n.type !== 'string') return;
    if (n.type === 'Identifier' && DEBUG_FLAG_RE.test(n.name)) { hit = true; return; }
    for (const k of Object.keys(n)) {
      if (k === 'parent') continue;
      const v = n[k];
      if (Array.isArray(v)) { for (const c of v) if (c && typeof c.type === 'string') w(c); }
      else if (v && typeof v.type === 'string') w(v);
    }
  })(node);
  return hit;
}

function paramNames(fn) {
  const out = new Set();
  for (const p of (fn && fn.params) || []) {
    if (p.type === 'Identifier') out.add(p.name);
    else if (p.type === 'AssignmentPattern' && p.left && p.left.type === 'Identifier') out.add(p.left.name);
  }
  return out;
}

function subtreeMentions(node, names) {
  let hit = false;
  (function w(n) {
    if (hit || !n || typeof n.type !== 'string') return;
    if (n.type === 'Identifier' && names.has(n.name)) { hit = true; return; }
    for (const k of Object.keys(n)) {
      if (k === 'parent') continue;
      const v = n[k];
      if (Array.isArray(v)) { for (const c of v) if (c && typeof c.type === 'string') w(c); }
      else if (v && typeof v.type === 'string') w(v);
    }
  })(node);
  return hit;
}

// [2026-11-16 debt beat] One-level PARAM ALIAS. A bounded log owner that
// precomputes its message — `const why = e && e.message ? e.message : e;` then
// `console.warn(`... (${why})`)` — mentions the ALIAS, never `e` itself, so the
// direct-param test in forwardsToHandler scored the ENTIRE owner SILENT. Live
// false-negative found this beat: tools/cdp-registry.js _noteFailOpen (its body
// calls console.warn unconditionally) was invisible, so all 8 of its catch sites
// were graded SILENT and the ratchet was measuring nothing.
// Follow exactly ONE level, and only for a declarator whose init mentions a
// parameter, so a helper logging an unrelated local (`const n = 5; warn(n)`)
// is still NOT credited. Name-free by construction — no whitelist to maintain.
function collectParamAliases(node, params, out) {
  if (!node || typeof node.type !== 'string') return;
  if (node.type === 'VariableDeclarator' && node.id && node.id.type === 'Identifier' &&
      node.init && subtreeMentions(node.init, params)) {
    out.add(node.id.name);
  }
  for (const k of Object.keys(node)) {
    if (k === 'parent') continue;
    const v = node[k];
    if (Array.isArray(v)) { for (const c of v) if (c && typeof c.type === 'string') collectParamAliases(c, params, out); }
    else if (v && typeof v.type === 'string') collectParamAliases(v, params, out);
  }
}


// [2026-11-16 10:49 debt beat] Guard-catch + total-dispatch verifiers, both
// body-verified from the AST so no name whitelist can bootstrap itself.
// A "pure guard" handler is one that neither reports (no handler call) nor
// rethrows: it only tallies/ignores the failure of the sink it wraps.
function isPureGuardHandler(h) {
  if (!h || !h.body) return false;
  let reports = false;
  (function w(n) {
    if (reports || !n || typeof n.type !== 'string') return;
    if (n.type === 'ThrowStatement') { reports = true; return; }
    if (n.type === 'CallExpression' && isHandlerCall(n, false)) { reports = true; return; }
    for (const k of Object.keys(n)) {
      if (k === 'parent') continue;
      const v = n[k];
      if (Array.isArray(v)) { for (const c of v) if (c && typeof c.type === 'string') w(c); }
      else if (v && typeof v.type === 'string') w(v);
    }
  })(h.body);
  return !reports;
}

// Does this branch unconditionally report the helper's own parameter?
// Recurses through blocks and nested if/else; anything else (loops, ternaries,
// logical gates, try) does not qualify.
// A cross-file owner (currently only the body-verified once-log `noteOnce`) is a
// real sink, but ONLY for a file that imported it and passed the on-disk check —
// never because of its name alone. allowTrail stays false everywhere else.
function isVerifiedCrossFileCallee(n) {
  const c = n && n.callee;
  return !!(c && c.type === 'Identifier' && VERIFIED_CROSS_FILE_CALLEES.has(c.name));
}

function reportsParam(n, names) {
  if (!n || typeof n.type !== 'string') return false;
  if (n.type === 'CallExpression') {
    return isHandlerCall(n, false) && (n.arguments || []).some((a) => subtreeMentions(a, names));
  }
  if (n.type === 'BlockStatement') return n.body.some((s) => reportsParam(s, names));
  if (n.type === 'ExpressionStatement') return reportsParam(n.expression, names);
  if (n.type === 'IfStatement') return bothBranchesReport(n, names);
  return false;
}

// Total dispatch: consequence AND alternate both report. A missing else means
// some level emits nothing -> NOT total -> 0 credit.
function bothBranchesReport(n, names) {
  return reportsParam(n.consequent, names) && reportsParam(n.alternate, names);
}

// [2026-11-16 13:16 debt beat] LEVEL-DISPATCHED SINK. A bounded catch-log owner
// often dispatches on level — `logger[level](tag, msg)` — which is a COMPUTED member
// access, so neither HANDLER_MEMBERS (literal property names) nor the *Trail/*Once
// naming convention can see it. Measured on src/chatroom/relay-runtime-controllers.js:
// all 6 catch sites call the file's own logCaught(e, tag, level = "warn"), whose body
// is exactly that shape, and all 6 scored SILENT — the file's "single owner of the
// catch trail" was invisible to the ratchet. Credit is narrow and body-verified:
//   (a) computed member access, (b) on an object literally named like a logger,
//   (c) indexed by one of THIS helper's own params, and
//   (d) that param DEFAULTS to a literal log level — so a call that omits it still
//       emits, and a caller passing junk cannot erase the default. A helper with no
//       such default (e.g. `logger[key](x)` on an arbitrary key) still credits nothing.
const LOG_LEVEL_RE = /^(?:log|warn|error|info|debug|trace|fatal|verbose)$/i;
const LOGGER_OBJECT_RE = /^(?:logger|log|console|_log|LOGGER)$/;
function isLoggerLevelDispatch(callee, fn) {
  if (!callee || callee.type !== 'MemberExpression' || callee.computed !== true) return false;
  const obj = callee.object;
  if (!obj || obj.type !== 'Identifier' || !LOGGER_OBJECT_RE.test(obj.name)) return false;
  const prop = callee.property;
  if (!prop || prop.type !== 'Identifier') return false;
  // The param arrives as an AssignmentPattern (`level = "warn"`), never a bare
  // Identifier — that shape difference is why the first cut of this rule credited
  // nothing (measured: relay-runtime-controllers stayed at 6/6 SILENT).
  const params = (fn && Array.isArray(fn.params)) ? fn.params : [];
  const owner = params.find(
    (x) => x && x.type === 'AssignmentPattern' && x.left &&
           x.left.type === 'Identifier' && x.left.name === prop.name,
  );
  if (!owner) return false;
  const d = owner.right;
  return !!(d && d.type === 'Literal' && typeof d.value === 'string' && LOG_LEVEL_RE.test(d.value));
}

function forwardsToHandler(fn) {
  const params = paramNames(fn);
  if (params.size === 0 || !fn || !fn.body) return false;
  // (1) A debug-gated reporter is a swallow in production.
  if (mentionsDebugFlag(fn.body)) return false;
  const stmts = fn.body.type === 'BlockStatement' && Array.isArray(fn.body.body)
    ? fn.body.body
    : (fn.body.type === 'BlockStatement' ? [] : null);
  const roots = stmts || [fn.body]; // expression-bodied arrow: one unconditional root
  if (roots.length === 0) return false;
  const names = new Set(params);
  for (const s of roots) collectParamAliases(s, params, names);
  let ok = false;
  let nodes = 0;
  const visit = (n) => {
    if (ok || !n || typeof n.type !== 'string' || nodes > MAX_HELPER_BODY_NODES) return;
    nodes++;
    // The helper's own error handling is not its report path — with ONE
    // body-verified exception, [2026-11-16 10:49 debt beat] GUARD-CATCH.
    // The blanket skip above assumed every try/catch in a helper is "its own
    // recovery". False for the never-throw guard shape, where the guard exists
    // to PROTECT the log rather than to replace it:
    //     function trail(level, msg) {
    //       const line = String(msg).slice(0, 200);
    //       try { ...warn(line)... } catch (_) { _trailFaults += 1; }
    //     }
    // Measured on src/app-control/harness-generator.js: 5 of its 6 catch sites
    // route their reason into this one owner, yet every one scored SILENT purely
    // because the sink sits inside the guard's try block. The owner was fixed in
    // #3281 to log unconditionally (default level debug -> warn), so the credit
    // is justified by the body on disk, not by its name.
    // Credit stays body-verified and minimal: descend into the try BLOCK only,
    // and only when the handler body contains NO handler call and no throw (a
    // pure tally). So `function parseX(raw){ try{...}catch(e){ logger.warn(e) } }`
    // — the documented NON-creditable shape above — still credits nothing,
    // because its handler IS a report path. The handler and finalizer are never
    // descended into. A do-nothing guard over a body with no sink still fails
    // the sink test, so a stub cannot bootstrap itself.
    if (n.type === 'TryStatement') {
      // [2026-11-16 14:12 debt beat] BELT-AND-BRACES GUARD. The original rule
      // only descended when the handler was a PURE tally, so the *recommended*
      // never-throw logging shape scored 0:
      //     function noteSwallowed(site, e) {
      //       const line = ...slice(0, 200);
      //       try { logger.warn(line); } catch (err) { console.warn(line); }
      //     }
      // Here the sink IS the try block and the catch is a fallback reporter for
      // the same param-derived message — strictly stronger than a tally, yet
      // isPureGuardHandler() said "not pure" and the descent never happened.
      // Measured on src/tool-handlers/scheduler-tools.js: all 4 idle-autostop
      // catch sites route into this owner and every one scored SILENT.
      // Credit stays body-verified: the handler is descended into as a REPORT
      // path only when one of ITS handler calls carries this helper's own
      // param-derived name. The documented non-creditable shape
      // `function parseX(raw){ try{...}catch(e){ logger.warn(e) } }` still
      // credits nothing, because its handler logs the CATCH param, never `raw`
      // — so a caller's error that parses cleanly is still not reported.
      if (isPureGuardHandler(n.handler) || reportsParam(n.handler && n.handler.body, names)) visit(n.block);
      return;
    }
    // [2026-11-16 10:49 debt beat] TOTAL DISPATCH is not a conditional sink.
    // trail()'s sink is an if/else-if/else chain over `level` where EVERY branch
    // emits. The generic CONDITIONAL_NODES skip (below) read that as "sink
    // reachable only through a condition" and credited 0 — correct for a
    // circuit-breaker gate (the yoy-link _dlyMark case it was built for), wrong
    // for level selection. Credited ONLY when every branch, recursively, holds a
    // param-carrying handler call and an else exists; a missing else or any
    // non-reporting branch keeps the whole if out of scope.
    if (n.type === 'IfStatement') {
      if (bothBranchesReport(n, names)) { ok = true; return; }
      return;
    }
    // (2) A sink reachable only through a condition/loop is not a report path.
    if (CONDITIONAL_NODES.has(n.type)) return;
    // Level-dispatched sink (logger[level](...)) — see isLoggerLevelDispatch above.
    if (n.type === 'CallExpression' && isLoggerLevelDispatch(n.callee, fn)) { ok = true; return; }
    if (n.type === 'CallExpression' &&
        (isHandlerCall(n, false) || isVerifiedCrossFileCallee(n)) &&
        (n.arguments || []).some((a) => subtreeMentions(a, names))) { ok = true; return; }
    for (const k of Object.keys(n)) {
      if (k === 'parent') continue;
      const v = n[k];
      if (Array.isArray(v)) { for (const c of v) if (c && typeof c.type === 'string') visit(c); }
      else if (v && typeof v.type === 'string') visit(v);
    }
  };
  for (const s of roots) { visit(s); if (ok) break; }
  return ok;
}

function collectForwardingHelpers(node, out) {
  if (!node || typeof node.type !== 'string') return out;
  if (node.type === 'FunctionDeclaration' && node.id && node.id.name) {
    if (forwardsToHandler(node)) out.add(node.id.name);
  } else if (node.type === 'VariableDeclarator' && node.id && node.id.type === 'Identifier' &&
             node.init && (node.init.type === 'FunctionExpression' || node.init.type === 'ArrowFunctionExpression')) {
    if (forwardsToHandler(node.init)) out.add(node.id.name);
  }
  for (const k of Object.keys(node)) {
    if (k === 'parent') continue;
    const v = node[k];
    if (Array.isArray(v)) { for (const c of v) if (c && typeof c.type === 'string') collectForwardingHelpers(c, out); }
    else if (v && typeof v.type === 'string') collectForwardingHelpers(v, out);
  }
  return out;
}

// [2026-11-16 14:32 debt beat] ONE owner for the trail-helper naming convention.
// This was two hand-copied literals (the function pass below + the class-method pass
// in the same function) — the exact drift shape that lets one get edited and the
// other go stale. `Degrade` is a MEASURED addition, not a guess:
//   src/runtime/automation/orchestrator.js:355  _degrade(hook, error)
//     -> cap-guarded per-hook Map (count + lastReason + warned), first hit per hook
//        emits an UNCONDITIONAL this._logger.warn(...), and its own catch falls back
//        to console.warn + this._trailErrors++. The owner is body-verified bounded.
//   Its 3 call sites — 431 (classifier), 453 (recipe-writeback), 464 (onSuccess) plus
//   metrics — scored SILENT only because the owner is reached as `this._degrade(...)`
//   and the suffix convention never matched the name.
// Credit stays body-verified: hasHandler(..., false) still has to pass, so a
// do-nothing `_degrade` stub, or a debug-gated warn inside it, credits NOTHING
// (negative-proofed in silent-catch-ratchet.test.js).
// [2026-11-16 15:55 debt beat] `Sink` is a MEASURED addition, same discipline as
// `Degrade` above — a suffix-only convention cannot see a name whose verb sits in
// the MIDDLE (`_sinkError` ends in "Error"), so the owner was invisible:
//   src/runtime/ame/runtime-bridge.js:97  _sinkError(where, err)
//     -> this.emitErrors += 1 (counter) + optional onEmitError(where, err) hook,
//        else a WARN-ONCE console.warn carrying the running count and a
//        String(...).slice(0, 120) bounded detail; wrapped in its own
//        "the error reporter must never become the error" guard.
//   Its 3 catch sites — run.dedup (167), emit.scheduler (231), emit.notify (254) —
//   scored SILENT despite every one delegating to that single bounded owner.
// Credit stays body-verified: hasHandler(..., false) still has to pass, so a
// do-nothing `_sinkError` stub, or a debug-gated warn inside it, credits NOTHING.
const TRAIL_HELPER_NAME_RE = /(Trail|Warn|Once|Quiet|Degrade)$|Sink/i;

function collectTrailHelpers(node, out) {
  if (!node || typeof node.type !== 'string') return out;
  if ((node.type === 'FunctionDeclaration' || node.type === 'FunctionExpression') &&
      node.id && node.id.name && TRAIL_HELPER_NAME_RE.test(node.id.name) && node.body) {
    if (hasHandler(node.body, false)) out.add(node.id.name);
  }
  // [2026-11-18 debt beat] ARROW-FORM helper sinks, one more node type in the
  // same measured-false-positive family as the class-method rule below:
  // `const _noteParseFailure = (name, e) => {...}` carries its name on the
  // VariableDeclarator, not on the function node, so the pass above walked
  // straight past it. Measured on src/ai/archive-extractor.js: 5 catch sites
  // all route through one honest recorder (counter + record + caller-visible
  // result + warn when >0) yet every one scored SILENT, pushing the ratchet
  // 204 -> 206 and turning the whole canary red. Credit stays body-verified
  // with the trail rule disabled inside (hasHandler(..., false)) — an arrow
  // stub still cannot bootstrap itself into the whitelist.
  if (node.type === 'VariableDeclarator' && node.id && node.id.name &&
      TRAIL_HELPER_NAME_RE.test(node.id.name) && node.init &&
      node.init.type === 'ArrowFunctionExpression' && node.init.body) {
    if (hasHandler(node.init.body, false)) out.add(node.id.name);
  }
  // [2026-11-16 13:16 debt beat] CLASS-METHOD helper sinks. Same convention, same
  // strict body check, one more node type: the ten *Once owners the codebase already
  // relies on are mostly CLASS METHODS (`this._warnOnce(...)`), and a MethodDefinition
  // carries no `.id`, so the pass above walked straight past them. Measured on
  // src/memory-dci-pure/index.js: 6 catch sites route through this._warnOnce and every
  // one scored SILENT despite the owner being body-verified (cap-guarded set + real
  // warn sink). Credit stays body-verified with the trail rule DISABLED inside
  // (hasHandler(..., false)), so a chain of stubs still cannot bootstrap itself.
  if (node.type === 'MethodDefinition' && node.key && node.key.name &&
      TRAIL_HELPER_NAME_RE.test(node.key.name) && node.value && node.value.body) {
    if (hasHandler(node.value.body, false)) out.add(node.key.name);
  }
  for (const k of Object.keys(node)) {
    if (k === 'parent') continue;
    const v = node[k];
    if (Array.isArray(v)) { for (const c of v) if (c && typeof c.type === 'string') collectTrailHelpers(c, out); }
    else if (v && typeof v.type === 'string') collectTrailHelpers(v, out);
  }
  return out;
}

// ── module surface ─────────────────────────────────────────────────────────
// Requiring this file (as tests/unit/helpers/silent-catch-common.js does) must
// NOT trigger a repo-wide audit run: only the direct CLI invocation walks src/.
// It must also not touch stdout, the exit code, or the census cache — which is
// why the cache read/write sit strictly BELOW this gate (w1110).
if (require.main !== module) {
  module.exports = { SENTINEL_RE, HANDLER_MEMBERS, HANDLER_CALLEES, isCounterCapture, onceLogOwnerVerified, warnOnceOwnerVerified };
  return;
}

// CLI only from here on. A warm entry is replayed verbatim and the process exits;
// otherwise the real parse runs and its report is stored on exit.
// On a warm hit the replay has already printed the report and set the exit
// code: stop here (a top-level return is legal in a CommonJS module, see the
// require.main gate above). The real parse must not run on top of a replay.
if (_replayCensusCache()) return;
_installCensusCache();

const findings = [];
const stats = { files: 0, parseErrors: 0, catches: 0, empty: 0, silent: 0 };

const files = [];
for (const d of DIRS) walk(path.join(ROOT, d), files);

for (const file of files) {
  let src;
  try { src = fs.readFileSync(file, 'utf8'); } catch { continue; }
  stats.files++;
  let ast;
  try {
    ast = espree.parse(src, {
      ecmaVersion: 'latest', sourceType: 'script',
      loc: true, range: true, comment: true,
      ecmaFeatures: { jsx: false },
    });
  } catch {
    try {
      ast = espree.parse(src, { ecmaVersion: 'latest', sourceType: 'module', loc: true, range: true, comment: true });
    } catch (e2) { stats.parseErrors++; continue; }
  }
  const comments = ast.comments || [];
  const rel = path.relative(ROOT, file);
  LOCAL_TRAIL_HELPERS = collectTrailHelpers(ast, new Set());
  // [2026-11-16 16:03 debt beat] CROSS-FILE VERIFIED SINK, admitted per file.
  // forwardsToHandler() calls isHandlerCall(n, /*allowTrail*/ false) ON PURPOSE —
  // a stub must not bootstrap itself into the whitelist — but the side effect was
  // that a file-local helper forwarding its param into the repo's SHARED once-log
  // owner could NEVER be credited: `noteOnce` is not in HANDLER_CALLEES, and the
  // trail set is invisible inside helper bodies. MEASURED on
  // src/account/admin-launch-readiness.js, whose noteSwallowed forwards to
  // noteOnce (bounded once-per-mechanism + MAX_SITES): all 5 of its call sites
  // scored SILENT although the forward is on disk. (An earlier attempt simply
  // moved the once-log registration above the forwarding pass and measured a
  // delta of exactly 0 — that is what proves the gate is allowTrail, not order.)
  // Credit stays body-verified and cheap: the callee is admitted only for files
  // that actually require once-log AND whose owner passes the on-disk check
  // (real logger sink + first-occurrence set + site cap). A stub module merely
  // NAMED once-log fails onceLogOwnerVerified() and credits nothing.
  VERIFIED_CROSS_FILE_CALLEES.clear();
  if (ONCE_LOG_IMPORT_RE.test(src) && onceLogOwnerVerified()) {
    LOCAL_TRAIL_HELPERS.add('noteOnce');
    VERIFIED_CROSS_FILE_CALLEES.add('noteOnce');
  }
  // Renderer files load warn-once.js by <script> tag, so there is no require to
  // scope the credit to one file; the owner is a single repo-global. Body check
  // is the gate: delete/neuter warn-once.js and every yoyWarnOnce catch is
  // reported again (never a name-only pass).
  if (warnOnceOwnerVerified()) {
    LOCAL_TRAIL_HELPERS.add('yoyWarnOnce');
    VERIFIED_CROSS_FILE_CALLEES.add('yoyWarnOnce');
  }
  // Name-agnostic, body-verified pass: any file-local helper that forwards its
  // own param into a real handler is a reporter, whatever it is called.
  for (const h of collectForwardingHelpers(ast, new Set())) LOCAL_TRAIL_HELPERS.add(h);
  // Factory-product sinks: closure products of a body-verified owner factory
  // (see the makeWarnOnce note above collectFactorySinkHelpers).
  for (const h of collectFactorySinkHelpers(ast, file, new Set())) LOCAL_TRAIL_HELPERS.add(h);

  scan(ast, (node, fnName) => {
    stats.catches++;
    const body = node.body && node.body.body ? node.body.body : [];
    const start = node.range ? node.range[0] : 0;
    const end = node.range ? node.range[1] : 0;
    const inner = comments.filter((c) => c.range[0] >= start && c.range[1] <= end);
    const sentinel = inner.some((c) => SENTINEL_RE.test(c.value));
    if (sentinel) return;

    const line = node.loc ? node.loc.start.line : 0;
    if (body.length === 0) {
      stats.empty++;
      findings.push({ file: rel, line, fn: fnName || '(top-level)', kind: 'EMPTY' });
      return;
    }
    if (!hasHandler(node.body)) {
      stats.silent++;
      findings.push({ file: rel, line, fn: fnName || '(top-level)', kind: 'SILENT' });
    }
  }, null);
}

// --- Floor assertions: the audit must not lie by parsing nothing -------------
if (stats.files < 400) {
  console.error(`FATAL: only ${stats.files} files scanned (expected >400) — audit is broken, not the code.`);
  process.exit(2);
}
if (stats.catches < 300) {
  console.error(`FATAL: only ${stats.catches} catch clauses found (expected >300) — parser/dir problem.`);
  process.exit(2);
}

const byFile = new Map();
for (const f of findings) {
  if (!byFile.has(f.file)) byFile.set(f.file, []);
  byFile.get(f.file).push(f);
}

console.log('=== audit-silent-catch (W50) ===');
console.log(`files parsed      : ${stats.files}`);
console.log(`parse errors      : ${stats.parseErrors}`);
console.log(`catch clauses     : ${stats.catches}`);
console.log(`  EMPTY           : ${stats.empty}`);
console.log(`  SILENT          : ${stats.silent}`);
console.log(`  handled         : ${stats.catches - stats.empty - stats.silent}`);
console.log(`files with findings: ${byFile.size}`);
console.log('');
for (const [f, list] of [...byFile.entries()].sort()) {
  for (const x of list) console.log(`  ${x.kind.padEnd(6)} ${f}:${x.line}  in ${x.fn}()`);
}

// --- Ratchet mode -----------------------------------------------------------
// 4331 catch clauses exist and ~1600 of the EMPTY ones are legitimate probes
// (`try { require('sharp') } catch {}`). Fixing all of them in one edit is a
// regression risk with no launch value. The ratchet is the correct guard:
// the count may go DOWN freely, but it must never go UP.
const BASELINE_FILE = path.resolve(__dirname, '..', 'docs/audits/silent-catch-baseline.json');
const baselineArg = process.argv.find((a) => a.startsWith('--baseline='));
const writeBaseline = process.argv.includes('--write-baseline');
const total = findings.length;

if (writeBaseline) {
  fs.mkdirSync(path.dirname(BASELINE_FILE), { recursive: true });
  fs.writeFileSync(BASELINE_FILE, JSON.stringify({
    recordedAt: new Date().toISOString(),
    filesParsed: stats.files,
    catchClauses: stats.catches,
    empty: stats.empty,
    silent: stats.silent,
    total,
  }, null, 2) + '\n');
  console.log(`\nBaseline written: ${total} site(s) -> ${path.relative(ROOT, BASELINE_FILE)}`);
  process.exitCode = 0;
} else {
let baseline = null;
if (baselineArg) {
  baseline = Number(baselineArg.split('=')[1]);
} else {
  try {
    baseline = JSON.parse(fs.readFileSync(BASELINE_FILE, 'utf8')).total;
  } catch { baseline = null; }
}

if (baseline == null) {
  console.log('\nWARN: no baseline recorded — run with --write-baseline to establish one.');
  process.exitCode = findings.length ? 1 : 0;
} else if (total > baseline) {
  // Set the code and let the process drain. The report above can be 3,400+ lines
  // (120 KB): with process.exit(1) a reader that has not drained the pipe yet (a
  // busy CI worker) got exit 1 with the verdict line still unprinted — a red gate
  // whose reason nobody can read. Node docs, process.exit(): "the code _should_
  // set the process.exitCode and allow the process to exit naturally".
  console.log(`\nFAIL: swallowed catch count grew ${baseline} -> ${total} (+${total - baseline}).`);
  process.exitCode = 1;
} else {
  console.log(`\nPASS: ${total} site(s) <= baseline ${baseline}` +
    (total < baseline ? ` (improved by ${baseline - total} — consider --write-baseline)` : '') + '.');
}
}
