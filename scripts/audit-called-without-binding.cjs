#!/usr/bin/env node
"use strict";
/**
 * audit-called-without-binding.cjs — hunt the recurring P0 "called but never imported" class.
 *
 * WHY THIS EXISTS
 * ---------------
 * Three P0 bugs shipped in five commits from exactly this one class:
 *   - 803aa38a  buildTopicCardsBlock called without import  -> EVERY qa runtime run died instantly
 *   - 2bf1defa  offloadOversizeMessage called without import -> same class
 *   - 38e4db04  acoProcess module-scope import missing        -> ReferenceError killed qa route every turn
 * All three are invisible to `node --check` (syntax is valid) and invisible to
 * tests that never import the file. A missing binding is only discoverable by
 * executing the exact branch — so it survives until a real user/run hits it.
 *
 * METHOD (deliberately over-permissive on bindings, so ZERO false positives)
 * -------------------------------------------------------------------------
 * For each file we build a FILE-LEVEL set of every name bound anywhere:
 *   imports, require() results, require destructuring, var/let/const declarators
 *   (incl. nested destructuring), function/class declarations, function params,
 *   catch params, label-free for-of/in bindings, object/array pattern keys.
 * Then we collect every BARE identifier used in callee position (foo(...) — NOT
 * obj.foo(...), which is a member expression and can't be this bug).
 * Any callee name absent from BOTH the binding set and the global whitelist is
 * reported. Because bindings are collected file-wide (ignoring scope/shadowing),
 * this can never report a name that is bound *somewhere* in the file — it only
 * fires on names bound NOWHERE, which is precisely the ReferenceError class.
 *
 * Usage:  node scripts/audit-called-without-binding.cjs [dir ...]
 * Exit:   0 = clean, 1 = suspects found (CI-able)
 */

const fs = require("node:fs");
const path = require("node:path");

let espree;
try {
  espree = require("espree");
} catch {
  try {
    espree = require(path.join(process.cwd(), "node_modules/espree"));
  } catch {
    console.error("FATAL: espree not found (npm i -D espree)");
    process.exit(2);
  }
}

// Language/runtime globals a bare callee may legitimately be without a binding.
const GLOBALS = new Set([
  // CommonJS / Node
  "require", "module", "exports", "__dirname", "__filename", "process", "console",
  "Buffer", "global", "globalThis", "setTimeout", "clearTimeout", "setInterval",
  "clearInterval", "setImmediate", "clearImmediate", "queueMicrotask", "structuredClone",
  "URL", "URLSearchParams", "TextEncoder", "TextDecoder", "AbortController", "AbortSignal",
  "fetch", "atob", "btoa", "performance", "crypto", "WebSocket", "Blob", "FormData",
  "Headers", "Request", "Response", "Event", "EventTarget", "MessageChannel", "MessagePort",
  "BroadcastChannel", "Worker", "FinalizationRegistry", "WeakRef",
  // ECMAScript builtins
  "Object", "Array", "String", "Number", "Boolean", "Date", "RegExp", "Error",
  "TypeError", "RangeError", "SyntaxError", "ReferenceError", "EvalError", "URIError",
  "AggregateError", "Promise", "Symbol", "Map", "Set", "WeakMap", "WeakSet",
  "JSON", "Math", "Intl", "BigInt", "Proxy", "Reflect", "ArrayBuffer", "SharedArrayBuffer",
  "DataView", "Uint8Array", "Uint16Array", "Uint32Array", "Int8Array", "Int16Array",
  "Int32Array", "Float32Array", "Float64Array", "BigInt64Array", "BigUint64Array",
  "parseInt", "parseFloat", "isNaN", "isFinite", "encodeURIComponent",
  "decodeURIComponent", "encodeURI", "decodeURI", "eval",
  "undefined", "NaN", "Infinity", "arguments",
  // Test harness globals (injected by vitest/jest — never imported by the file)
  "describe", "it", "test", "expect", "vi", "jest", "beforeEach", "afterEach",
  "beforeAll", "afterAll", "suite",
  // Electron / renderer surfaces occasionally referenced in shared modules
  "window", "document", "navigator", "localStorage", "sessionStorage", "indexedDB",
  "alert", "confirm", "prompt", "requestAnimationFrame", "cancelAnimationFrame",
  "CustomEvent", "MutationObserver", "ResizeObserver", "IntersectionObserver",
]);

const SKIP_DIR = /(^|\/)(node_modules|dist|build|\.git|coverage)$/;

function walk(dir, out = []) {
  let entries;
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return out;
  }
  for (const e of entries) {
    const full = path.join(dir, e.name);
    if (e.isDirectory()) {
      if (!SKIP_DIR.test(e.name)) walk(full, out);
    } else if (e.isFile() && /\.(c|m)?jsx?$/.test(e.name) && !/\.min\.js$/.test(e.name)) {
      out.push(full);
    }
  }
  return out;
}

