/**
 * W1109 pin test — entitlement renderer silent-catch sweep (19 sites -> 0 unacknowledged)
 * Files: renderer/js/entitlement-nudge.js (10: 9 EMPTY + 1 SILENT) + entitlement-meter.js (9 EMPTY)
 * Mirrors audit-silent-catch.cjs logic exactly (AST-level, not regex): sentinel
 * comment, Throw/Return in catch body, handler call, problem-name counter.
 * Vocabulary is DERIVED via requires, never re-typed: SENTINEL_RE and
 * isCounterCapture come from scripts/audit-silent-catch.cjs (single owner,
 * property-first counter rule), isHandlerCall from helpers/silent-catch-ast.js
 * (single owner, whose HANDLER sets are themselves audit-derived).
 * Census contract: each file's findings = 0.
 */
const fs = require("fs");
const path = require("path");
const espree = require("espree");

const { SENTINEL_RE, isCounterCapture } = require("../../../scripts/audit-silent-catch.cjs");
const { isHandlerCall } = require("./helpers/silent-catch-ast");

const FILES = [
  path.join(__dirname, "..", "..", "renderer", "js", "entitlement-nudge.js"),
  path.join(__dirname, "..", "..", "renderer", "js", "entitlement-meter.js"),
];

function hasHandler(node) {
  let found = false;
  (function w(n) {
    if (found || !n || typeof n.type !== "string") return;
    if (n.type === "ThrowStatement" || n.type === "ReturnStatement") {
      found = true;
      return;
    }
    if (isHandlerCall(n)) {
      found = true;
      return;
    }
    if (isCounterCapture(n)) {
      found = true;
      return;
    }
    for (const k of Object.keys(n)) {
      if (k === "parent") continue;
      const v = n[k];
      if (Array.isArray(v)) {
        for (const c of v) if (c && typeof c.type === "string") w(c);
      } else if (v && typeof v.type === "string") w(v);
    }
  })(node);
  return found;
}

function encloses(c, n) {
  return c && n && c.range[0] <= n.range[0] && n.range[1] <= c.range[1];
}

function auditFile(file) {
  const src = fs.readFileSync(file, "utf8");
  const ast = espree.parse(src, { ecmaVersion: "latest", sourceType: "module", loc: true, range: true, comment: true });
  const comments = ast.comments || [];
  const findings = [];
  (function walk(n, fnName) {
    if (!n || typeof n.type !== "string") return;
    if (n.type === "FunctionDeclaration" || n.type === "FunctionExpression" || n.type === "ArrowFunctionExpression") {
      fnName = (n.id && n.id.name) || fnName || "(anon)";
    }
    if (n.type === "CatchClause" && n.body) {
      const start = n.body.range[0],
        end = n.body.range[1];
      const inner = comments.filter((c) => c.range[0] >= start && c.range[1] <= end);
      const sentinel = inner.some((c) => SENTINEL_RE.test(c.value));
      const body = n.body.body || [];
      const anyHandler = body.some((st) => hasHandler(st));
      if (!sentinel && !anyHandler) {
        findings.push({ line: n.loc.start.line, fn: fnName || "(top-level)" });
      }
    }
    for (const k of Object.keys(n)) {
      if (k === "parent") continue;
      const v = n[k];
      if (Array.isArray(v)) {
        for (const c of v) if (c && typeof c.type === "string") walk(c, fnName);
      } else if (v && typeof v.type === "string") walk(v, fnName);
    }
  })(ast, null);
  return findings;
}

describe("W1109 entitlement silent-catch pin (nudge 10 + meter 9 -> 0)", () => {
  test.each(FILES.map((f) => [path.basename(f), f]))("%s: zero unacknowledged catches", (_name, file) => {
    expect(fs.existsSync(file), `${file} must exist`).toBe(true);
    const findings = auditFile(file);
    expect(findings, `unacknowledged: ${JSON.stringify(findings)}`).toEqual([]);
  });

  test("both files parse (guard against silent parse failure)", () => {
    for (const f of FILES) {
      const ast = espree.parse(fs.readFileSync(f, "utf8"), {
        ecmaVersion: "latest",
        sourceType: "module",
        loc: true,
        range: true,
      });
      expect(ast.type).toBe("Program");
    }
  });
});

/**
 * Single-owner pin: every catch clause in entitlement-nudge.js must route its
 * failure through the bounded-log owner (noteSwallowed / failSoft).
 *
 * Why this exists: the W1109 census only requires a *sentinel comment* or a
 * handler call, so a catch body of `{ return false; }` PASSES the census while
 * destroying the error. Three such sites (paint / init / boot) shipped that
 * way — an init or boot failure was completely invisible in the renderer.
 * This pin closes that hole: the owner must be *called*, not merely implied.
 */
describe("W1109 entitlement single-owner pin (nudge catches -> bounded-log owner)", () => {
  const SRC_FILE = FILES[0];
  const OWNERS = new Set(["noteSwallowed", "failSoft"]);

  function catchesIn(file) {
    const src = fs.readFileSync(file, "utf8");
    const ast = espree.parse(src, { ecmaVersion: "latest", sourceType: "module", loc: true, range: true });
    const out = [];
    (function walk(n) {
      if (!n || typeof n.type !== "string") return;
      if (n.type === "CatchClause") out.push(n);
      for (const k of Object.keys(n)) {
        if (k === "parent") continue;
        const v = n[k];
        if (Array.isArray(v)) {
          for (const c of v) if (c && typeof c.type === "string") walk(c);
        } else if (v && typeof v.type === "string") {
          walk(v);
        }
      }
    })(ast);
    return out;
  }

  function callsOwner(node) {
    let found = false;
    (function w(n) {
      if (found || !n || typeof n.type !== "string") return;
      if (n.type === "CallExpression" && n.callee && n.callee.type === "Identifier" && OWNERS.has(n.callee.name)) {
        found = true;
        return;
      }
      for (const k of Object.keys(n)) {
        if (k === "parent") continue;
        const v = n[k];
        if (Array.isArray(v)) {
          for (const c of v) if (c && typeof c.type === "string") w(c);
        } else if (v && typeof v.type === "string") {
          w(v);
        }
      }
    })(node);
    return found;
  }

  test("the file still has catch clauses (guard against a blind pass)", () => {
    expect(catchesIn(SRC_FILE).length).toBeGreaterThanOrEqual(11);
  });

  test("every catch clause calls the bounded-log owner", () => {
    const offenders = [];
    for (const c of catchesIn(SRC_FILE)) {
      if (!callsOwner(c.body)) offenders.push(c.loc.start.line);
    }
    if (offenders.length) {
      throw new Error(`catches bypassing the bounded-log owner at lines: ${offenders.join(", ")}`);
    }
    expect(offenders).toEqual([]);
  });

  test("the owner bounds the logged message", () => {
    const src = fs.readFileSync(SRC_FILE, "utf8");
    expect(src).toMatch(/function noteSwallowed\(site, e\)/);
    expect(src).toMatch(/slice\(0, 200\)/);
  });
});
