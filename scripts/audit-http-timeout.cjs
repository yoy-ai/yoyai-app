#!/usr/bin/env node
/**
 * audit-http-timeout.cjs — W53 permanent guard class
 *
 * WHY: the W49 fetch() audit covered the global `fetch` API only. Legacy
 * `https.request()` / `http.request()` / `.get()` sockets are a SEPARATE hang
 * family: Node's http client has NO default timeout. A stalled TCP peer (dead
 * CDN, blackholed proxy, half-open NAT) never emits 'error' and never emits
 * 'end' — so a `try/catch` around the caller is blind and the awaiting tool
 * hangs forever with zero error surfaced. Same silent-death family as the
 * unbounded fetch() sites fixed in W49.
 *
 * Detection (espree AST, no regex — regex false-positives on template strings):
 *   For every `http(s).request(...)` / `http(s).get(...)` call:
 *     COVERED if ANY of:
 *       1. options object (arg 0) contains a `timeout` property
 *       2. the assignment target gets `<var>.setTimeout(` in the enclosing function
 *       3. `<var>.on("timeout", ...)` registered in the enclosing function
 *     Otherwise -> UNPROTECTED
 *
 * Usage: node scripts/audit-http-timeout.cjs [--json]
 */

const fs = require("fs");
const path = require("path");
const espree = require("espree");

const ROOT = path.resolve(__dirname, "..");
const SCAN_DIR = path.join(ROOT, "src");

// Directories never scanned: tests exercise hazards on purpose.
const SKIP_DIRS = new Set(["node_modules", ".git", "tests", "__tests__", "fixtures"]);

function walk(dir, out = []) {
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    if (entry.name.startsWith(".")) continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) {
      if (SKIP_DIRS.has(entry.name)) continue;
      walk(full, out);
    } else if (entry.isFile() && (entry.name.endsWith(".js") || entry.name.endsWith(".cjs"))) {
      out.push(full);
    }
  }
  return out;
}

const HTTP_MODULES = new Set(["http", "https"]);

function httpClientNames(program) {
  const names = new Set();
  for (const node of program.body) {
    if (node.type !== "VariableDeclaration") continue;
    for (const decl of node.declarations) {
      const init = decl.init;
      if (!init || init.type !== "CallExpression") continue;
      if (init.callee.type !== "Identifier" || init.callee.name !== "require") continue;
      const arg = init.arguments[0];
      if (!arg || arg.type !== "Literal") continue;
      if (HTTP_MODULES.has(arg.value) && decl.id.type === "Identifier") names.add(decl.id.name);
    }
  }
  return names;
}

// Real ancestor stack: push on enter, pop on exit. A flat accumulator would
// resolve the WRONG enclosing function and silently hide real findings.
function walkAst(node, visit, ancestors = []) {
  if (!node || typeof node.type !== "string") return;
  visit(node, ancestors);
  ancestors.push(node);
  for (const key of Object.keys(node)) {
    if (key === "parent" || key === "loc" || key === "range") continue;
    const value = node[key];
    if (Array.isArray(value)) {
      for (const child of value) if (child && typeof child.type === "string") walkAst(child, visit, ancestors);
    } else if (value && typeof value.type === "string") {
      walkAst(value, visit, ancestors);
    }
  }
  ancestors.pop();
}

const FUNCTION_TYPES = new Set(["FunctionDeclaration", "FunctionExpression", "ArrowFunctionExpression"]);

function findEnclosingFunction(ancestors) {
  for (let i = ancestors.length - 1; i >= 0; i--) {
    if (FUNCTION_TYPES.has(ancestors[i].type)) return ancestors[i];
  }
  return null;
}

function sourceOf(src, node) {
  return node && typeof node.start === "number" && typeof node.end === "number" ? src.slice(node.start, node.end) : "";
}

function hasTimeoutInOptions(optionsNode) {
  if (!optionsNode || optionsNode.type !== "ObjectExpression") return false;
  return optionsNode.properties.some(
    (p) =>
      p.type === "Property" &&
      ((p.key.type === "Identifier" && p.key.name === "timeout") ||
        (p.key.type === "Literal" && p.key.value === "timeout"))
  );
}

function scanFile(file) {
  const src = fs.readFileSync(file, "utf8");
  let ast;
  try {
    ast = espree.parse(src, { ecmaVersion: 2023, sourceType: "script", loc: true, range: true });
  } catch (e) {
    return { file, parsed: false, error: e.message, sites: [] };
  }

  const names = httpClientNames(ast);
  if (names.size === 0) return { file, parsed: true, sites: [] };

  const lines = src.split("\n");
  const sites = [];

  walkAst(ast, (node, ancestors) => {
    if (node.type !== "CallExpression") return;
    const callee = node.callee;
    if (!callee || callee.type !== "MemberExpression" || callee.computed) return;
    if (!callee.property || callee.property.type !== "Identifier") return;
    const method = callee.property.name;
    if (method !== "request" && method !== "get") return;
    if (!callee.object || callee.object.type !== "Identifier" || !names.has(callee.object.name)) return;

    // Both call shapes must be honoured:
    //   get(url, cb)                  -> options cannot exist
    //   get(url, {timeout}, cb)       -> options is arguments[1]  (3-arg form)
    //   request({timeout}, cb)        -> options is arguments[0]
    // Checking only arguments[0] produced a false positive on
    // yoy-app-control/index.js:146 (http.get(url, {timeout:2000}, cb)).
    if (node.arguments.some((a) => hasTimeoutInOptions(a))) return;

    const fn = findEnclosingFunction(ancestors);
    const fnSrc = fn ? sourceOf(src, fn) : src;

    const parent = ancestors[ancestors.length - 1];
    const assign = parent && parent.type === "VariableDeclarator" ? parent.id : null;
    if (assign && assign.type === "Identifier") {
      const v = assign.name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
      if (new RegExp(`\\b${v}\\.setTimeout\\s*\\(`).test(fnSrc)) return;
      if (new RegExp(`\\b${v}\\.on\\s*\\(\\s*["']timeout["']`).test(fnSrc)) return;
    }

    sites.push({
      file: path.relative(ROOT, file),
      line: node.loc.start.line,
      api: `${callee.object.name}.${method}`,
      excerpt: (lines[node.loc.start.line - 1] || "").trim().slice(0, 140),
    });
  });

  return { file, parsed: true, sites };
}

function main() {
  const json = process.argv.includes("--json");
  const files = walk(SCAN_DIR);
  let parsed = 0;
  const parseErrors = [];
  const allSites = [];

  for (const f of files) {
    const res = scanFile(f);
    if (!res.parsed) {
      parseErrors.push({ file: path.relative(ROOT, f), error: res.error });
      continue;
    }
    parsed++;
    allSites.push(...res.sites);
  }

  const report = { scannedFiles: files.length, parsedFiles: parsed, parseErrors, unprotected: allSites.length, sites: allSites };
  if (json) {
    console.log(JSON.stringify(report, null, 2));
    return;
  }

  console.log(`audit-http-timeout: ${files.length} files, parsed ${parsed}, parse errors ${parseErrors.length}`);
  console.log(`UNPROTECTED http(s) request/get sites: ${allSites.length}`);
  for (const s of allSites) console.log(`  ${s.file}:${s.line}  [${s.api}]  ${s.excerpt}`);
}

if (require.main === module) main();

module.exports = { scanFile, walk, SCAN_DIR, ROOT };
