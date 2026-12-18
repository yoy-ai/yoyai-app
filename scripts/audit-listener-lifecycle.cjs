#!/usr/bin/env node
/**
 * audit-listener-lifecycle.cjs
 *
 * AST-based (acorn) census for EVENT LISTENERS that can never be released.
 *
 * WHY THIS EXISTS — the structural blind spot of the two existing censuses:
 *   - scripts/audit-interval-leaks.js        catches discarded TIMER handles only.
 *   - scripts/audit-timer-async-callback.cjs catches async timer callbacks only.
 *   Neither sees `emitter.on(...)`. But that is exactly where the last six AME
 *   sweeps found their real defects (log-sink console tee, autosave quit band,
 *   nerve endpoints, gmail IMAP/REST sockets, cloudflare-tunnel). Every one of
 *   them had to be found by hand-grepping 1413 files — that manual step is the
 *   debt this script pays off.
 *
 * FALSE-POSITIVE CONTROL (the whole point — see the 186→N history in the ledger):
 *   A first draft that counted every `.on(` reported 186 files. Almost all were
 *   `res.on("data")` / `req.on("error")` on an http response: the emitter is
 *   created per request and dies with the response, so the listeners die too.
 *   Reporting those makes the script a false-positive machine and nobody reads
 *   it (the documented failure mode of audit-interval-leaks.js v1).
 *
 *   So a finding requires listeners on a holder that OUTLIVES the call:
 *     - process/Electron singletons: app, ipcMain, ipcRenderer, process, global
 *     - instance state: `this`, or any `_field` receiver
 *     - module-level services by naming convention (bus | manager | scheduler |
 *       server | emitter | broker | hub | pool | registry | client | connection
 *       | store | queue | worker | agent | window | supervisor | session)
 *     - `ctx.*` (factory DI — the band modules)
 *   Everything else (res, req, child, proc, sock, ws, stream, stdout, ...) is
 *   treated as ephemeral and skipped.
 *
 * WHAT COUNTS AS A FINDING (Class B):
 *   >= 2 listeners on long-lived emitters, AND
 *   0 removal primitives (`removeListener` / `.off(` / `removeAllListeners`), AND
 *   0 install-once guard identifiers (`_teed`, `_registered`, `_installed`,
 *      `_wired`, `_disposed`, `dispose`, `teardown`, `shutdown`).
 *
 *   With zero removal primitives, ANY repeat entry into the registering path
 *   stacks a listener permanently; with no install-once guard nothing prevents
 *   that repeat entry. Those are the two halves of the settle-once /
 *   install-once contract used by every W1109-W1110 fix.
 *
 *   A single app-lifetime listener with a single registration site
 *   (`app.on("activate")`) is NOT reported — one site cannot stack.
 *
 * NOT DETECTED (documented, deliberate — this is a LOWER BOUND):
 *   - Listeners added through a helper indirection (`this._watch(x)`).
 *   - Whether a genuine one-listener leak exists (per-request emitter with a
 *     single `.on`) — precision over recall for a census people must trust.
 *
 * Usage:
 *   node scripts/audit-listener-lifecycle.cjs            # human report
 *   node scripts/audit-listener-lifecycle.cjs --json     # machine report
 *   node scripts/audit-listener-lifecycle.cjs --baseline # count only (ratchet)
 *
 * Exit code: 0 for a census run (not a gate); 2 if acorn is missing.
 * The pin test src/tests/unit/w1110-listener-lifecycle-census.test.js gates.
 */

'use strict';

const fs = require('node:fs');
const path = require('node:path');

/**
 * acorn is a devDependency — resolve it from the repo root even when this
 * script runs from a linked worktree (git worktrees do not share node_modules,
 * which silently broke the first run of this census).
 */
function resolveAcorn() {
  const candidates = [
    'acorn',
    path.join(__dirname, '..', 'node_modules', 'acorn'),
    path.join(process.cwd(), 'node_modules', 'acorn'),
  ];
  for (const candidate of candidates) {
    try {
      return require(candidate);
    } catch { /* try next */ }
  }
  console.error('[audit-listener-lifecycle] acorn not found — run `npm install` at the repo root.');
  process.exit(2);
}