function collectPatternNames(node, names) {
  if (!node || typeof node !== "object") return;
  switch (node.type) {
    case "Identifier":
      names.add(node.name);
      break;
    case "ObjectPattern":
      for (const p of node.properties || []) {
        if (p.type === "RestElement") collectPatternNames(p.argument, names);
        else {
          // { a: b } binds b; { a } binds a. Value side (or shorthand key) is the binding.
          collectPatternNames(p.value || p.key, names);
        }
      }
      break;
    case "ArrayPattern":
      for (const el of node.elements || []) collectPatternNames(el, names);
      break;
    case "RestElement":
      collectPatternNames(node.argument, names);
      break;
    case "AssignmentPattern":
      collectPatternNames(node.left, names);
      break;
    case "Property":
      collectPatternNames(node.value, names);
      break;
    default:
      break;
  }
}

/**
 * Walk the whole AST once, collecting (a) every bound name, (b) every bare callee.
 */
function scanFile(file) {
  const src = fs.readFileSync(file, "utf8");
  let ast;
  try {
    ast = espree.parse(src, {
      ecmaVersion: "latest",
      sourceType: "script",
      allowReturnOutsideFunction: true,
      allowHashBang: true,
      loc: true,
      ecmaFeatures: { jsx: false, globalReturn: true },
    });
  } catch (e) {
    // ESM files (import/export) are rejected in script mode — retry as a module
    // before giving up, so coverage is not silently lost.
    try {
      ast = espree.parse(src, {
        ecmaVersion: "latest",
        sourceType: "module",
        loc: true,
        ecmaFeatures: { jsx: false },
      });
    } catch (e2) {
      return { file, parseError: e2.message, bound: new Set(), callees: [] };
    }
  }

  const bound = new Set();
  const callees = []; // { name, line }
  const seenNodes = new Set();

  function visit(node, parent) {
    if (!node || typeof node !== "object") return;
    if (Array.isArray(node)) {
      for (const c of node) visit(c, parent);
      return;
    }
    if (typeof node.type !== "string") return;
    if (seenNodes.has(node)) return;
    seenNodes.add(node);

    switch (node.type) {
      case "ImportDeclaration":
        for (const s of node.specifiers || []) bound.add(s.local.name);
        break;
      case "VariableDeclarator":
        collectPatternNames(node.id, bound);
        break;
      case "FunctionDeclaration":
        if (node.id) bound.add(node.id.name);
        collectPatternNames({ type: "ArrayPattern", elements: node.params }, bound);
        break;
      case "ClassDeclaration":
        if (node.id) bound.add(node.id.name);
        break;
      case "FunctionExpression":
      case "ArrowFunctionExpression":
        collectPatternNames({ type: "ArrayPattern", elements: node.params }, bound);
        if (node.id) bound.add(node.id.name);
        break;
      case "CatchClause":
        collectPatternNames(node.param, bound);
        break;
      case "CallExpression": {
        const callee = node.callee;
        // Only BARE identifier callees: obj.fn() is a MemberExpression, cannot be this bug.
        if (callee && callee.type === "Identifier") {
          callees.push({ name: callee.name, line: node.loc ? node.loc.start.line : 0 });
        }
        break;
      }
      case "NewExpression": {
        const callee = node.callee;
        if (callee && callee.type === "Identifier") {
          callees.push({ name: callee.name, line: node.loc ? node.loc.start.line : 0 });
        }
        break;
      }
      default:
        break;
    }

    // Recurse over every child node key.
    for (const key of Object.keys(node)) {
      if (key === "loc" || key === "range" || key === "parent" || key === "leadingComments" ||
          key === "trailingComments") continue;
      const v = node[key];
      if (v && typeof v === "object") visit(v, node);
    }
  }

  visit(ast, null);
  return { file, parseError: null, bound, callees };
}

function main() {
  const roots = process.argv.slice(2);
  const targets = (roots.length ? roots : ["src"]).map((r) => path.resolve(r));
  let files = [];
  for (const t of targets) {
    let st;
    try {
      st = fs.statSync(t);
    } catch {
      console.error(`skip (missing): ${t}`);
      continue;
    }
    if (st.isDirectory()) files = files.concat(walk(t));
    else files.push(t);
  }

  let totalCallees = 0;
  const findings = [];
  const parseErrors = [];

  for (const f of files) {
    const r = scanFile(f);
    if (r.parseError) {
      parseErrors.push({ file: r.file, error: r.parseError });
      continue;
    }
    totalCallees += r.callees.length;
    for (const c of r.callees) {
      if (r.bound.has(c.name) || GLOBALS.has(c.name)) continue;
      findings.push({ file: path.relative(process.cwd(), r.file), name: c.name, line: c.line });
    }
  }

  console.log("=== called-without-binding audit ===");
  console.log(`files scanned       : ${files.length}`);
  console.log(`bare callees parsed : ${totalCallees}`);
  console.log(`parse errors        : ${parseErrors.length}`);

  if (parseErrors.length) {
    console.log("\n-- parse errors (files not audited) --");
    for (const p of parseErrors.slice(0, 20)) console.log(`  ${p.file}: ${p.error}`);
  }

  if (!findings.length) {
    console.log("\nRESULT: 0 suspects — no bare callee is missing a file-level binding.");
    process.exit(0);
  }

  console.log(`\n-- SUSPECTS (${findings.length}) --`);
  for (const f of findings) console.log(`  ${f.file}:${f.line}  ${f.name}()`);
  process.exit(1);
}

main();
