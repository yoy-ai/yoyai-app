/**
 * silent-catch-ast.js — single owner for the AST-level W1109 catch census.
 *
 * [David debt 2026-11-14] Six w1109-*-silent-catch pins (backup-handlers,
 * boot-migrations, boot-workspace, config-store, nerve-bus, smart-router) each
 * hand-copied the same 58-line espree harness: HANDLER_MEMBERS/HANDLER_CALLEES/
 * SENTINEL/COUNTER_NAME_RE, isHandlerCall/isCounter/hasHandledNode/findCatches,
 * plus the parse + range-sentinel filter. Nothing owned the shape, so a change
 * to the audit vocabulary only reached the copies someone remembered to edit.
 * Drift was already visible at lift time: a 19th sibling had renamed
 * isCounter -> isCounterCapture, and four copies had dropped the counter rule
 * entirely while still claiming to "mirror audit-silent-catch.cjs exactly".
 *
 * Vocabulary is DERIVED from scripts/audit-silent-catch.cjs, never re-typed —
 * same discipline as helpers/silent-catch-common.js. COUNTER_NAME_RE is the one
 * rule the audit does not export, so it is owned here (one copy, not six).
 *
 * Divergence kept ON PURPOSE (this pin preserved byte-for-byte, not tightened):
 *  - isCounter here credits ANY UpdateExpression on a problem-named identifier;
 *    the audit narrows to operator === "++" and also accepts compound assign.
 *    The pin stays the weaker of the two so it can never false-red a sanctioned
 *    fix — census pins are a floor, not a second audit.
 *  - no *Trail helper whitelist (the audit has one); these pins never had it.
 */
const fs = require("fs");
const espree = require("espree");

// Requiring the audit does NOT run it: its CLI walk is gated on
// `require.main !== module`, and it exports vocabulary only.
const { SENTINEL_RE, HANDLER_MEMBERS, HANDLER_CALLEES, onceLogOwnerVerified, warnOnceOwnerVerified } = require("../../../../scripts/audit-silent-catch.cjs");

// [2026-11-24 02:50] Per-file credit for the two SHARED bounded log owners.
// The audit stopped crediting these by bare name (a stub `once-log` could
// bootstrap a swallow to clean — w1117/w1118 negative controls). A pin that
// only reads the vocabulary must apply the same gate, or it lies in the
// opposite direction and re-reds a sanctioned fix:
//   noteOnce    -> only when this file requires once-log AND the owner body verifies
//   yoyWarnOnce -> renderer global; only when warn-once.js body verifies
let FILE_EXTRA_CALLEES = new Set();
function fileExtraCallees(src) {
  const extra = new Set();
  if (onceLogOwnerVerified() && /require\(\s*['"][^'"]*once-log(?:\.js)?['"]\s*\)/.test(src)) extra.add("noteOnce");
  if (warnOnceOwnerVerified()) extra.add("yoyWarnOnce");
  return extra;
}
const _hasCallee = (name) => HANDLER_CALLEES.has(name) || FILE_EXTRA_CALLEES.has(name);
const _hasMember = (name) => HANDLER_MEMBERS.has(name) || FILE_EXTRA_CALLEES.has(name);

const COUNTER_NAME_RE = /error|warning|fail|issue|problem|reason|note|skip|corrupt/i;

function isHandlerCall(n) {
  if (!n || n.type !== "CallExpression") return false;
  const c = n.callee;
  if (c.type === "MemberExpression" && c.property && c.property.type === "Identifier") {
    return _hasMember(c.property.name);
  }
  if (c.type === "Identifier") return _hasCallee(c.name);
  return false;
}

function isCounter(n) {
  if (!n || n.type !== "UpdateExpression") return false;
  const a = n.argument;
  return a.type === "Identifier" && COUNTER_NAME_RE.test(a.name);
}

// Mirror the real audit: sentinel comments are collected by RANGE anywhere
// inside the catch node (not attached to statements), and handler detection
// walks the whole subtree (a console.log inside an if counts).
function hasHandledNode(node) {
  if (!node || typeof node.type !== "string") return false;
  if (node.type === "ThrowStatement" || node.type === "ReturnStatement") return true;
  if (node.type === "ExpressionStatement" && (isHandlerCall(node.expression) || isCounter(node.expression)))
    return true;
  for (const k of Object.keys(node)) {
    const v = node[k];
    if (k === "loc" || k === "range" || k === "parent") continue;
    if (Array.isArray(v)) {
      for (const c of v) if (c && typeof c.type === "string" && hasHandledNode(c)) return true;
    } else if (v && typeof v.type === "string" && hasHandledNode(v)) return true;
  }
  return false;
}

function findCatches(node, out) {
  if (!node || typeof node.type !== "string") return;
  if (node.type === "CatchClause" && node.body) out.push(node);
  for (const k of Object.keys(node)) {
    const v = node[k];
    if (Array.isArray(v)) v.forEach((c) => findCatches(c, out));
    else if (v && typeof v.type === "string") findCatches(v, out);
  }
}

/**
 * Census one file. Returns { src, total, unhandled } where `unhandled` holds
 * the offending CatchClause nodes (tests map them to `L<line>` for the diff).
 */
function unhandledCatches(filePath) {
  const src = fs.readFileSync(filePath, "utf8");
  const ast = espree.parse(src, { ecmaVersion: 2022, comment: true, loc: true, range: true });
  FILE_EXTRA_CALLEES = fileExtraCallees(src);
  const comments = ast.comments || [];
  const catches = [];
  findCatches(ast, catches);
  const unhandled = catches.filter((c) => {
    // sentinel comments by range, exactly like audit-silent-catch.cjs
    const start = c.range ? c.range[0] : 0;
    const end = c.range ? c.range[1] : 0;
    const innerComments = comments.filter((cm) => cm.range[0] >= start && cm.range[1] <= end);
    if (innerComments.some((cm) => SENTINEL_RE.test(cm.value))) return false;
    return !hasHandledNode(c.body);
  });
  return { src, total: catches.length, unhandled };
}

module.exports = { unhandledCatches, SENTINEL_RE, HANDLER_MEMBERS, HANDLER_CALLEES, isHandlerCall, fileExtraCallees };
