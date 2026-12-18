#!/usr/bin/env node
/**
 * audit-renderer-await-safety.js
 *
 * AST-based (acorn) audit: renderer-side `await window.YOY.*(...)` calls that are
 * NOT protected by a try/catch and do NOT chain `.catch()`.
 *
 * Why this is a launch-blocker class:
 *   Every `window.YOY.*` method is a thin `ipcRenderer.invoke()` wrapper. In
 *   Electron, when an `ipcMain.handle` callback throws, the invoke() promise
 *   REJECTS in the renderer. If the renderer awaits that promise with no
 *   try/catch and no `.catch()`, the rejection escapes the click/keydown handler
 *   and every line AFTER the await is skipped — typically the
 *   `btn.disabled = false` / `spinner.remove()` / `finally` reset. The promise is
 *   never handled, so the UI stays visually stuck ("saving..." forever) and the
 *   only trace is an unhandled rejection in devtools. The user retries, the
 *   handler runs again on top of unfinished state.
 *
 * What counts as SAFE (deliberately conservative — false negatives over noise):
 *   1. await inside the `block` of a TryStatement that has a handler or finalizer
 *      (the caller resets UI in catch/finally).
 *   2. `.catch(...)` / `.finally(...)` in the awaited chain.
 *   3. await inside a `try { ... } finally { ... }` (finalizer still runs).
 *
 * What is reported:
 *   unprotected awaited calls to the YOY bridge. These are CANDIDATES — a
 *   handler can be genuinely infallible (pure local read). Triage by hand; the
 *   audit is a ratchet, not a bug list.
 *
 * Usage:
 *   node scripts/audit-renderer-await-safety.js            # scan src/renderer
 *   node scripts/audit-renderer-await-safety.js --json      # machine readable
 *   node scripts/audit-renderer-await-safety.js --dir path  # custom root
 */

'use strict';

const fs = require('fs');
const path = require('path');
const acorn = require('acorn');

const BRIDGE_RE = /^(?:window\s*\.\s*)?YOY\s*\??\s*\./;
const SAFE_SUFFIX_RE = /\.(?:catch|finally)\s*\(/;

/** Recursively walk an ESTree AST, invoking visit(node, ancestors). */
function walk(node, ancestors, visit) {
  if (!node || typeof node.type !== 'string') return;
  visit(node, ancestors);
  const next = ancestors.concat(node);
  for (const key of Object.keys(node)) {
    if (key === 'type' || key === 'start' || key === 'end' || key === 'loc' || key === 'range') continue;
    const value = node[key];
    if (Array.isArray(value)) {
      for (const child of value) {
        if (child && typeof child.type === 'string') walk(child, next, visit);
      }
    } else if (value && typeof value.type === 'string') {
      walk(value, next, visit);
    }
  }
}

/**
 * Is this await/watch position covered by a try/catch/finally in an ancestor?
 * `ancestors` is the chain from Program down to (not including) the node.
 * We need to know, for every TryStatement ancestor, whether the current node
 * lives inside its `block` (not inside `handler`/`finalizer` — a throw from the
 * catch block is NOT protected, and a try with only a finalizer still runs it).
 */
function isTryProtected(ancestors) {
  for (let i = 0; i < ancestors.length; i++) {
    const a = ancestors[i];
    if (a.type !== 'TryStatement') continue;
    const child = ancestors[i + 1];
    if (!child) continue;
    // Directly inside the try block => a throw is caught (or finally runs).
    if (a.block && a.block === child) return true;
  }
  return false;
}

/** True when the awaited expression is `something.catch(...)` / `.finally(...)`. */
function chainHasCatch(callNode, src) {
  if (!callNode || callNode.type !== 'CallExpression') return false;
  const callee = callNode.callee;
  if (!callee || callee.type !== 'MemberExpression' || callee.computed) return false;
  const prop = callee.property && callee.property.name;
  return prop === 'catch' || prop === 'finally';
}

/** Source text of a callee, tolerant of optional chaining. */
function calleeText(callee, src) {
  if (!callee) return '';
  if (callee.type === 'MemberExpression' || callee.type === 'ChainExpression') {
    return src.slice(callee.start, callee.end);
  }
  return '';
}

/**
 * Analyse one source string.
 * @returns {{unsafe: Array<{line:number,column:number,channel:string,snippet:string}>, bridgeCalls:number, safe:number, totalCalls:number, parseError:string|null}}
 */
function auditSource(src, filename) {
  const unsafe = [];
  let parseError = null;
  let ast;
  try {
    ast = acorn.parse(src, {
      ecmaVersion: 'latest',
      sourceType: 'script',
      allowReturnOutsideFunction: true,
      allowAwaitOutsideFunction: true,
      allowHashBang: true,
      locations: true,
    });
  } catch (e) {
    return { unsafe, bridgeCalls: 0, safe: 0, totalCalls: 0, parseError: e.message, filename };
  }

  let bridgeCalls = 0;
  let safe = 0;
  let totalCalls = 0;

  walk(ast, [], (node, ancestors) => {
    if (node.type !== 'AwaitExpression') return;
    // FP-4: `await window.YOY?.x()` wraps the whole chain in a ChainExpression,
    // so a naive `argument.type === "CallExpression"` check misses every
    // optional-chained bridge call (verified against acorn output).
    let arg = node.argument;
    if (arg && arg.type === 'ChainExpression') arg = arg.expression;
    if (!arg || arg.type !== 'CallExpression') return;
    totalCalls++;

    const text = calleeText(arg.callee, src);
    if (!BRIDGE_RE.test(text)) return;
    bridgeCalls++;

    // Already handled with .catch()/.finally() anywhere in the awaited chain.
    if (SAFE_SUFFIX_RE.test(text) || chainHasCatch(arg, src)) {
      safe++;
      return;
    }
    // Still handing the promise to a .then(.., ..) with a rejection callback.
    const parent = ancestors[ancestors.length - 1];
    if (
      parent &&
      parent.type === 'MemberExpression' &&
      parent.object === node &&
      parent.property &&
      (parent.property.name === 'catch' || parent.property.name === 'finally')
    ) {
      safe++;
      return;
    }
    if (isTryProtected(ancestors)) {
      safe++;
      return;
    }

    const line = node.loc ? node.loc.start.line : 0;
    const column = node.loc ? node.loc.start.column : 0;
    const channel = text.replace(/^(?:window\s*\.\s*)?YOY\s*\??\s*\.\s*/, '');
    const lineText = src.split('\n')[line - 1] || '';
    unsafe.push({
      line,
      column,
      channel,
      snippet: lineText.trim().slice(0, 160),
    });
  });

  return { unsafe, bridgeCalls, safe, totalCalls, parseError, filename };
}

/** Walk a directory and audit every .js file. */
function auditTree(root) {
  const files = [];
  (function rec(dir) {
    let entries;
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const e of entries) {
      const full = path.join(dir, e.name);
      if (e.isDirectory()) {
        if (e.name === 'node_modules' || e.name.startsWith('.')) continue;
        rec(full);
      } else if (e.isFile() && e.name.endsWith('.js')) {
        files.push(full);
      }
    }
  })(root);

  const results = [];
  for (const f of files) {
    let src;
    try {
      src = fs.readFileSync(f, 'utf8');
    } catch {
      continue;
    }
    const r = auditSource(src, f);
    r.file = f;
    results.push(r);
  }
  return results;
}

