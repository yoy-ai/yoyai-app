/**
 * W1110-A59 pin (silent-catch sweep) — relay-slash-commands.js
 * 4 SILENT sites (re-anchored 2026-11-17 debt 7.5 table lift: now L144/356/368/383 in
 * src/chatroom/relay-slash-command-table.js, bodies byte-verbatim) were classified
 * silent only because `.push()` into "syncResults" / a string concat into
 * "keysMsg" is not in the auditor HANDLER sets. All four degrade to a
 * user-visible message via _sendCommandResponse. Fix = comment-only sentinel
 * alignment, ZERO behavior change (+4 lines, all comments).
 *
 * A59-1  anti-neutering: the four sentinel comments must stay
 * A59-2  census-zero: faithful replay of the real auditor classifier
 *        (espree + deep hasHandler + isHandlerCall + isCounterCapture,
 *        mirrored from scripts/audit-silent-catch.cjs) -> 0 findings
 * A59-3  syntax floor: file must parse cleanly
 */
import { describe, it, expect, beforeAll } from "vitest";
import fs from "fs";
import path from "path";
import { createRequire } from "module";

const require2 = createRequire(import.meta.url);
const espree = require2("espree");

const FILE = path.resolve(__dirname, "../../chatroom/relay-slash-command-table.js"); // re-anchored 2026-11-17 debt 7.5: handler bodies moved here byte-verbatim

const SENTINELS = [
  { line: 144, re: /expected: config read can fail .* designed degrade path/ },
  { line: 356, re: /best-effort: context snapshot is optional .* sync report below/ },
  { line: 368, re: /best-effort: chat-history save is optional .* sync report below/ },
  { line: 383, re: /best-effort: config save is optional .* sync report below/ },
];

// --- faithful mirror of scripts/audit-silent-catch.cjs -----------------------
const HANDLER_MEMBERS = new Set([
  "log",
  "warn",
  "error",
  "info",
  "debug",
  "trace",
  "fatal",
  "verbose",
  "emit",
  "reject",
  "report",
  "capture",
  "track",
  "notify",
  "showToast",
  "handleError",
  "onError",
  "alert",
]);
const HANDLER_CALLEES = new Set([
  "showToast",
  "notify",
  "reportError",
  "handleError",
  "onError",
  "logError",
  "throwError",
  "sendToRenderer",
  "debugLog",
  "reject",
  "resolve",
  "next",
  "done",
  "setFailed",
  "fail",
]);
const COUNTER_NAME_RE = /error|warning|fail|issue|problem|reason|note|skip|corrupt/i;

function isHandlerCall(n) {
  if (!n || n.type !== "CallExpression") return false;
  const c = n.callee;
  if (c.type === "MemberExpression" && c.property && c.property.name === "push") {
    const obj = c.object;
    const nm = obj && (obj.name || (obj.property && obj.property.name) || "");
    if (/error|warning|fail|issue|problem|reason|note|skip/i.test(String(nm))) return true;
  }
  if (c.type === "Identifier") return HANDLER_CALLEES.has(c.name);
  if (c.type === "MemberExpression" && c.property && c.property.name) {
    return HANDLER_MEMBERS.has(c.property.name);
  }
  return false;
}

function isCounterCapture(n) {
  if (!n) return false;
  if (n.type === "UpdateExpression") {
    if (n.operator !== "++") return false;
    return n.argument.type === "Identifier" && COUNTER_NAME_RE.test(n.argument.name);
  }
  if (n.type === "AssignmentExpression" && /^[+*|&]=$/.test(n.operator)) {
    const a = n.left;
    if (a.type === "Identifier") return COUNTER_NAME_RE.test(a.name);
    if (a.type === "MemberExpression" && a.object && a.object.type === "Identifier") {
      return COUNTER_NAME_RE.test(a.object.name);
    }
  }
  return false;
}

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

function walkAst(node, fn) {
  if (!node || typeof node.type !== "string") return;
  fn(node);
  for (const k of Object.keys(node)) {
    const v = node[k];
    if (Array.isArray(v)) {
      for (const c of v) if (c && typeof c.type === "string") walkAst(c, fn);
    } else if (v && typeof v.type === "string") walkAst(v, fn);
  }
}

describe("w1110-a59 relay-slash-commands silent-catch pins", () => {
  let src;
  beforeAll(() => {
    src = fs.readFileSync(FILE, "utf8");
  });

  it("A59-1: four sentinel comments present (anti-neutering)", () => {
    for (const s of SENTINELS) {
      expect(src, `sentinel near L${s.line}`).toMatch(s.re);
    }
  });

  it("A59-2: census-zero — faithful auditor replay finds 0 findings in this file", () => {
    const ast = espree.parse(src, {
      ecmaVersion: "latest",
      sourceType: "script",
      loc: true,
      range: true,
      comment: true,
      ecmaFeatures: { jsx: false },
    });
    const comments = ast.comments || [];
    let catches = 0,
      empty = 0,
      silent = 0;
    walkAst(ast, (node) => {
      if (node.type !== "CatchClause") return;
      catches++;
      const body = node.body && node.body.body ? node.body.body : [];
      const start = node.range ? node.range[0] : 0;
      const end = node.range ? node.range[1] : 0;
      const inner = comments.filter((c) => c.range[0] >= start && c.range[1] <= end);
      const sentinel = inner.some((c) =>
        /rethrow:|intentional|expected|not an error|best-effort|optional|cleanup|non-fatal|safe to ignore/i.test(
          c.value,
        ),
      );
      if (sentinel) return;
      if (body.length === 0) {
        empty++;
        return;
      }
      if (!hasHandler(node.body)) silent++;
    });
    expect(catches).toBeGreaterThan(10); // sanity floor: file has many catches
    expect(empty).toBe(0); // no EMPTY findings
    expect(silent).toBe(0); // no SILENT findings — census-zero pin
  });

  it("A59-3: syntax floor — file parses (espree, 0 errors)", () => {
    expect(() =>
      espree.parse(src, { ecmaVersion: "latest", sourceType: "script", ecmaFeatures: { jsx: false } }),
    ).not.toThrow();
  });
});
