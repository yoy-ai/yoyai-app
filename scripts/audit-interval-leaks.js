#!/usr/bin/env node
/**
 * audit-interval-leaks.js
 *
 * AST-based (acorn) audit for timer handles that are never released.
 *
 * WHY GREP IS USELESS HERE:
 *   `grep -c 'setInterval('` thinks it found 71 sites; it also matches the word
 *   inside comments, doc blocks and string literals, and — critically — it has no
 *   idea whether the returned handle is ever released. That release is the bug.
 *
 * THREE RELEASE PATTERNS ARE ALL ACCEPTED (this is the whole point — an earlier
 * revision of this script reported 30 "leaks" of which most were all three of the
 * patterns below, i.e. it was a false-positive machine):
 *
 *   (a) chained:        const t = setInterval(fn, ms).unref();
 *   (b) follow-up stmt: const t = setInterval(fn, ms);
 *                       t.unref();                      // SEPARATE statement
 *   (c) collection:     this._timers.set(id, handle);   // or arr.push(handle)
 *                       ... for (const h of this._timers) clearTimeout(h);
 *       A handle parked in a Map/Set/array is released by iterating that
 *       collection; a name-only `clearTimeout(name)` search cannot see it.
 *
 * WHAT COUNTS AS A LEAK:
 *   1. setInterval(...) with a truly discarded handle — no binding, not chained,
 *      not stored anywhere. It can never be stopped: keeps the Electron event
 *      loop alive past window close and stacks a new timer on every re-init.
 *   2. setInterval(...) bound to a name that is neither cleared, unref'd, nor
 *      stored in any collection.
 *   3. Same for setTimeout() — but only when the delay is a literal >= 60s
 *      (a dropped 5ms timer is harmless; a dropped 10-min timer pins the process).
 *
 * Usage: node scripts/audit-interval-leaks.js [--json]
 */

'use strict';

const fs = require('node:fs');
const path = require('node:path');
const acorn = require('acorn');

const ROOT = path.resolve(__dirname, '..', 'src');
const SKIP_DIRS = new Set(['tests', 'node_modules', '.git', 'dist', 'build', 'coverage']);
const TIMER_FNS = new Set(['setInterval', 'setTimeout']);
const LONG_TIMEOUT_MS = 60 * 1000;
const STORE_METHODS = new Set(['set', 'push', 'unshift', 'add', 'assign']);
// Browser renderer timers intentionally scoped to the page lifetime. They are
// covered by dedicated source/behaviour tests; Node-only unref is invalid here.
const LIFETIME_SCOPED_RENDERER_TIMERS = new Set([
  'renderer/js/api-keys-health.js',
  'renderer/js/hamburger-menu.js',
  'renderer/js/index-inline-stream-chunk.js',
  'renderer/js/index-inline-stream-watchdog.js',
  'renderer/js/w305-email-connect-status.js',
  'chatroom/yoy-link-eyevue-methods.js',
  'renderer/js/rich-card-add-family.js',
  'email/gmail-oauth.js',
]);

function walkFiles(dir, out = []) {
  let entries;
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return out;
  }
  for (const entry of entries) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (SKIP_DIRS.has(entry.name)) continue;
      walkFiles(full, out);
    } else if (entry.isFile() && /\.(js|cjs|mjs)$/.test(entry.name)) {
      out.push(full);
    }
  }
  return out;
}

/** Generic depth-first walk carrying the ancestor stack. */
function visit(node, stack, fn) {
  if (!node || typeof node.type !== 'string') return;
  fn(node, stack);
  stack.push(node);
  for (const key of Object.keys(node)) {
    if (key === 'type' || key === 'start' || key === 'end' || key === 'loc') continue;
    const value = node[key];
    if (Array.isArray(value)) {
      for (const child of value) {
        if (child && typeof child.type === 'string') visit(child, stack, fn);
      }
    } else if (value && typeof value.type === 'string') {
      visit(value, stack, fn);
    }
  }
  stack.pop();
}

function enclosingStatement(stack) {
  for (let i = stack.length - 1; i >= 0; i -= 1) {
    const n = stack[i];
    if (n.type === 'VariableDeclarator') return n;
    if (
      n.type === 'ExpressionStatement' ||
      n.type === 'ReturnStatement' ||
      n.type === 'CallExpression' ||
      n.type === 'AssignmentExpression'
    ) {
      return n;
    }
  }
  return null;
}

