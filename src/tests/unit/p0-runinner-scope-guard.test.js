/**
 * [P0 2026-10-27] Static guard for the "extraction broke the closure" class.
 *
 * C390 (1ff15be0) moved the per-topic abort registration out of `run(opts)`
 * into `_runInner({ … })` but carried the `opts && opts.topicId` expression
 * with it. `_runInner` destructures its argument — there is no `opts` binding
 * in that scope, so the line threw `ReferenceError: opts is not defined` on
 * every single turn and was only caught by the outer catch, surfacing as
 * "⚠️ AI error: opts is not defined" (all 9 fleet agents, AME3 heartbeats
 * included). No unit test executed that line: the suite was green while
 * production turns were dead.
 *
 * This test reads the real source and asserts that `_runInner` — a scope that
 * destructures its options object — never references a bare `opts`.
 */
const fs = require("fs");
const path = require("path");
const espree = require("espree");

const AGENT = path.resolve(__dirname, "../../runtime/sdk/agent.js"); // [u209 split] agent code = agent.js facade + agent-run-inner.js — guards read the union
const AGENT_RI = path.resolve(__dirname, "../../runtime/sdk/agent-run-inner.js");

function loadAst() {
  // [C602 fix] #992 revived the split: agent.js facade re-declares `logger`, so concatenating
  // both files throws "Identifier 'logger' has already been declared". The run body lives in
  // agent-run-inner.js - parse that alone for AST work (raw-text union checks are unaffected).
  const src = fs.readFileSync(AGENT_RI, "utf8");
  const ast = espree.parse(src, {
    ecmaVersion: "latest",
    sourceType: "script",
    loc: true,
    range: true,
    comment: true,
  });
  return { src, ast };
}

function findMethodRange(ast, name) {
  let hit = null;
  const visit = (node) => {
    if (!node || typeof node !== "object" || hit) return;
    if (node.type === "FunctionDeclaration" && node.id && node.id.name === name && node.params) {
      hit = { node, params: node.params };
      return;
    }
    if (
      (node.type === "MethodDefinition" || node.type === "Property") &&
      node.key &&
      (node.key.name === name || node.key.value === name) &&
      node.value &&
      (node.value.type === "FunctionExpression" || node.value.type === "ArrowFunctionExpression")
    ) {
      hit = { node: node.value, params: node.value.params };
      return;
    }
    for (const k of Object.keys(node)) {
      const v = node[k];
      if (Array.isArray(v)) v.forEach(visit);
      else if (v && typeof v === "object" && typeof v.type === "string") visit(v);
    }
  };
  visit(ast);
  return hit;
}

function stripComments(src, comments, start, end) {
  const inside = comments
    .filter((c) => c.range[0] >= start && c.range[1] <= end)
    .sort((a, b) => b.range[0] - a.range[0]);
  let out = src.slice(start, end);
  for (const c of inside) {
    const s = c.range[0] - start;
    const e = c.range[1] - start;
    out = out.slice(0, s) + " ".repeat(e - s) + out.slice(e);
  }
  return out;
}

test("_runInner destructures its options — it must never reference a bare `opts`", () => {
  const { src, ast } = loadAst();
  // [C602 fix] #992 revived the u209 split: the run body is a module-scope
  // `function runInner(opts)` in agent-run-inner.js, not a `_runInner` class method.
  const found = findMethodRange(ast, "_runInner") || findMethodRange(ast, "runInner");
  expect(found).toBeTruthy();

  const body = stripComments(src, ast.comments || [], found.node.range[0], found.node.range[1]);
  const bareOpts = body.match(/(^|[^.\w$])opts\b/g) || [];
  expect(bareOpts).toEqual([]);
});

/**
 * [P3-14 2026-10-27] This file `require("espree")` directly, but espree only
 * ever arrived as eslint's hoisted transitive dependency — nothing in
 * package.json declared it. A fresh `npm ci` on a machine where eslint changes
 * parser (or hoisting differs) would leave the require unresolvable, and this
 * P0 guard would die at load time instead of guarding. Pin the declaration.
 */
test("espree is declared in package.json devDependencies, not inherited by hoisting", () => {
  const pkg = JSON.parse(fs.readFileSync(path.resolve(__dirname, "../../../package.json"), "utf8"));
  expect((pkg.devDependencies || {}).espree).toMatch(/^\^?11\./);
  expect((pkg.optionalDependencies || {}).espree).toBeUndefined();
});

test("per-topic abort registration is bound to topicContext, not opts", () => {
  const src = fs.readFileSync(AGENT, "utf8") + "\n" + fs.readFileSync(AGENT_RI, "utf8");
  expect(src).not.toMatch(/registerTopicAbort\(this,\s*opts\b/);
  expect(src).toMatch(/registerTopicAbort\(this,\s*topicContext\s*&&\s*topicContext\.id/);
});