function main() {
  const args = process.argv.slice(2);
  const json = args.includes('--json');
  const dirIdx = args.indexOf('--dir');
  const root = dirIdx >= 0 ? args[dirIdx + 1] : path.join(__dirname, '..', 'src', 'renderer');

  const results = auditTree(root);
  const withUnsafe = results.filter((r) => r.unsafe.length > 0);
  const totalUnsafe = results.reduce((n, r) => n + r.unsafe.length, 0);
  const totalBridge = results.reduce((n, r) => n + r.bridgeCalls, 0);
  const totalSafe = results.reduce((n, r) => n + r.safe, 0);
  const parseErrors = results.filter((r) => r.parseError);

  if (json) {
    console.log(JSON.stringify({
      root,
      filesScanned: results.length,
      parseErrors: parseErrors.length,
      bridgeCalls: totalBridge,
      safe: totalSafe,
      unsafe: totalUnsafe,
      findings: withUnsafe.map((r) => ({
        file: path.relative(path.join(__dirname, '..'), r.file),
        findings: r.unsafe,
      })),
    }, null, 2));
    return;
  }

  console.log(`[await-safety] scanned ${results.length} files in ${root}`);
  console.log(`[await-safety] parse errors: ${parseErrors.length}`);
  console.log(`[await-safety] YOY bridge calls: ${totalBridge} | protected: ${totalSafe} | UNPROTECTED: ${totalUnsafe} across ${withUnsafe.length} files`);
  if (parseErrors.length) {
    for (const r of parseErrors) console.log(`  ! parse: ${r.file} — ${r.parseError}`);
  }
  for (const r of withUnsafe.sort((a, b) => b.unsafe.length - a.unsafe.length)) {
    console.log(`\n${path.relative(path.join(__dirname, '..'), r.file)}  (${r.unsafe.length})`);
    for (const u of r.unsafe) console.log(`  ${u.line}:${u.column}  ${u.channel}  — ${u.snippet}`);
  }
}

module.exports = { auditSource, auditTree, isTryProtected, BRIDGE_RE };

if (require.main === module) main();