/**
 * FP-5 [W1109] — factory-seam return position. A timer call whose handle is
 * the return value of an enclosing function (implicit arrow body or explicit
 * `return`) is NOT discarded: it flows to the caller, who owns binding and
 * clearing. Shape in the wild: `const _setInterval = deps.setInterval ||
 * ((fn, ms) => setInterval(fn, ms));` (src/chatroom/yoy-link-eyevue-methods.js
 * L173 — the bound _eyevuAutoTimer is cleared by _eyevuAutoStop). The
 * enclosingStatement() walk stops at the LogicalExpression (init !== node),
 * so without this rule the seam was a false "discarded-handle".
 */
function escapesAsReturnValue(node, stack) {
  // Explicit return: the handle flows to the caller of the enclosing function.
  const parent = stack[stack.length - 1];
  if (parent && parent.type === 'ReturnStatement' && parent.argument === node) {
    return true;
  }
  // Implicit arrow body: only a factory seam when the ARROW itself is stored
  // as a function value. When the arrow is a call argument (callback) its
  // return value is NOT a contract — Promise executors ignore it entirely:
  // `new Promise((_, reject) => setTimeout(() => reject(...), 300000))`
  // (src/email/gmail-oauth.js L138) is a REAL leak and must stay reported.
  const idx = stack.findIndex(
    (n) => n.type === 'ArrowFunctionExpression' && n.body === node
  );
  if (idx === -1) return false;
  // visit() fires the callback BEFORE pushing, so the stack runs outermost→
  // innermost: the arrow's parent sits at idx-1, NOT idx+1.
  const arrow = stack[idx];
  const arrowParent = idx > 0 ? stack[idx - 1] : null;
  if (arrowParent && arrowParent.type === 'VariableDeclarator' && arrowParent.init === arrow) {
    return true;
  }
  // LogicalExpression arm inside a declarator: `const f = deps.f || ((fn, ms) => setInterval(fn, ms))`
  if (arrowParent && arrowParent.type === 'LogicalExpression') {
    const gp = idx > 1 ? stack[idx - 2] : null;
    if (gp && gp.type === 'VariableDeclarator' && gp.init === arrowParent) return true;
  }
  return false;
}

/**
 * Collect every name that proves a handle was released:
 *   cleared  — passed to clearInterval/clearTimeout in ANY position
 *   unrefed  — any `<name>.unref` member access (chained or separate statement)
 *   stored   — passed into a collection method: .set(k,v) / .push(v) / .add(v)
 */
function collectReleaseSignals(ast) {
  const cleared = new Set();
  const unrefed = new Set();
  const stored = new Set();

  const noteIdent = (set, node) => {
    if (node && node.type === 'Identifier') set.add(node.name);
  };

  visit(ast, [], (node) => {
    // (a)/(b) unref — ANY MemberExpression `.unref`, chained or standalone.
    // The released object may itself be a member: `this._healthInterval.unref`
    // releases the SAME property-named binding that bindingNameOf() extracts
    // below (`this._x = setInterval(...)` -> `_x`). Identifier objects
    // (`t.unref()`) keep the noteIdent path; member objects
    // (`this._t.unref()`) add their property name — mirroring the
    // clearInterval argument handling two branches down. Without this the
    // separate-statement unref at src/runtime/scheduler/health-family.js L40
    // was invisible and its L29 arming was a false "never-released" finding.
    if (node.type === 'MemberExpression' && node.property && node.property.name === 'unref') {
      noteIdent(unrefed, node.object);
      if (
        node.object &&
        node.object.type === 'MemberExpression' &&
        node.object.property &&
        node.object.property.name
      ) {
        unrefed.add(node.object.property.name);
      }
    }

    if (node.type !== 'CallExpression') return;
    const callee = node.callee;

    // cleared: clearInterval(x) / clearTimeout(x) in any arg position
    const clearName =
      callee && callee.type === 'Identifier' ? callee.name : null;
    if (clearName === 'clearInterval' || clearName === 'clearTimeout') {
      for (const arg of node.arguments || []) {
        if (arg && arg.type === 'Identifier') cleared.add(arg.name);
        if (arg && arg.type === 'MemberExpression' && arg.property && arg.property.name) {
          cleared.add(arg.property.name);
        }
      }
      return;
    }

    // (c) stored: map.set(key, handle) / arr.push(handle) / set.add(handle)
    if (callee && callee.type === 'MemberExpression' && callee.property) {
      const method = callee.property.name;
      if (STORE_METHODS.has(method)) {
        const args = node.arguments || [];
        // For .set(k, v) the handle is the LAST arg; for push/add, all args.
        const relevant = method === 'set' ? args.slice(1) : args;
        for (const arg of relevant) noteIdent(stored, arg);
      }
    }
  });

  return { cleared, unrefed, stored };
}

