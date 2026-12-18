#!/usr/bin/env node
/**
 * audit-timer-async-callback.cjs — W54 permanent guard class
 *
 * WHY: every prior audit in this repo looked at the REQUEST path (fetch/http
 * sockets, JSON.parse, silent catches). None looked at the CALLBACK path:
 * an `async` function handed to setTimeout / setInterval / setImmediate /
 * queueMicrotask / process.nextTick.
 *
 * Node semantics: the scheduler does not consume the return value. If the
 * async callback throws, the rejection has NO owner — it surfaces only as
 * `unhandledRejection`. In the renderer there is no process handler at all,
 * so it is completely invisible (no toast, no error row).
 *
 * Second, worse failure mode — the DEAD LOOP:
 *   const poll = setInterval(async () => { ... setTimeout(poll, 2000) ... })
 * If an `await` inside throws BEFORE the re-arm line, the loop never re-arms
 * and never clears. And when the loop body is inside `new Promise((resolve) =>
 * { ... })`, the promise is never settled, so the CALLER awaits forever.
 * That is indistinguishable from a hang, which is the exact bug family W49
 * (fetch) and W53 (http sockets) were about — reached from the other side.
 *
 * Detection (espree AST — regex cannot tell an async callback from an async
 * function declared inside a comment or template literal):
 *   For every call to setTimeout/setInterval/setImmediate/queueMicrotask/
 *   process.nextTick whose FIRST argument is a function with `async: true`:
 *     COVERED if the callback body contains a top-level TryStatement
 *       (only the callback's own scope counts — a try/catch inside a nested
 *        helper does NOT protect the callback)
 *     Otherwise -> UNPROTECTED
 *
 * Usage: node scripts/audit-timer-async-callback.cjs [--json]
 */

const fs = require("fs");
const path = require("path");
const espree = require("espree");

const ROOT = path.resolve(__dirname, "..");
const SCAN_DIR = path.join(ROOT, "src");

const TIMER_FNS = new Set([
  "setTimeout",
  "setInterval",
  "setImmediate",
  "queueMicrotask",
]);

const SKIP_DIR = new Set(["node_modules", ".git", "dist", "build", "coverage"]);
const PARSE_OPTS = {
  ecmaVersion: "latest",
  sourceType: "module",
  loc: true,
  range: true,
  ecmaFeatures: { jsx: true },
};

function collectFiles(dir, out = []) {
  let entries;
  try {
    entries = fs.readdirSync(dir, { withFileTypes: true });
  } catch {
    return out;
  }
  for (const entry of entries) {
    if (SKIP_DIR.has(entry.name)) continue;
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) collectFiles(full, out);
    else if (/\.(js|cjs|mjs)$/.test(entry.name)) out.push(full);
  }
  return out;
}

/** Walk an AST subtree without descending into nested functions. */
function walkOwnScope(node, visit, isRoot = true) {
  if (!node || typeof node.type !== "string") return;
  visit(node);
  for (const key of Object.keys(node)) {
    if (key === "parent") continue;
    const value = node[key];
    if (Array.isArray(value)) {
      for (const child of value) {
        if (!child || typeof child.type !== "string") continue;
        // Nested function bodies are a different scope — a try/catch there
        // does not protect the timer callback itself.
        if (
          !isRoot &&
          /Function/.test(child.type)
        ) {
          continue;
        }
        if (/Function/.test(child.type)) continue;
        walkOwnScope(child, visit, false);
      }
    } else if (value && typeof value.type === "string") {
      if (/Function/.test(value.type)) continue;
      walkOwnScope(value, visit, false);
    }
  }
}

function isAsyncFunctionNode(node) {
  return (
    node &&
    (node.type === "FunctionExpression" ||
      node.type === "ArrowFunctionExpression") &&
    node.async === true
  );
}

function timerName(callee) {
  if (!callee) return null;
  if (callee.type === "Identifier" && TIMER_FNS.has(callee.name)) {
    return callee.name;
  }
  if (
    callee.type === "MemberExpression" &&
    callee.object &&
    callee.object.type === "Identifier" &&
    callee.object.name === "process" &&
    callee.property &&
    callee.property.name === "nextTick"
  ) {
    return "process.nextTick";
  }
  return null;
}

function lineOf(src, offset) {
  let line = 1;
  for (let i = 0; i < offset && i < src.length; i++) {
    if (src[i] === "\n") line++;
  }
  return line;
}

function scanFile(file, findings, stats) {
  const src = fs.readFileSync(file, "utf8");
  let ast;
  try {
    ast = espree.parse(src, PARSE_OPTS);
  } catch (err) {
    stats.parseErrors.push({
      file: path.relative(ROOT, file),
      error: err.message,
    });
    return;
  }
  stats.parsed++;

  const stack = [ast];
  while (stack.length) {
    const node = stack.pop();
    if (!node || typeof node.type !== "string") continue;
    for (const key of Object.keys(node)) {
      if (key === "parent") continue;
      const value = node[key];
      if (Array.isArray(value)) {
        for (const child of value) {
          if (child && typeof child.type === "string") stack.push(child);
        }
      } else if (value && typeof value.type === "string") {
        stack.push(value);
      }
    }

    if (node.type !== "CallExpression") continue;
    const name = timerName(node.callee);
    if (!name) continue;
    const cb = node.arguments && node.arguments[0];
    if (!isAsyncFunctionNode(cb)) continue;

    stats.asyncCallbacks++;

    let hasTry = false;
    walkOwnScope(cb.body, (inner) => {
      if (inner.type === "TryStatement") hasTry = true;
    });

    if (hasTry) {
      stats.covered++;
      continue;
    }

    findings.push({
      file: path.relative(ROOT, file),
      line: lineOf(src, node.range[0]),
      timer: name,
      owner: cb.body && cb.body.loc ? cb.body.loc.start.line : null,
    });
  }
}

function main() {
  const wantJson = process.argv.includes("--json");
  const files = collectFiles(SCAN_DIR);
  const findings = [];
  const stats = {
    files: files.length,
    parsed: 0,
    parseErrors: [],
    asyncCallbacks: 0,
    covered: 0,
  };

  for (const file of files) scanFile(file, findings, stats);

  findings.sort((a, b) =>
    a.file === b.file ? a.line - b.line : a.file.localeCompare(b.file)
  );

  if (wantJson) {
    console.log(
      JSON.stringify(
        { stats, findings, unprotected: findings.length },
        null,
        2
      )
    );
    return;
  }

  console.log(
    `Scanned ${stats.files} files / ${stats.parsed} parsed / ${stats.parseErrors.length} parse errors`
  );
  console.log(
    `Async timer callbacks: ${stats.asyncCallbacks} (covered ${stats.covered})`
  );
  console.log(`UNPROTECTED: ${findings.length}`);
  for (const f of findings) {
    console.log(`  ${f.file}:${f.line}  ${f.timer}(async ...)`);
  }
  if (stats.parseErrors.length) {
    for (const e of stats.parseErrors) {
      console.log(`  PARSE ERROR ${e.file}: ${e.error}`);
    }
  }
}

main();
