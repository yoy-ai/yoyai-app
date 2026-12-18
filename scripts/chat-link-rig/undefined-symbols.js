'use strict';
/**
 * undefined-symbols.js — W245/D17
 * ---------------------------------------------------------------------------
 * WHY THIS EXISTS
 *   On 2026-10-27 the phone PWA shipped a streaming path that called
 *   `_scrollBottom()` — a function that existed in NO file, in NO commit, in
 *   NO era of deploy/chat-web/. The real helper is `scrollBottom()`.
 *
 *   Nothing caught it: chat.js is a classic (non-module) script parsed lazily
 *   by the browser, so an undefined callee is not a parse error — it is a
 *   runtime ReferenceError, thrown once per stream frame, i.e. exactly while
 *   the user is waiting for an AI reply. Symptoms: blank assistant bubble,
 *   no auto-scroll, the "done" settle never arms. To the boss that reads as
 *   "I scanned the QR, nothing comes back."
 *
 *   A deploy gate that only compares hashes can never see this: the bytes on
 *   prod matched the bytes in the repo perfectly. Both were broken the same
 *   way. So the gate needs ONE static check that answers:
 *        "does this file call anything that is not defined anywhere in it?"
 *
 * DESIGN RULES (learned from this mission's own false greens)
 *   1. High signal, low noise. A gate that cries wolf gets switched off, which
 *      is strictly worse than no gate. So the FAILing tier is *call targets*
 *      only — `foo(` / `new Foo` / ``tag` ``, where `foo` is declared nowhere
 *      in the file and is not a browser global. That is precisely the D16b
 *      class and it has essentially no legitimate source.
 *   2. Anything less certain is REPORTED, never FAILed. Bare value references
 *      (tier B) are returned so a human can eyeball them, but they do not turn
 *      the gate red — classic scripts legitimately touch globals that no
 *      static list knows about.
 *   3. Flat scope on purpose. A name declared anywhere counts as declared
 *      everywhere. This cannot catch "declared in the wrong scope"; it also
 *      cannot invent a red for hoisting/IIFE patterns. See scope.doesNotProve.
 *
 * API
 *   analyzeOne(src, {filename, globals}) -> report
 *   report = { verdict, undefinedCalls[], undefinedValues[], declared,
 *              implicitGlobals[], counts, scope }
 */

const acorn = require('acorn');

let BROWSER_GLOBALS;
function defaultGlobals() {
  if (BROWSER_GLOBALS) return BROWSER_GLOBALS;
  const set = new Set();
  try {
    const g = require('globals');
    for (const k of Object.keys(g.browser || {})) set.add(k);
    for (const k of Object.keys(g.builtin || {})) set.add(k);
  } catch (_) {
    /* globals is optional; the curated list below is the floor */
  }
  for (const k of [ // curated floor — never remove, may be the only list present
    'window', 'document', 'console', 'navigator', 'location', 'history',
    'localStorage', 'sessionStorage', 'indexedDB', 'caches', 'fetch',
    'setTimeout', 'clearTimeout', 'setInterval', 'clearInterval',
    'requestAnimationFrame', 'cancelAnimationFrame', 'queueMicrotask',
    'Promise', 'JSON', 'Math', 'Date', 'Object', 'Array', 'String', 'Number',
    'Boolean', 'RegExp', 'Error', 'TypeError', 'Map', 'Set', 'WeakMap', 'WeakSet',
    'Symbol', 'Proxy', 'Reflect', 'BigInt', 'Intl', 'parseInt', 'parseFloat',
    'isNaN', 'isFinite', 'encodeURIComponent', 'decodeURIComponent',
    'encodeURI', 'decodeURI', 'escape', 'unescape', 'structuredClone',
    'btoa', 'atob', 'Blob', 'File', 'FileReader', 'FormData', 'URL',
    'URLSearchParams', 'Headers', 'Request', 'Response', 'AbortController',
    'TextEncoder', 'TextDecoder', 'WebSocket', 'EventSource', 'Event',
    'CustomEvent', 'MessageChannel', 'Notification', 'ServiceWorker',
    'Notification', 'Clipboard', 'MediaStream', 'Image', 'Audio', 'Option',
    'MutationObserver', 'IntersectionObserver', 'ResizeObserver', 'PerformanceObserver',
    'alert', 'confirm', 'prompt', 'open', 'close', 'print', 'scrollTo', 'scrollBy',
    'postMessage', 'addEventListener', 'removeEventListener', 'dispatchEvent',
    'getComputedStyle', 'matchMedia', 'speechSynthesis', 'crypto', 'performance',
    'screen', 'frames', 'top', 'parent', 'self', 'globalThis', 'name', 'status',
    'event', 'onload', 'undefined', 'NaN', 'Infinity', 'arguments',
  ]) set.add(k);
  BROWSER_GLOBALS = set;
  return set;
}