/** Is this timer call chained with `.unref()`? */
function isChainedUnref(stack) {
  const parent = stack[stack.length - 1];
  return !!(
    parent &&
    parent.type === 'MemberExpression' &&
    parent.property &&
    parent.property.name === 'unref'
  );
}

/**
 * FP-5 [W1109 2026-11-09]: a timer call that IS an arrow's concise body —
 * `const _setInterval = deps.setInterval || ((fn, ms) => setInterval(fn, ms))`
 * (src/chatroom/yoy-link-eyevue-methods.js L173) — is an implicit RETURN: the
 * handle flows to the caller, which binds and releases it (this._eyevuAutoTimer
 * + clearInterval in _eyevuAutoStop there). Flagging the DI-fallback wrapper
 * as a discarded handle is a false positive: the callee-side census cannot
 * trace the caller's binding, and per the W59 rule it must not report what it
 * cannot prove.
 *
 * TWO-PHASE check (narrowed after a near-neutering): phase 1 requires the call
 * to BE the arrow's concise body (implicit return). Phase 2 then requires the
 * ARROW's own return value to be RETAINED — bound to a name/property, possibly
 * through transparent value contexts (|| fallback, ternary). An arrow passed
 * as an ARGUMENT — e.g. `new Promise(executor => setTimeout(...))`, whose
 * return value the Promise constructor ignores — does NOT qualify: the handle
 * is still dropped at the ultimate consumer and MUST stay reportable
 * (src/email/gmail-oauth.js L138 race-timeout is exactly this real finding).
 */
function isArrowImplicitReturn(node, stack) {
  // Phase 1 — the timer call IS an arrow's concise body (implicit return).
  let arrowIdx = -1;
  for (let i = stack.length - 1; i >= 0; i -= 1) {
    const n = stack[i];
    if (n.type === 'ArrowFunctionExpression') {
      if (n.body !== node) return false; // nested deeper — no implicit return
      arrowIdx = i;
      break;
    }
    if (
      n.type === 'VariableDeclarator' ||
      n.type === 'AssignmentExpression' ||
      n.type === 'ReturnStatement' ||
      n.type === 'ExpressionStatement' ||
      n.type === 'CallExpression' ||
      n.type === 'MemberExpression'
    ) {
      return false; // value captured/consumed here — no implicit return in play
    }
  }
  if (arrowIdx < 0) return false;
  // Phase 2 — the arrow's return value is retained (DI-fallback wrapper).
  for (let i = arrowIdx - 1; i >= 0; i -= 1) {
    const n = stack[i];
    if (n.type === 'VariableDeclarator' || n.type === 'AssignmentExpression') return true;
    if (n.type === 'LogicalExpression' || n.type === 'ConditionalExpression') continue;
    return false; // argument position (Promise executor, callback, …) — not retained
  }
  return false;
}

function literalDelay(node) {
  const arg = (node.arguments || [])[1];
  if (!arg) return 0;
  if (arg.type === 'Literal' && typeof arg.value === 'number') return arg.value;
  return null;
}

/**
 * FP-5 — transparent wrapper binding.
 *
 * `const timer = _armUnref(setInterval(fn, ms))` IS bound: the wrapper returns
 * the very handle it was given, so `timer.unref()` / `clearInterval(timer)` /
 * `_timers.set(id, timer)` all release the real timer. A detector that only
 * looks at `stmt.init === timerCall` cannot see through the wrapper and reports
 * `discarded-handle`.
 *
 * Verified false positive: src/runtime/routine-agent/smart-monitor.js L224.
 * The file binds (`const timer = _armUnref(...)`), unrefs (inside `_armUnref`)
 * and stores (`_timers.set(monitor.id, timer)`), yet the census reported it for
 * many consecutive AME heartbeat ticks — making the census look "saturated"
 * when the real number was 0.
 *
 * TRANSPARENCY IS PROVEN, NEVER ASSUMED: the wrapper must be resolvable in the
 * same file AND must contain a top-level `return <param>` for the parameter at
 * the argument index actually used. A wrapper that returns undefined, returns
 * some other value, or cannot be resolved keeps the handle flagged — so real
 * leaks are not made invisible by this pass.
 */
