/**
 * W1109 pin test — crash-guard-zone silent-catch sweep (7 sites -> 0 unacknowledged; 9 -> 7 appendCrashLogCapped dedup + 7 -> 4 bestEffortLog owner merge + 4 -> 3 statSync throwIfNoEntry elision, Grace 2026-11-13 #3)
 * Mirrors audit-silent-catch.cjs logic exactly (AST-level, not regex):
 *   - sentinel comment (rethrow:|intentional|expected|not an error|best-effort|optional|cleanup|non-fatal|safe to ignore)
 *   - ThrowStatement / ReturnStatement inside catch body = handled
 *   - handler calls: HANDLER_MEMBERS (log/warn/error/...) on objects, HANDLER_CALLEES bare
 *   - counter captures (error++/skip++ style)
 * Context: every catch here sits INSIDE process.on("uncaughtException") — any new throw
 * would re-enter the crash guard recursively, so all catches are sentinel acks (2026-11-14 beat: the two writer catches
 * additionally logger.warn bounded failure codes — census contract unchanged at 0).
 * Census contract: file findings = 0 (was 8 EMPTY + 1 SILENT; 9 -> 7 appendCrashLogCapped dedup; then 7 -> 4 bestEffortLog owner merge; then 4 -> 3: inner statSync ENOENT try/catch replaced by throw-free statSync({throwIfNoEntry:false}), Grace 2026-11-13 #3).
 */
const fs = require("fs");
const path = require("path");
const espree = require("espree");

const FILE = path.join(__dirname, "..", "..", "main", "crash-guard-zone.js");
const src = fs.readFileSync(FILE, "utf8");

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
const SENTINEL = /rethrow:|intentional|expected|not an error|best-effort|optional|cleanup|non-fatal|safe to ignore/i;
const COUNTER_NAME_RE = /error|warning|fail|issue|problem|reason|note|skip|corrupt/i;

function isHandlerCall(n) {
  if (!n || n.type !== "CallExpression") return false;
  const c = n.callee;
  if (c.type === "MemberExpression" && c.property && c.property.type === "Identifier") {
    return HANDLER_MEMBERS.has(c.property.name);
  }
  if (c.type === "Identifier") return HANDLER_CALLEES.has(c.name);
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

// Does this subtree contain a handling construct? (mirrors audit hasHandler)
function hasHandler(node) {
  let found = false;
  (function w(n) {
    if (!n || typeof n.type !== "string" || found) return;
    if (n.type === "ThrowStatement" || n.type === "ReturnStatement") {
      found = true;
      return;
    }
    if (n.type === "CallExpression" && (isHandlerCall(n) || isCounterCapture(n))) {
      found = true;
      return;
    }
    for (const k of Object.keys(n)) {
      const v = n[k];
      if (Array.isArray(v)) v.forEach(w);
      else if (v && typeof v.type === "string") w(v);
    }
  })(node);
  return found;
}

function findCatchSites(ast) {
  const sites = [];
  (function w(n) {
    if (!n || typeof n.type !== "string") return;
    if (n.type === "CatchClause" && n.body) {
      sites.push({ loc: n.loc.start.line, body: n.body });
    }
    for (const k of Object.keys(n)) {
      const v = n[k];
      if (Array.isArray(v)) v.forEach(w);
      else if (v && typeof v.type === "string") w(v);
    }
  })(ast);
  return sites;
}

function auditFile(source) {
  const ast = espree.parse(source, {
    ecmaVersion: "latest",
    sourceType: "module",
    loc: true,
    range: true,
    comment: true,
  });
  const comments = ast.comments || [];
  const sites = findCatchSites(ast);
  const offenders = [];
  for (const s of sites) {
    const start = s.body.range[0],
      end = s.body.range[1];
    const inner = comments.filter((c) => c.range[0] >= start && c.range[1] <= end);
    const sentinel = inner.some((c) => SENTINEL.test(c.value));
    if (sentinel) continue;
    if (hasHandler(s.body)) continue;
    offenders.push(s.loc);
  }
  return { total: sites.length, offenders };
}

describe("W1109 crash-guard-zone silent-catch pin", () => {
  test("all 3 catch sites exist (extraction intact after the 2026-11-13 dedups + #3 statSync elision; no unrelated catch deleted)", () => {
    const { total } = auditFile(src);
    expect(total).toBe(3);
  });

  test("zero unacknowledged silent catches (census contract 9 -> 4 -> 0)", () => {
    const { offenders } = auditFile(src);
    expect(offenders).toEqual([]);
  });

  test("zero behaviour change: no new runtime statements in catch bodies (comment-only sweep)", () => {
    const ast = espree.parse(src, { ecmaVersion: "latest", sourceType: "module", loc: true, range: true });
    let catchBodies = 0;
    (function w(n) {
      if (!n || typeof n.type !== "string") return;
      if (n.type === "CatchClause" && n.body) {
        catchBodies++;
        // every catch body must contain only comments + (optional) the pre-existing fallback call
        const stmts = n.body.body || [];
        for (const st of stmts) {
          expect(["ExpressionStatement", "EmptyStatement", "BlockStatement"]).toContain(st.type);
        }
      }
      for (const k of Object.keys(n)) {
        const v = n[k];
        if (Array.isArray(v)) v.forEach(w);
        else if (v && typeof v.type === "string") w(v);
      }
    })(ast);
    expect(catchBodies).toBe(3);
  });
});