const acorn = resolveAcorn();

const ROOT = path.resolve(__dirname, '..', 'src');
const SKIP_DIRS = new Set(['tests', 'node_modules', '.git', 'dist', 'build', 'coverage']);

const REGISTER_METHODS = new Set(['on', 'once', 'addListener', 'prependListener', 'prependOnceListener']);
const REMOVE_METHODS = new Set(['removeListener', 'off', 'removeAllListeners']);
const GUARD_TOKENS = [
  '_teed', '_registered', '_installed', '_wired', '_disposed',
  'dispose', 'teardown', 'shutdown', 'installOnce', '_installedOnce',
];

const SINGLETON_ROOTS = new Set([
  'app', 'ipcMain', 'ipcRenderer', 'process', 'global', 'globalThis',
]);
const LONG_LIVED_NAME = /(bus|manager|scheduler|server|emitter|broker|hub|pool|registry|client|connection|conn|store|queue|worker|agent|window|supervisor|session)/i;

function walk(dir, out = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.isDirectory()) {
      if (SKIP_DIRS.has(entry.name)) continue;
      walk(path.join(dir, entry.name), out);
    } else if (/\.(cjs|js)$/.test(entry.name)) {
      out.push(path.join(dir, entry.name));
    }
  }
  return out;
}

/** Minimal recursive walk — we only need CallExpression/MemberExpression/Identifier. */
function visit(node, fn) {
  if (!node || typeof node.type !== 'string') return;
  fn(node);
  for (const key of Object.keys(node)) {
    if (key === 'type' || key === 'start' || key === 'end') continue;
    const value = node[key];
    if (Array.isArray(value)) {
      for (const child of value) if (child && typeof child.type === 'string') visit(child, fn);
    } else if (value && typeof value.type === 'string') {
      visit(value, fn);
    }
  }
}

/** Flatten `a.b.c` / `this._srv` / `ctx.app` into { base, label }. */
function receiverShape(node) {
  if (!node) return null;
  if (node.type === 'Identifier') return { base: node.name, label: node.name, dotted: node.name, onThis: false };
  if (node.type === 'ThisExpression') return { base: 'this', label: 'this', dotted: 'this', onThis: true };
  if (node.type === 'MemberExpression') {
    const left = receiverShape(node.object);
    if (!left) return null;
    const prop = node.property && (node.property.name || node.property.value);
    return {
      base: left.base,
      label: prop ? `${left.label}.${prop}` : left.label,
      dotted: prop ? `${left.dotted}.${prop}` : left.dotted,
      onThis: left.onThis || left.base === 'this',
    };
  }
  return null;
}

/**
 * Long-lived = the emitter survives the call that registered the listener.
 * See the FALSE-POSITIVE CONTROL block in the header for the reasoning.
 */
function isLongLived(shape) {
  if (!shape) return false;
  if (SINGLETON_ROOTS.has(shape.base)) return true;
  if (shape.onThis || shape.base === 'this') return true;
  if (shape.base === 'ctx') return true;
  if (shape.base.startsWith('_')) return true;
  if (LONG_LIVED_NAME.test(shape.base)) return true;
  const lastSegment = shape.dotted.split('.').pop() || '';
  if (lastSegment.startsWith('_')) return true;
  return LONG_LIVED_NAME.test(lastSegment);
}

