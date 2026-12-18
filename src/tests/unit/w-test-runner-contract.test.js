// w-test-runner-contract.test.js — runner contract pin (2026-12-06 incident, Hugo).
//
// WHY: I ran `npx jest src/tests/unit/r144-...test.js` in this repo. The repo has NO
// jest (scripts.test = "vitest run", vitest.config.js only). npx downloaded a foreign
// jest on the spot; its `expect()` rejects the two-argument form, so 5 gates reported
// "Expect takes at most one argument." — the assertions never executed. I then
// reported "5 red, pin is broken" and bisected two worktrees against a false alarm.
// The same runner mistake had already produced an unverified "CI red is inherited
// baseline" claim the day before (PR #4927 — re-run under vitest: 5/5 green).
//
// The DNA lesson existed since 2026-11-02 (test-runner-detect-before-report) and did
// not stop it — prose does not enforce. This file does:
//   R1 the ONLY test entrypoint is vitest (scripts.test) — nobody may swap in jest
//   R2 jest is absent from dependencies / devDependencies — a stray install is caught
//   R3 no tracked test file uses the jest API in CODE. The signal is read off the espree
//      AST (MemberExpression `jest.fn` / require("jest") / import "@jest/globals"). Comments
//      are not AST nodes and string / regex literals are Literal nodes, so none of them can
//      look like a call. A text regex got this wrong twice: first it flagged files that only
//      document "jest.spyOn -> vi.spyOn" in a comment; after comments were blanked it flagged
//      THIS file, because its own test title contained the text "jest.fn". A parse failure
//      is REPORTED, never silently skipped (an unparseable file is not a clean file).
//   R4 vitest globals mode is ON (vitest.config.js `globals: true`). Measured
//      2026-12-06 across 2,138 tracked unit tests: 1,000 import from "vitest", 63 are
//      node:test format, and the rest take describe/it/expect from the global env. If
//      globals were turned off, every file in that third group goes red at once.
//   R5 the canonical command is discoverable: vitest.config.js exists and
//      scripts.test names the binary that is installed
//
// RED on parent: this file does not exist.

import { execFileSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";
import { describe, expect, it } from "vitest";

const require = createRequire(import.meta.url);
const ROOT = path.resolve(__dirname, "..", "..", "..");
const pkg = require(path.join(ROOT, "package.json"));
const espree = require("espree");

function trackedTestFiles() {
  const out = execFileSync("git", ["ls-files", "src/tests/**/*.test.js"], {
    cwd: ROOT,
    encoding: "utf8",
    maxBuffer: 64 * 1024 * 1024,
  });
  return out.split("\n").filter(Boolean);
}

/** Load vitest.config.js as text and return the `globals:` value, if it is set literally. */
function readGlobalsSetting() {
  const src = fs.readFileSync(path.join(ROOT, "vitest.config.js"), "utf8");
  // Strip block and line comments so a commented-out `globals: false` cannot be read as live.
  const live = src.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
  const m = live.match(/^\s*globals\s*:\s*(true|false)\s*,?\s*$/m);
  return m ? m[1] === "true" : null;
}

const JEST_MEMBERS = new Set([
  "fn",
  "mock",
  "spyOn",
  "useFakeTimers",
  "clearAllMocks",
  "resetAllMocks",
  "restoreAllMocks",
]);
const SKIP_KEYS = new Set(["parent", "loc", "range", "comments", "tokens"]);

/** Visit `node`, then every AST node nested inside it. */
function walk(node, visit) {
  if (!node || typeof node.type !== "string") return;
  visit(node);
  for (const key of Object.keys(node)) {
    if (SKIP_KEYS.has(key)) continue;
    const v = node[key];
    if (Array.isArray(v)) {
      for (const c of v) walk(c, visit);
    } else if (v && typeof v === "object") {
      walk(v, visit);
    }
  }
}

/** a.b -> "b"; a["b"] -> "b"; anything else -> null. */
function memberName(node) {
  const p = node.property;
  if (!node.computed) return p.type === "Identifier" ? p.name : null;
  return p.type === "Literal" && typeof p.value === "string" ? p.value : null;
}

function isRequireOf(node, moduleName) {
  const a = node.arguments && node.arguments[0];
  return (
    node.type === "CallExpression" &&
    node.callee.type === "Identifier" &&
    node.callee.name === "require" &&
    !!a &&
    a.type === "Literal" &&
    a.value === moduleName
  );
}

function isImportOf(node, moduleName) {
  if (node.type === "ImportExpression") {
    return node.source.type === "Literal" && node.source.value === moduleName;
  }
  const reexport = node.type === "ExportNamedDeclaration" || node.type === "ExportAllDeclaration";
  return (node.type === "ImportDeclaration" || reexport) && !!node.source && node.source.value === moduleName;
}

/**
 * Parse a test file and read the signals off the AST (espree, ESTree). Comments are not AST
 * nodes and string / regex literals are Literal nodes, so none of them can look like a call.
 * Throws on a parse error — the caller reports it instead of treating it as clean.
 */
function scanAst(fileRel) {
  const src = fs.readFileSync(path.join(ROOT, fileRel), "utf8");
  const ast = espree.parse(src, { ecmaVersion: "latest", sourceType: "module", tolerant: false });
  const r = { jestApi: null, importsVitest: false, nodeTest: false, usesTestFns: false };
  walk(ast, (node) => {
    // jest.fn() / jest["mock"](...) / jest?.spyOn(...)
    const member = node.type === "MemberExpression" || node.type === "OptionalMemberExpression";
    if (member && node.object.type === "Identifier" && node.object.name === "jest") {
      const m = memberName(node);
      if (JEST_MEMBERS.has(m)) r.jestApi = r.jestApi || `jest.${m}`;
    }
    if (isRequireOf(node, "jest")) r.jestApi = r.jestApi || 'require("jest")';
    if (isImportOf(node, "@jest/globals")) r.jestApi = r.jestApi || 'import "@jest/globals"';
    if (isImportOf(node, "vitest") || isRequireOf(node, "vitest")) r.importsVitest = true;
    if (isImportOf(node, "node:test") || isRequireOf(node, "node:test")) r.nodeTest = true;
    if (
      node.type === "CallExpression" &&
      node.callee.type === "Identifier" &&
      (node.callee.name === "describe" || node.callee.name === "it" || node.callee.name === "test")
    ) {
      r.usesTestFns = true;
    }
  });
  return r;
}

function scan(fileRel) {
  try {
    return scanAst(fileRel);
  } catch (e) {
    return { unparsable: e.message };
  }
}

describe("R1 / R5 — the runner is vitest, and the command is discoverable", () => {
  it("scripts.test runs vitest", () => {
    expect(pkg.scripts && pkg.scripts.test).toMatch(/(^|[\s&|;])vitest(\s|$)/);
  });

  it("vitest.config.js exists and vitest is an installed devDependency", () => {
    expect(fs.existsSync(path.join(ROOT, "vitest.config.js"))).toBe(true);
    const deps = { ...pkg.dependencies, ...pkg.devDependencies };
    expect(deps.vitest).toBeTruthy();
  });
});

describe("R2 — jest is not a dependency of this repo", () => {
  it("no jest / @jest/globals in dependencies or devDependencies", () => {
    const deps = { ...pkg.dependencies, ...pkg.devDependencies };
    const offenders = Object.keys(deps).filter((k) => k === "jest" || k.startsWith("@jest/"));
    expect(offenders, `jest packages are installed: ${offenders.join(", ")}`).toEqual([]);
  });
});

describe("R3 — no tracked test uses the jest API in code", () => {
  it("zero files call jest.fn/mock/spyOn/... outside comments (espree AST scan)", () => {
    const files = trackedTestFiles();
    expect(files.length).toBeGreaterThan(1000); // guard: an empty ls-files must not pass this

    const jestApi = [];
    const unparsable = [];
    for (const f of files) {
      const r = scan(f);
      if (r.unparsable) unparsable.push(`${f} (${r.unparsable})`);
      else if (r.jestApi) jestApi.push(`${f} (${r.jestApi})`);
    }
    expect(unparsable, `could not parse (NOT treated as clean):\n${unparsable.slice(0, 10).join("\n")}`).toEqual([]);
    expect(jestApi, `jest API used in: ${jestApi.slice(0, 15).join(", ")}`).toEqual([]);
  });
});

describe("R4 — vitest globals mode is the setting the suite relies on", () => {
  it("vitest.config.js sets `globals: true`", () => {
    expect(readGlobalsSetting()).toBe(true);
  });

  it("a large share of tracked tests use describe/it/test WITHOUT importing them — they only run because globals are on", () => {
    const files = trackedTestFiles();
    const stats = { importVitest: 0, nodeTest: 0, reliesOnGlobals: 0, unparsable: 0 };
    for (const f of files) {
      const r = scan(f);
      if (r.unparsable) {
        stats.unparsable++;
      } else if (r.nodeTest) {
        stats.nodeTest++;
      } else if (r.importsVitest) {
        stats.importVitest++;
      } else if (r.usesTestFns) {
        stats.reliesOnGlobals++;
      }
    }
    // Measured 2026-12-06: 2,138 tracked, 1,000 import from vitest, 63 node:test.
    // Pin bands, not exact numbers: the suite grows every day, but the shape is the contract.
    expect(stats.unparsable, "unparsable files must be zero").toBe(0);
    expect(stats.reliesOnGlobals).toBeGreaterThan(500);
    expect(stats.importVitest + stats.reliesOnGlobals).toBeGreaterThan(1500);
  });
});
