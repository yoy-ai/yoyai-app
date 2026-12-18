// W1109 pin: skills-mcp.js silent-catch 15 sites (14 SILENT + 1 EMPTY) -> 0 (lane fix/skills-mcp-silent-catch)
// Mirrors scripts/audit-silent-catch.cjs scoring: EMPTY = catch body has zero statements,
// SILENT = statements but no handler member/callee, inner sentinel comment -> acknowledged.

const espree = require("espree");
const fs = require("fs");
const path = require("path");
const SRC = path.resolve(__dirname, "../../renderer/js/skills-mcp.js");
const src = fs.readFileSync(SRC, "utf8");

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

function scan(node, cb, parentName) {
  if (!node || typeof node.type !== "string") return;
  let name = parentName;
  if (node.type === "FunctionDeclaration" && node.id?.name) name = node.id.name;
  for (const key of Object.keys(node)) {
    if (key === "loc" || key === "range") continue;
    const v = node[key];
    if (Array.isArray(v)) {
      for (const c of v) scan(c, cb, name);
    } else if (v && typeof v.type === "string") scan(v, cb, name);
  }
  if (node.type === "CatchClause") cb(node, name);
}

function hasHandler(body) {
  let found = false;
  const walkStmts = (n) => {
    if (!n || typeof n.type !== "string" || found) return;
    if (n.type === "CallExpression") {
      const callee = n.callee;
      if (callee?.type === "MemberExpression") {
        const prop = callee.property?.name || callee.property?.value;
        if (prop && HANDLER_MEMBERS.has(prop)) found = true;
      } else if (callee?.type === "Identifier" && HANDLER_CALLEES.has(callee.name)) found = true;
    }
    for (const key of Object.keys(n)) {
      if (key === "loc" || key === "range") continue;
      const v = n[key];
      if (Array.isArray(v)) {
        for (const c of v) walkStmts(c);
      } else if (v && typeof v.type === "string") walkStmts(v);
    }
  };
  for (const s of body.body || []) walkStmts(s);
  return found;
}

function score() {
  const ast = espree.parse(src, { ecmaVersion: "latest", sourceType: "script", loc: true, range: true, comment: true });
  const comments = ast.comments || [];
  const findings = [];
  scan(
    ast,
    (node, fnName) => {
      const body = node.body && node.body.body ? node.body.body : [];
      const start = node.range[0],
        end = node.range[1];
      const inner = comments.filter((c) => c.range[0] >= start && c.range[1] <= end);
      const sentinel = inner.some((c) =>
        /rethrow:|intentional|expected|not an error|best-effort|optional|cleanup|non-fatal|safe to ignore/i.test(
          c.value,
        ),
      );
      if (sentinel) return;
      if (body.length === 0) findings.push({ line: node.loc.start.line, fn: fnName, kind: "EMPTY" });
      else if (!hasHandler(node.body)) findings.push({ line: node.loc.start.line, fn: fnName, kind: "SILENT" });
    },
    null,
  );
  return findings;
}

describe("W1109 skills-mcp silent-catch pin", () => {
  it("has zero EMPTY/SILENT unacknowledged catch sites (was 14 SILENT + 1 EMPTY)", () => {
    const findings = score();
    expect(findings).toEqual([]);
  });

  it("keeps both degradation trails anchored (edition slots + tool stats)", () => {
    // [2026-11-11 re-anchor] b41 (ad383f192) evolved the W1109 comment-only
    // sentinels into real console trails tagged [Skills&MCP] — strictly more
    // visible. Pin the b41 contract.
    // [2026-11-13 re-pin C988] 82420952a (marketplace removal, Boss directive)
    // normalized this file's quotes to double-quote style. Trail semantics
    // unchanged — decouple quote style, keep the tagged-trail contract.
    expect(src).toMatch(/console\.warn\(["']\[Skills&MCP\] slot info probe failed — using edition defaults:["']/);
    expect(src).toMatch(/console\.error\(["']\[Skills&MCP\] toolPluginUpdateStats:["']/);
  });

  it("acknowledges the 10 user-facing toast catches and 3 DOM error banners", () => {
    // [2026-11-11 re-anchor] b41 replaced the comment-only acknowledgements
    // with actual console.error trails at every user-facing handler site.
    const trails = (src.match(/console\.error\(["']\[Skills&MCP\]/g) || []).length;
    expect(trails).toBe(14);
  });
});
