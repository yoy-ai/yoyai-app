/**
 * [P0 2026-10-26] TDZ declaration-order guard.
 *
 * Maps 1:1 to a live production outage: `src/runtime/sdk/agent.js` declared
 * `const { detectStuckLoop } = require("./stuck-loop-detector")` at L1807 —
 * the bottom of `SDKAgent#_runInner` — while two closures defined ABOVE it in
 * the same method body called it during `streamText()` (L1432):
 *
 *   stopWhen    (L1074) -> detectStuckLoop                at L1102
 *   prepareStep (L1161) -> detectTrueRepeatNudge          at L1229
 *   prepareStep (L1161) -> detectReadOnlyStagnationNudge  at L1231
 *
 * Both closures fire BEFORE L1807 executes, so every tool loop died with
 * `ReferenceError: Cannot access 'detectStuckLoop' before initialization`.
 * The AME C332/C347/C333 extractions moved the calls but left the
 * `const { … } = require(…)` lines behind at their old sites, and the
 * formatter flattened them to column 0 — which made them look like module
 * scope in review. (Mini2 hotfixed 1 of the 3 on a local branch; main kept
 * all 3.)
 *
 * Why ESLint's stock `no-use-before-define` is not enough: with
 * `variables: true` it also flags module-scope `const`s declared later in the
 * file, which are perfectly safe (the module body finishes before any method
 * runs) — 4 false positives on agent.js alone. This guard resolves each
 * reference through the real scope manager and only reports when the binding
 * lives in a FUNCTION scope, i.e. where execution order is genuinely
 * declaration-order.
 *
 * Two references in agent.js are allow-listed: they sit inside deferred stream
 * callbacks that only run after the declaration line. They are fragile but not
 * live bugs; fixing them is a separate refactor, not a hotfix.
 */
const assert = require("assert");
const fs = require("fs");
const path = require("path");
const { Linter } = require("eslint");

const ROOT = path.resolve(__dirname, "../../..");
const SCAN_ROOT = path.join(ROOT, "src/runtime");

/** name@file -> why it is tolerated (deferred callback, runs after the decl). */
const ALLOW = new Map([]);

function walk(dir, out = []) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const p = path.join(dir, e.name);
    if (e.isDirectory()) walk(p, out);
    else if (e.name.endsWith(".js")) out.push(p);
  }
  return out;
}

const linter = new Linter();
const cfg = {
  languageOptions: { ecmaVersion: 2022, sourceType: "script" },
  plugins: {
    tdz: {
      rules: {
        order: {
          create(context) {
            return {
              "Program:exit"() {
                const sm = context.sourceCode.scopeManager;
                for (const scope of sm.scopes) {
                  for (const ref of scope.references) {
                    const v = ref.resolved;
                    if (!v || !v.defs || v.defs.length !== 1) continue;
                    const def = v.defs[0];
                    if (def.type !== "Variable") continue;
                    // Module scope completes before any function body runs -> safe.
                    if (v.scope.type === "module" || v.scope.type === "global") continue;
                    const declLine = def.name.loc.start.line;
                    const useLine = ref.identifier.loc.start.line;
                    if (useLine >= declLine) continue;
                    context.report({
                      node: ref.identifier,
                      message: `{{name}}|{{use}}|{{decl}}`,
                      data: { name: ref.identifier.name, use: useLine, decl: declLine },
                    });
                  }
                }
              },
            };
          },
        },
      },
    },
  },
  rules: { "tdz/order": "error" },
};

function scan() {
  const out = [];
  for (const file of walk(SCAN_ROOT)) {
    const rel = path.relative(ROOT, file);
    let src;
    try {
      src = fs.readFileSync(file, "utf8");
    } catch {
      continue;
    }
    let msgs;
    try {
      msgs = linter.verify(src, cfg, { filename: file });
    } catch {
      continue; // unparsable file — other guards own that failure
    }
    for (const m of msgs) {
      if (m.ruleId !== "tdz/order") continue;
      const [name, use, decl] = m.message.replace(/^\{\{|\}\}$/g, "").split("|");
      out.push({ file: rel, name, use: Number(use), decl: Number(decl) });
    }
  }
  return out;
}

describe("TDZ declaration-order guard (agent.js L1807 outage)", () => {
  it("reports no function-scope use-before-declaration in src/runtime", () => {
    const hits = scan().filter((h) => !ALLOW.has(`${h.name}@${h.file}`));
    const rendered = hits.map((h) => `  ${h.file}:${h.use}  ${h.name}() runs before its const at L${h.decl}`);
    assert.deepStrictEqual(
      hits.map((h) => h.name).sort(),
      [],
      `\n${hits.length} TDZ hazard(s) — these throw "Cannot access 'x' before initialization" at RUNTIME, not at load:\n${rendered.join("\n")}\n\nFIX: move the \`const { … } = require(…)\` to module top level.\n`,
    );
  });

  it("allow-list stays honest — each entry still exists and is still ordered backwards", () => {
    const all = scan();
    for (const key of ALLOW.keys()) {
      const [name, file] = key.split("@");
      const hit = all.find((h) => h.name === name && h.file === file);
      assert.ok(
        hit,
        `stale allow-list entry ${key} — the hazard is gone, delete the entry so future regressions are caught`,
      );
    }
  });

  it("the three outage identifiers are required at module scope, not inside _runInner", () => {
    const src = fs.readFileSync(path.join(ROOT, "src/runtime/sdk/agent.js"), "utf8");
    const lines = src.split("\n");
    for (const name of ["detectStuckLoop", "detectTrueRepeatNudge", "detectReadOnlyStagnationNudge"]) {
      const declIdx = lines.findIndex((l) => new RegExp(`const \\{[^}]*\\b${name}\\b|\\b${name},?\\s*$`).test(l));
      assert.ok(declIdx >= 0, `${name} must be destructured from a require()`);
      assert.ok(
        declIdx < 200,
        `${name} must be declared near module top (found at L${declIdx + 1}) — a late \`const\` inside _runInner is exactly the L1807 outage`,
      );
    }
  });
});
