#!/usr/bin/env node
/**
 * audit-fetch-timeout.cjs — TODO #8 pass: outbound fetch() timeout coverage.
 *
 * WHY: an outbound fetch with no abort/timeout does not throw on a dead peer —
 * the TCP connection just sits there, so the awaiting caller hangs FOREVER with
 * no error, no toast, no error row (same silent-death family as the ghost-tool
 * and unbound-callee classes already guarded). It is invisible to try/catch.
 *
 * WHY AST (not grep): a first regex/brace pass on this repo produced 66 hits of
 * which most were false positives — `signal:` sat inside the same object literal
 * (tts.js:646), was passed as a shorthand param (`fetch(u,{signal})`), or was
 * injected by a wrapper (`_withTimeoutSignal(init)`, `_fetch()` with
 * AbortSignal.timeout(20000)). Only an AST gives the true enclosing function.
 *
 * GUARDED = the text of the enclosing function (or the nearest enclosing
 * function that actually contains the call, walking up) matches
 * signal|AbortSignal|abort|withTimeout|Promise.race|timeout (case-insensitive).
 * Scanning the whole enclosing FUNCTION (not just the call) is deliberate: that
 * is how this codebase does it (`const controller = new AbortController()` set
 * up above the call, `Promise.race([...])` wrapper). It is permissive on
 * purpose — a ratchet, not a proof.
 *
 * Usage: node scripts/audit-fetch-timeout.cjs [--json]
 */
const fs = require('fs');
const path = require('path');
const espree = require('espree');

const ROOT = path.resolve(__dirname, '..');
const SCAN_ROOTS = ['src'];
const SKIP_DIRS = new Set(['node_modules', '.git', 'dist', 'build', 'backups', 'tests', '__tests__']);
const TIMEOUT_RE = /signal|AbortSignal|abort|withTimeout|Promise\.race|timeout/i;

function walk(dir, out = []) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    if (e.name.startsWith('.')) continue;
    const p = path.join(dir, e.name);
    if (e.isDirectory()) {
      if (SKIP_DIRS.has(e.name)) continue;
      walk(p, out);
    } else if (e.name.endsWith('.js')) out.push(p);
  }
  return out;
}

function parse(src, file) {
  try {
    return espree.parse(src, {
      ecmaVersion: 'latest',
      sourceType: 'module',
      ecmaFeatures: { jsx: false },
    });
  } catch (_) {
    try {
      return espree.parse(src, { ecmaVersion: 'latest', sourceType: 'script', allowReturnOutsideFunction: true });
    } catch (e2) {
      return { __error: String(e2 && e2.message || e2), file };
    }
  }
}

function forEachNode(node, cb) {
  if (!node || typeof node !== 'object') return;
  if (typeof node.type === 'string') cb(node);
  for (const k of Object.keys(node)) {
    if (k === 'parent') continue;
    const v = node[k];
    if (Array.isArray(v)) v.forEach((c) => forEachNode(c, cb));
    else if (v && typeof v === 'object' && typeof v.type === 'string') forEachNode(v, cb);
  }
}

const FUNC_TYPES = new Set(['FunctionDeclaration', 'FunctionExpression', 'ArrowFunctionExpression']);