function scanFile(file) {
  const src = fs.readFileSync(file, 'utf8');
  let ast = null;
  for (const sourceType of ['script', 'module']) {
    try {
      ast = acorn.parse(src, { ecmaVersion: 'latest', sourceType, allowHashBang: true });
      break;
    } catch { /* try next */ }
  }
  if (!ast) {
    return { file, parseError: true, registrations: [], longRegistrations: [], removals: 0, guarded: false };
  }

  const registrations = [];
  let removals = 0;

  visit(ast, (node) => {
    if (node.type !== 'CallExpression') return;
    const callee = node.callee;
    if (!callee || callee.type !== 'MemberExpression' || callee.computed) return;
    const method = callee.property && callee.property.name;
    if (!method) return;
    if (REMOVE_METHODS.has(method)) {
      removals += 1;
      return;
    }
    if (!REGISTER_METHODS.has(method)) return;
    const eventArg = node.arguments && node.arguments[0];
    const event = eventArg && eventArg.type === 'Literal' ? String(eventArg.value) : '<dynamic>';
    const shape = receiverShape(callee.object);
    registrations.push({
      line: src.slice(0, node.start).split('\n').length,
      emitter: shape ? shape.dotted : '?',
      longLived: isLongLived(shape),
      method,
      event,
    });
  });

  const guarded = GUARD_TOKENS.some((token) => {
    const re = new RegExp(`\\b${token}\\b`);
    return src
      .split('\n')
      .filter((l) => !/^\s*(\/\/|\*|\/\*)/.test(l))
      .some((l) => re.test(l));
  });

  return {
    file,
    parseError: false,
    registrations,
    longRegistrations: registrations.filter((r) => r.longLived),
    removals,
    guarded,
  };
}

function main() {
  const argv = process.argv.slice(2);
  const json = argv.includes('--json');
  const baseline = argv.includes('--baseline');

  const files = walk(ROOT).sort();
  const results = files.map(scanFile);
  const parseErrors = results.filter((r) => r.parseError);
  const repoRoot = path.resolve(ROOT, '..');
  const rel = (f) => path.relative(repoRoot, f);

  const withLong = results.filter((r) => !r.parseError && r.longRegistrations.length > 0);

  const findings = withLong
    .filter((r) => r.longRegistrations.length >= 2 && r.removals === 0 && !r.guarded)
    .map((r) => {
      const emitters = [...new Set(r.longRegistrations.map((x) => x.emitter))];
      return {
        file: rel(r.file),
        listeners: r.longRegistrations.length,
        removals: r.removals,
        guarded: r.guarded,
        emitters,
        lines: r.longRegistrations.map((x) => x.line),
        sample: r.longRegistrations.slice(0, 4).map((x) => `${x.emitter}.${x.method}("${x.event}")`),
      };
    })
    .sort((a, b) => b.listeners - a.listeners || a.file.localeCompare(b.file));

  const payload = {
    scanned: files.length,
    parseErrors: parseErrors.map((r) => rel(r.file)),
    registrationsTotal: results.reduce((n, r) => n + (r.parseError ? 0 : r.registrations.length), 0),
    longLivedTotal: results.reduce((n, r) => n + (r.parseError ? 0 : r.longRegistrations.length), 0),
    filesWithLongListeners: withLong.length,
    filesWithRemoval: withLong.filter((r) => r.removals > 0).length,
    filesGuarded: withLong.filter((r) => r.removals === 0 && r.guarded).length,
    findingsCount: findings.length,
    findings,
  };

  if (baseline) {
    process.stdout.write(String(findings.length));
    return;
  }

  if (json) {
    process.stdout.write(`${JSON.stringify(payload, null, 2)}\n`);
    return;
  }

  console.log(`Scanned ${payload.scanned} files under src/ (${payload.parseErrors.length} parse error(s))`);
  console.log(`Listener registrations: ${payload.registrationsTotal} total, ${payload.longLivedTotal} on long-lived emitters`);
  console.log(`Files with long-lived listeners: ${payload.filesWithLongListeners}`);
  console.log(`  has removal primitive : ${payload.filesWithRemoval}`);
  console.log(`  install-once guarded  : ${payload.filesGuarded}`);
  console.log(`  Class B findings      : ${payload.findingsCount}`);
  console.log('');
  for (const f of findings) {
    console.log(`${f.file}  [${f.listeners} long-lived listeners, 0 removal, no guard]`);
    console.log(`  emitters: ${f.emitters.join(', ')}  lines: ${f.lines.join(',')}`);
    console.log(`  ${f.sample.join(' · ')}`);
  }
}

main();