const SKIP_KEYS = new Set([
  'type', 'start', 'end', 'loc', 'range', 'sourceType', 'raw', 'value',
  'regex', 'bigint', 'optional', 'computed', 'shorthand', 'kind', 'method',
  'static', 'prefix', 'operator', 'directive',
]);

/**
 * Walk the AST once. Every Identifier is classified by its PARENT + key,
 * because that is the only thing that distinguishes
 *   `foo(`      (a call target — must be defined)
 *   `a.foo`     (a property lookup — must NOT be reported)
 *   `{foo: 1}`  (a literal key — must NOT be reported)
 *   `const foo` (a declaration)
 */
function walkAst(ast, sink) {
  const seenRef = new Set();

  function ref(node, kind) {
    const key = node.name + '@' + node.loc.start.line + ':' + node.loc.start.column;
    if (seenRef.has(key)) return;
    seenRef.add(key);
    sink.refs.push({ name: node.name, line: node.loc.start.line, kind });
  }

  function decl(node) {
    if (!node) return;
    sink.declared.add(node.name);
    sink.declNodes.push({ name: node.name, line: node.loc.start.line });
  }

  // W245/D17 — first real-world run of this analyzer flagged 10 "undefined
  // calls" in chat.js (handleFile, clearPending, autoGrow, sendMsg,
  // closeChatSettings, closeQRScanner…). All 10 were FALSE POSITIVES: each is
  // defined as `window.X = function () {…}` and then called bare, which is
  // legal because a window property IS a global binding. A gate that fails on
  // its own correct code is worse than no gate, so assignment to a global
  // object counts as a definition. This rule is what makes the check
  // shippable; without it a healthy chat.js reports 10 reds.
  function declName(name, line) {
    if (!name) return;
    sink.declared.add(name);
    sink.declNodes.push({ name, line });
  }

  const GLOBAL_OBJ = new Set(['window', 'self', 'globalThis', 'global', 'top', 'parent', 'frames']);

  // window.handleFile = …   |   window['handleFile'] = …
  function propertyNameOf(member) {
    if (!member || member.type !== 'MemberExpression') return null;
    if (!member.object || member.object.type !== 'Identifier') return null;
    if (!GLOBAL_OBJ.has(member.object.name)) return null;
    if (!member.computed) {
      return member.property && member.property.type === 'Identifier' ? member.property.name : null;
    }
    const p = member.property;
    if (p && p.type === 'Literal' && typeof p.value === 'string') return p.value;
    return null;
  }

  // Inside a destructuring pattern every Identifier is a binding, not a read.
  function walkPattern(node, depth) {
    if (!node) return;
    switch (node.type) {
      case 'Identifier':
        decl(node);
        return;
      case 'ObjectPattern':
        for (const p of node.properties) {
          if (p.type === 'RestElement') { walkPattern(p.argument, depth); continue; }
          if (p.computed) walk(p.key, p, 'key', depth);
          walkPattern(p.value, depth);
        }
        return;
      case 'ArrayPattern':
        for (const el of node.elements) walkPattern(el, depth);
        return;
      case 'RestElement':
        walkPattern(node.argument, depth);
        return;
      case 'AssignmentPattern':
        walkPattern(node.left, depth);
        walk(node.right, node, 'right', depth); // default value IS a read
        return;
      default:
        walk(node, null, null, depth); // e.g. MemberExpression target in for-of
    }
  }

  function walk(node, parent, key, depth) {
    if (!node || typeof node.type !== 'string') return;
    if (node.type === 'Identifier') {
      const p = parent;
      if (!p) { ref(node, 'value'); return; }

      // property access / literal keys / labels  -> not a symbol reference
      if (p.type === 'MemberExpression' && key === 'property' && !p.computed) return;
      if ((p.type === 'Property' || p.type === 'MethodDefinition' ||
           p.type === 'PropertyDefinition') && key === 'key' && !p.computed) return;
      if (p.type === 'LabeledStatement' && key === 'label') return;
      if ((p.type === 'BreakStatement' || p.type === 'ContinueStatement') && key === 'label') return;

      // declarations
      if ((p.type === 'FunctionDeclaration' || p.type === 'FunctionExpression' ||
           p.type === 'ClassDeclaration' || p.type === 'ClassExpression') && key === 'id') {
        decl(node); return;
      }
      if (p.type === 'VariableDeclarator' && key === 'id') { decl(node); return; }
      if (p.type === 'CatchClause' && key === 'param') { decl(node); return; }
      if ((p.type === 'FunctionDeclaration' || p.type === 'FunctionExpression' ||
           p.type === 'ArrowFunctionExpression') && key === 'params') { decl(node); return; }
      if (p.type === 'AssignmentPattern' && key === 'left' && depth > 0) { decl(node); return; }

      // a bare assignment / for-of target creates an implicit global at runtime
      if (p.type === 'AssignmentExpression' && key === 'left') {
        sink.implicitGlobals.push({ name: node.name, line: node.loc.start.line });
        decl(node); return;
      }
      if ((p.type === 'ForOfStatement' || p.type === 'ForInStatement') && key === 'left') {
        sink.implicitGlobals.push({ name: node.name, line: node.loc.start.line });
        decl(node); return;
      }

      // references — the interesting ones
      if (p.type === 'CallExpression' && key === 'callee') { ref(node, 'call'); return; }
      if (p.type === 'NewExpression' && key === 'callee') { ref(node, 'new'); return; }
      if (p.type === 'TaggedTemplateExpression' && key === 'tag') { ref(node, 'tag'); return; }
      if (p.type === 'UnaryExpression' && p.operator === 'typeof' && key === 'argument') {
        ref(node, 'typeof'); return; // `typeof X !== 'undefined'` is legal with X undefined
      }
      ref(node, 'value');
      return;
    }

    // node-type specific child routing
    switch (node.type) {
      case 'AssignmentExpression': {
        // `window.handleFile = function () {…}` defines the global handleFile,
        // so a later bare `handleFile()` is NOT an undefined symbol.
        const pn = propertyNameOf(node.left);
        if (pn) declName(pn, node.left.loc.start.line);
        walk(node.left, node, 'left', depth);
        walk(node.right, node, 'right', depth);
        return;
      }
      case 'MemberExpression':
        walk(node.object, node, 'object', depth);
        if (node.computed) walk(node.property, node, 'property', depth);
        return;
      case 'Property':
        if (node.computed) walk(node.key, node, 'key', depth);
        walk(node.value, node, 'value', depth);
        return;
      case 'MethodDefinition':
      case 'PropertyDefinition':
        if (node.computed) walk(node.key, node, 'key', depth);
        walk(node.value, node, 'value', depth);
        return;
      case 'VariableDeclarator':
        if (node.id.type === 'Identifier') decl(node.id);
        else walkPattern(node.id, depth + 1);
        walk(node.init, node, 'init', depth);
        return;
      case 'FunctionDeclaration':
      case 'FunctionExpression':
      case 'ArrowFunctionExpression':
        if (node.id) decl(node.id);
        for (const prm of node.params) {
          if (prm.type === 'Identifier') decl(prm);
          else walkPattern(prm, depth + 1);
        }
        walk(node.body, node, 'body', depth);
        return;
      case 'ClassDeclaration':
      case 'ClassExpression':
        if (node.id) decl(node.id);
        walk(node.superClass, node, 'superClass', depth);
        walk(node.body, node, 'body', depth);
        return;
      case 'CatchClause':
        if (node.param) {
          if (node.param.type === 'Identifier') decl(node.param);
          else walkPattern(node.param, depth + 1);
        }
        walk(node.body, node, 'body', depth);
        return;
      case 'LabeledStatement':
        walk(node.body, node, 'body', depth);
        return;
      case 'BreakStatement':
      case 'ContinueStatement':
        return;
      case 'ImportDeclaration':
        for (const sp of node.specifiers || []) decl(sp.local);
        return;
      default:
        break;
    }

    // generic recursion for everything else
    for (const k of Object.keys(node)) {
      if (SKIP_KEYS.has(k)) continue;
      const v = node[k];
      if (Array.isArray(v)) {
        for (const child of v) walk(child, node, k, depth);
      } else if (v && typeof v.type === 'string') {
        walk(v, node, k, depth);
      }
    }
  }

  walk(ast, null, null, 0);
}