function analyze() {
  const files = [];
  for (const r of SCAN_ROOTS) {
    const abs = path.join(ROOT, r);
    if (fs.existsSync(abs)) walk(abs, files);
  }

  const sites = [];

  const memberSites = [];
  const parseErrors = [];
  const totals = { plain: 0, guardedPlain: 0 };
  let parsed = 0;

  for (const file of files) {
    const src = fs.readFileSync(file, 'utf8');
    const ast = parse(src, file);
    if (ast.__error) { parseErrors.push({ file: path.relative(ROOT, file), error: ast.__error }); continue; }
    parsed++;

    // attach parent pointers so we can walk up to the enclosing function
    forEachNode(ast, (n) => { /* noop: parents set below */ });
    (function setParents(node, parent) {
      if (!node || typeof node !== 'object') return;
      if (typeof node.type === 'string') Object.defineProperty(node, 'parent', { value: parent, enumerable: false, configurable: true });
      for (const k of Object.keys(node)) {
        if (k === 'parent') continue;
        const v = node[k];
        if (Array.isArray(v)) v.forEach((c) => setParents(c, node));
        else if (v && typeof v === 'object' && typeof v.type === 'string') setParents(v, node);
      }
    })(ast, null);

    forEachNode(ast, (node) => {
      if (node.type !== 'CallExpression') return;
      const c = node.callee;
      const isPlainFetch = c.type === 'Identifier' && c.name === 'fetch';
      const isMemberFetch = c.type === 'MemberExpression' && !c.computed && c.property && c.property.name === 'fetch';
      if (!isPlainFetch && !isMemberFetch) return; // only fetch() calls

      // find enclosing function; default arg object counts as text near the call
      let fn = node.parent;
      while (fn && !FUNC_TYPES.has(fn.type)) fn = fn.parent;
      const fnText = fn ? src.slice(fn.start, fn.end) : src.slice(Math.max(0, node.start - 2000), node.start + 2000);
      const callText = src.slice(node.start, node.end);

      // member .fetch() inside a helper/wrapper: attribute timeout to the wrapper by
      // ALSO accepting a guarded `.fetch` definition elsewhere is out of scope — we
      // report it and let a human classify (kept as `member: true`).
      const guarded = TIMEOUT_RE.test(fnText) || TIMEOUT_RE.test(callText);
      if (isPlainFetch) { totals.plain++; if (guarded) totals.guardedPlain++; }
      if (!guarded) {
        const rel = path.relative(ROOT, file);
        const line = src.slice(0, node.start).split('\n').length;
        const rec = { file: rel, line, member: isMemberFetch, callee: isMemberFetch ? 'x.fetch' : 'fetch', snippet: callText.replace(/\s+/g, ' ').slice(0, 110) };
        // 2026-11-10 AME: a member call `obj.fetch()` is NOT a global fetch with a
        // dropped timeout — the timeout contract belongs to obj (imapflow client,
        // the urltomarkdown reader, an SDK client). The caller cannot be judged
        // unguarded from text alone, so these go to their own informational bucket
        // instead of the unguarded headline. Signal is kept, noise floor drops to 0.
        if (isMemberFetch) memberSites.push(rec);
        else sites.push(rec);
      }
    });
  }

  const plain = sites.filter((s) => !s.member);
  return {
    filesScanned: files.length,
    parsed,
    parseErrors,
    totalPlainFetch: totals.plain,
    guardedPlainFetch: totals.guardedPlain,
    unguardedTotal: sites.length,
    unguardedPlain: plain.length,
    memberSites,
    sites,
  };
}

if (require.main === module) {
  const r = analyze();
  if (process.argv.includes('--json')) {
    console.log(JSON.stringify(r, null, 2));
  } else {
    console.log(`files=${r.filesScanned} parsed=${r.parsed} parseErrors=${r.parseErrors.length}`);
    console.log(`plain fetch() sites: ${r.totalPlainFetch} (guarded ${r.guardedPlainFetch})`);
    console.log(`UNGUARDED fetch call sites: ${r.unguardedTotal} (plain fetch(): ${r.unguardedPlain})`);
    for (const s of r.sites) console.log(`  ${s.file}:${s.line}  ${s.callee}  ${s.snippet}`);
    if (r.memberSites && r.memberSites.length) {
      console.log(`member .fetch() sites (timeout owned by callee — informational only): ${r.memberSites.length}`);
      for (const s of r.memberSites) console.log(`  ${s.file}:${s.line}  ${s.callee}  ${s.snippet}`);
    }
    if (r.parseErrors.length) for (const p of r.parseErrors) console.log(`  ! parse ${p.file}: ${p.error}`);
  }
}

module.exports = { analyze };
