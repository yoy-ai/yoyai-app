/**
 * W1110-A59 contract pins — src/chatroom/relay-context-methods.js silent-catch sweep.
 * Re-based 2026-11-14 (debt queue row 34, score 18 → 0). The previous version pinned the
 * SWALLOW SHAPE: 4 sentinel comment strings had to stay byte-identical inside EMPTY catch
 * bodies. That made the debt a test requirement — the only change that could pay the row
 * turned the suite red. These pins lock the CONTRACT instead, so they stay green while the
 * sink is paid and fire if the payment is reversed.
 */
"use strict";
const fs = require("node:fs");
const path = require("node:path");
const assert = require("node:assert");
const acorn = require("acorn");
// Vocabulary is DERIVED from the audit, never re-typed (helpers/silent-catch-common.js rule).
const { HANDLER_MEMBERS } = require("./helpers/silent-catch-ast");

const FILE = path.join(__dirname, "..", "..", "chatroom", "relay-context-methods.js");
const SRC = fs.readFileSync(FILE, "utf8");
const comments = [];
const AST = acorn.parse(SRC, { ecmaVersion: "latest", locations: true, ranges: true, onComment: comments });
const OWNER = "_ctxTrail";

function walk(node, fn) {
  if (!node || typeof node.type !== "string") return;
  fn(node);
  for (const k of Object.keys(node)) {
    if (k === "parent" || k === "range" || k === "loc") continue;
    const v = node[k];
    if (Array.isArray(v)) v.forEach((c) => walk(c, fn));
    else if (v && typeof v.type === "string") walk(v, fn);
  }
}
const callsIn = (node) => {
  const out = [];
  walk(node, (n) => {
    if (n.type !== "CallExpression") return;
    if (n.callee.type === "Identifier") out.push(n.callee.name);
    else if (n.callee.type === "MemberExpression" && n.callee.property) out.push(n.callee.property.name);
  });
  return out;
};

const CATCHES = [];
walk(AST, (n) => n.type === "CatchClause" && CATCHES.push(n));

test("A59-1: every catch body is a real report (no empty, no comment-only)", () => {
  assert.ok(CATCHES.length >= 10, `expected the module's catch census, found ${CATCHES.length}`);
  for (const c of CATCHES) {
    const body = (c.body && c.body.body) || [];
    const inner = comments.filter((x) => x.range[0] >= c.range[0] && x.range[1] <= c.range[1]);
    assert.ok(
      body.length > 0,
      `line ${c.loc.start.line}: catch body is empty${inner.length ? " (comment-only — a comment is not a report)" : ""}`,
    );
    const calls = callsIn(c.body);
    assert.ok(
      calls.includes(OWNER) || calls.some((n) => HANDLER_MEMBERS.has(n)),
      `line ${c.loc.start.line}: catch reports nothing (calls: ${calls.join(", ") || "none"})`,
    );
  }
});

test("A59-2: single owner — _ctxTrail declared once, logs via logger.debug, detail bounded to 200", () => {
  const decls = [];
  walk(AST, (n) => n.type === "FunctionDeclaration" && n.id && n.id.name === OWNER && decls.push(n));
  assert.strictEqual(decls.length, 1, `expected exactly 1 ${OWNER} declaration, found ${decls.length}`);
  assert.ok(callsIn(decls[0].body).includes("debug"), "owner must report through logger.debug");
  assert.ok(/\.slice\(0, CTX_TRAIL_MAX\)/.test(SRC), "owner must apply the 200-char bound to its detail");
  assert.ok(/CTX_TRAIL_MAX = 200/.test(SRC), "the bound must be a named constant");
});

test("A59-3: auditor parity — 0 EMPTY and 0 SILENT under the auditor's own rules", () => {
  // The auditor credits a same-file *Trail helper only when that helper calls a real
  // handler (a stub named fooTrail still scores SILENT). Mirror it, including the rule.
  const declared = new Set();
  walk(AST, (n) => {
    if ((n.type === "FunctionDeclaration" || n.type === "FunctionExpression") && n.id && /Trail$/.test(n.id.name)) {
      if (callsIn(n.body).some((x) => HANDLER_MEMBERS.has(x))) declared.add(n.id.name);
    }
  });
  const findings = [];
  for (const c of CATCHES) {
    const body = (c.body && c.body.body) || [];
    if (body.length === 0) findings.push(`EMPTY@${c.loc.start.line}`);
    else if (!callsIn(c.body).some((n) => HANDLER_MEMBERS.has(n) || declared.has(n)))
      findings.push(`SILENT@${c.loc.start.line}`);
  }
  assert.deepStrictEqual(findings, [], `auditor would report: ${findings.join(", ")}`);
});

test("A59-4: no catch rethrows — documented fallbacks stay fallbacks", () => {
  for (const c of CATCHES) {
    let rethrows = false;
    walk(c.body, (n) => {
      if (n.type === "ThrowStatement") rethrows = true;
    });
    assert.strictEqual(rethrows, false, `line ${c.loc.start.line}: a best-effort sink must not turn fatal`);
  }
});

test("A59-5: all former silent sites route through the one owner, fallbacks intact", () => {
  for (const s of [
    "checkpoint-transparency",
    "topic-wakeup-path",
    "history-read",
    "clean-exit-flag",
    "mission-md",
    "working-memory-reset",
    "chat-history-unlink",
  ])
    assert.ok(SRC.includes(`"${s}"`), `missing owned site key: ${s}`);
  // The 2 hand-copied bounded-log spellings must not come back (one owner, not 3 spellings).
  assert.strictEqual((SRC.match(/console\.warn\("\[catch\]", _\?\.message/g) || []).length, 0);
  assert.ok(SRC.includes('getPath("memoryContext", this.dataDir)'), "global wakeup path fallback must remain");
  assert.ok(SRC.includes("if (!file || !_fsExists(file)) return;"), "unreadable history must still be skipped"); // re-pinned 2026-11-16 beat0834: existsSync routed through _fsExists single owner (NUL-guarded), same skip semantics
  assert.ok(SRC.includes("i <= 3"), "still exactly 3 topic-scoped backups, never legacy ones");
});

test("A59-6: syntax floor — file stays parseable", () => {
  acorn.parse(SRC, { ecmaVersion: "latest" });
  assert.ok(SRC.length > 8000, "file suspiciously small — wrong file?");
});