function analyzeOne(src, opts) {
  const options = opts || {};
  const filename = options.filename || '(inline)';
  const globals = options.globals ? new Set([...defaultGlobals(), ...options.globals]) : defaultGlobals();

  let ast;
  try {
    // allowReturnOutsideFunction: chat.js is a classic script with a bare
    // top-level return guard, which acorn rejects unless that flag is set.
    ast = acorn.parse(src, {
      ecmaVersion: 'latest',
      sourceType: 'script',
      allowReturnOutsideFunction: true,
      allowAwaitOutsideFunction: true,
      locations: true,
    });
  } catch (err) {
    return {
      filename,
      verdict: 'PARSE_ERROR',
      undefinedCalls: [],
      undefinedValues: [],
      implicitGlobals: [],
      declared: 0,
      counts: { declared: 0, refs: 0, undefinedCalls: 0, undefinedValues: 0 },
      error: String((err && err.message) || err),
      scope: {
        proves: ['the file cannot be statically analysed at all — treat as ERROR, not as "clean"'],
        doesNotProve: [],
      },
    };
  }

  const sink = { declared: new Set(), declNodes: [], refs: [], implicitGlobals: [] };
  walkAst(ast, sink);

  const isKnown = (name) => sink.declared.has(name) || globals.has(name);

  const undefinedCalls = sink.refs
    .filter((r) => (r.kind === 'call' || r.kind === 'new' || r.kind === 'tag') && !isKnown(r.name))
    .map((r) => ({ name: r.name, line: r.line, kind: r.kind }));

  const undefinedValues = sink.refs
    .filter((r) => r.kind === 'value' && !isKnown(r.name))
    .map((r) => ({ name: r.name, line: r.line, kind: r.kind }));

  const verdict = undefinedCalls.length ? 'UNDEFINED_CALLS' : 'CLEAN';

  return {
    filename,
    verdict,
    undefinedCalls,
    undefinedValues,
    implicitGlobals: sink.implicitGlobals,
    declared: sink.declared.size,
    counts: {
      declared: sink.declared.size,
      refs: sink.refs.length,
      undefinedCalls: undefinedCalls.length,
      undefinedValues: undefinedValues.length,
    },
    scope: {
      proves: [
        'every call/new/tag target in this file is either declared somewhere in the same file or is a known browser/JS global',
        'a repeat of the W244/D16b regression (`_scrollBottom()` with no definition) is caught before deploy',
      ],
      doesNotProve: [
        'scope correctness — a name declared inside function A is treated as declared everywhere (flat scope)',
        'type/arity correctness — `f(1,2)` still passes if f takes none',
        'runtime availability — a global that exists only behind a feature flag is not modelled',
        'anything at all about a file it was not run on (this check is per-file)',
        'that the code on production is the code analysed — that is C3/C5/C7L\'s job',
      ],
    },
  };
}

module.exports = { analyzeOne, defaultGlobals };