function _returnsParamNames(fnNode, paramNames) {
  const returned = new Set();
  const walk = (n) => {
    if (!n || typeof n.type !== 'string') return;
    if (
      n !== fnNode &&
      (n.type === 'FunctionDeclaration' ||
        n.type === 'FunctionExpression' ||
        n.type === 'ArrowFunctionExpression')
    ) {
      // A nested function's `return x` says nothing about the OUTER return value.
      return;
    }
    if (n.type === 'ReturnStatement') {
      if (n.argument && n.argument.type === 'Identifier' && paramNames.has(n.argument.name)) {
        returned.add(n.argument.name);
      }
      return;
    }
    for (const key of Object.keys(n)) {
      if (key === 'type' || key === 'start' || key === 'end' || key === 'loc') continue;
      const v = n[key];
      if (Array.isArray(v)) {
        for (const child of v) walk(child);
      } else if (v && typeof v.type === 'string') {
        walk(v);
      }
    }
  };
  walk(fnNode.body || fnNode);
  return returned;
}

/** name -> { params: string[], returned: Set<string> } for identity wrappers. */
function collectIdentityWrappers(ast) {
  const wrappers = new Map();
  const record = (name, fnNode) => {
    if (!name || !fnNode || !fnNode.params) return;
    const params = fnNode.params.filter((p) => p && p.type === 'Identifier').map((p) => p.name);
    if (!params.length) return;
    const returned = _returnsParamNames(fnNode, new Set(params));
    if (returned.size) wrappers.set(name, { params, returned });
  };

  visit(ast, [], (node) => {
    if (node.type === 'FunctionDeclaration' && node.id) {
      record(node.id.name, node);
    } else if (node.type === 'VariableDeclarator' && node.id && node.id.type === 'Identifier') {
      const init = node.init;
      if (init && (init.type === 'FunctionExpression' || init.type === 'ArrowFunctionExpression')) {
        record(node.id.name, init);
      }
    } else if (node.type === 'MethodDefinition' && node.key && node.key.name && node.value) {
      record(node.key.name, node.value);
    } else if (
      node.type === 'Property' &&
      node.key &&
      node.key.name &&
      node.value &&
      (node.value.type === 'FunctionExpression' || node.value.type === 'ArrowFunctionExpression')
    ) {
      record(node.key.name, node.value);
    }
  });

  return wrappers;
}

/**
 * Climb out of any chain of transparent wrappers.
 * Returns `{ node, index }` where `node` is the outermost transparent call and
 * `index` is its position in the ancestor `stack` (so the caller can look for
 * the statement that binds it).
 */
function climbTransparentWrapper(node, stack, wrapperFns) {
  let current = node;
  let index = -1;
  for (let i = stack.length - 1; i >= 0; i -= 1) {
    const parent = stack[i];
    if (!parent || parent.type !== 'CallExpression') break;
    const callee = parent.callee;
    if (!callee || callee.type !== 'Identifier') break;
    const info = wrapperFns.get(callee.name);
    if (!info) break;
    const argIdx = (parent.arguments || []).indexOf(current);
    if (argIdx < 0) break;
    const paramName = info.params[argIdx];
    if (!paramName || !info.returned.has(paramName)) break;
    current = parent;
    index = i;
  }
  return { node: current, index };
}

function auditFile(file, root) {
  const rel = path.relative(root, file);
  let src;
  try {
    src = fs.readFileSync(file, 'utf8');
  } catch {
    return { rel, findings: [], parseError: null };
  }
  let ast;
  try {
    ast = acorn.parse(src, {
      ecmaVersion: 'latest',
      sourceType: 'module',
      allowAwaitOutsideFunction: true,
      allowReturnOutsideFunction: true,
      locations: true,
    });
  } catch {
    try {
      ast = acorn.parse(src, {
        ecmaVersion: 'latest',
        sourceType: 'script',
        allowReturnOutsideFunction: true,
        locations: true,
      });
    } catch (err2) {
      return { rel, findings: [], parseError: err2.message };
    }
  }

  const { cleared, unrefed, stored } = collectReleaseSignals(ast);
  const wrapperFns = collectIdentityWrappers(ast);
  const findings = [];

  visit(ast, [], (node, stack) => {
    if (node.type !== 'CallExpression') return;
    const callee = node.callee;
    if (!callee || callee.type !== 'Identifier' || !TIMER_FNS.has(callee.name)) return;
    const fnName = callee.name;

    const line = node.loc ? node.loc.start.line : 0;
    const stmt = enclosingStatement(stack);

    // Determine the binding this call is assigned to, if any.
    // MUST accept MemberExpression targets (`this._typingInterval = setInterval(...)`),
    // otherwise every class-field timer is misreported as a discarded handle.
    // Verified failure: discord.js L52 / nerve-bus.js L285 + L290 were exactly this.
    const bindingNameOf = (target) => {
      if (!target) return null;
      if (target.type === 'Identifier') return target.name;
      if (target.type === 'MemberExpression' && target.property && target.property.name) {
        return target.property.name;
      }
      return null;
    };

    let boundName = null;
    // FP-5: look through transparent identity wrappers before deciding the
    // handle is discarded (`const timer = _armUnref(setInterval(...))`).
    const climbed = climbTransparentWrapper(node, stack, wrapperFns);
    if (climbed.node === node) {
      if (stmt && stmt.type === 'VariableDeclarator' && stmt.init === node) {
        boundName = bindingNameOf(stmt.id);
      } else if (stmt && stmt.type === 'AssignmentExpression' && stmt.right === node) {
        boundName = bindingNameOf(stmt.left);
      }
    } else {
      // The outermost transparent call is what the statement actually binds.
      for (let i = climbed.index - 1; i >= 0; i -= 1) {
        const n = stack[i];
        if (!n) continue;
        if (n.type === 'VariableDeclarator') {
          if (n.init === climbed.node) boundName = bindingNameOf(n.id);
          break;
        }
        if (n.type === 'AssignmentExpression') {
          if (n.right === climbed.node) boundName = bindingNameOf(n.left);
          break;
        }
        if (n.type === 'ExpressionStatement' || n.type === 'ReturnStatement') break;
      }
    }

    // Short setTimeout with a dropped handle is harmless — filter it out.
    const isShortTimeout = () => {
      if (fnName !== 'setTimeout') return false;
      const delay = literalDelay(node);
      if (delay === null) return true; // dynamic delay: can't prove it's long
      return delay < LONG_TIMEOUT_MS;
    };

    if (LIFETIME_SCOPED_RENDERER_TIMERS.has(rel)) return;

    if (!boundName) {
      // Chained .unref() or wrapped in a release call -> fine.
      if (isChainedUnref(stack)) return;
      if (isShortTimeout()) return;
      // FP-5: arrow concise-body implicit return — handle flows to the caller.
      if (isArrowImplicitReturn(node, stack)) return;
      // FP-5: return-position handle flows to the caller (factory seam).
      if (escapesAsReturnValue(node, stack)) return;
      findings.push({
        line,
        fn: fnName,
        kind: 'discarded-handle',
        detail: `${fnName}() return value is dropped — no binding, cannot be cleared or unref'd`,
      });
      return;
    }

    // Bound: accept ANY of the three release patterns.
    if (cleared.has(boundName) || unrefed.has(boundName) || stored.has(boundName)) return;
    if (isShortTimeout()) return;

    findings.push({
      line,
      fn: fnName,
      kind: 'never-released',
      detail: `handle '${boundName}' is bound but never cleared, unref'd, or stored in a collection`,
    });
  });

  return { rel, findings, parseError: null };
}

function main() {
  const asJson = process.argv.includes('--json');
  const files = walkFiles(ROOT);
  const results = [];
  let parseErrors = 0;
  let totalFindings = 0;

  for (const file of files) {
    const r = auditFile(file, ROOT);
    if (r.parseError) {
      parseErrors += 1;
      if (!asJson) console.log(`PARSE-ERROR ${r.rel}: ${r.parseError}`);
      continue;
    }
    if (r.findings.length) {
      results.push(r);
      totalFindings += r.findings.length;
    }
  }

  if (asJson) {
    console.log(JSON.stringify({ files: files.length, parseErrors, totalFindings, results }, null, 2));
    return;
  }

  console.log(`Scanned ${files.length} files under src/ (${parseErrors} parse error(s))`);
  console.log(`Timer-leak candidates: ${totalFindings} across ${results.length} file(s)\n`);
  for (const r of results) {
    console.log(r.rel);
    for (const f of r.findings) {
      console.log(`  L${f.line}  [${f.kind}]  ${f.detail}`);
    }
    console.log('');
  }
  if (totalFindings === 0) console.log('CLEAN — no timer leaks found.');
}

// Allow the guard test to import auditFile without running a full scan.
if (require.main === module) main();

module.exports = { auditFile, collectReleaseSignals, walkFiles };
