// w351 — the two custom YOY ESLint rules must actually FIRE, and stay wired.
//
// WHY (2026-11-09 03:51 tick): eslint.config.js registers two hand-written rules
// as "error" on src/**/*.js (yoy/no-hardcoded-data-paths, yoy/no-stale-dir-names).
// Measured, not assumed:
//   `git grep -l 'no-hardcoded-data-paths|no-stale-dir-names' src/tests scripts tests`
//   returns ONE hit total — src/tests/unit/paths.test.js:161, and that hit is a
//   COMMENT, not an assertion. So both rules had ZERO test coverage: a refactor
//   that returns `{}` early, renames the rule id, or drops the plugin
//   registration would leave every commit green while the rule silently stopped
//   enforcing. That is the same false-green class as the lint-staged comment
//   that claimed scripts/guards already syntax-checked the repo (03:39 tick) and
//   the `node --check a.js b.js` batching bug (02:20 tick).
//
// What this pins:
//   1. each rule REPORTS on its banned shape (positive control — the only
//      evidence a lint rule is alive)
//   2. each rule stays SILENT on the approved shape (negative control — stops a
//      "always report" rule from passing the positive control)
//   3. eslint.config.js keeps both rules registered as "error" on src/**/*.js
//      with the `yoy` plugin bound to eslint-rules/index.js (owner drift)
//
// Deliberately NOT pinned: path.resolve(<dataDir>, "literal"). Measured this
// tick across all 2566 tracked src/**/*.js files = 0 occurrences, so widening
// the rule's matcher would be churn with no real coverage gain. If that ever
// changes, add the case here first.

import { describe, it, expect } from "vitest";
import { Linter } from "eslint";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const yoyRules = require("../../../eslint-rules/index.js");
const eslintConfig = require("../../../eslint.config.js");

/** Run one yoy rule over `code`, return the reported messages. */
function lint(code, ruleId) {
  const linter = new Linter();
  return linter.verify(
    code,
    {
      plugins: { yoy: yoyRules },
      languageOptions: { ecmaVersion: 2022, sourceType: "commonjs" },
      rules: { [`yoy/${ruleId}`]: "error" },
    },
    "fixture.js",
  );
}

/** Find the flat-config block that registers the `yoy` plugin. */
function yoyBlock() {
  const blocks = Array.isArray(eslintConfig) ? eslintConfig : [eslintConfig];
  return blocks.find((b) => b && b.plugins && b.plugins.yoy);
}

describe("w351 custom eslint rules — plugin export shape", () => {
  it("exports both rule ids under a flat-config plugin object", () => {
    expect(yoyRules).toBeTypeOf("object");
    expect(yoyRules.rules).toBeTypeOf("object");
    expect(Object.keys(yoyRules.rules).sort()).toEqual(["no-hardcoded-data-paths", "no-stale-dir-names"]);
    // flat config needs meta.name on the plugin object or ESLint warns/no-ops
    // the whole plugin namespace.
    expect(yoyRules.meta && yoyRules.meta.name).toBeTruthy();
  });
});

describe("w351 yoy/no-hardcoded-data-paths — fires, and only on the banned shape", () => {
  it("REPORTS path.join(DATA_DIR, 'literal')", () => {
    const msgs = lint('const p = path.join(DATA_DIR, "mem.json");', "no-hardcoded-data-paths");
    expect(msgs).toHaveLength(1);
    expect(msgs[0].message).toContain("Hardcoded data path");
    expect(msgs[0].message).toContain("getPath(");
  });

  it("REPORTS path.join(this.dataDir, 'literal')", () => {
    const msgs = lint('const p = path.join(this.dataDir, "x.json");', "no-hardcoded-data-paths");
    expect(msgs).toHaveLength(1);
  });

  it("REPORTS path.join(userDataPath, 'literal')", () => {
    const msgs = lint('const p = path.join(userDataPath, "a.json");', "no-hardcoded-data-paths");
    expect(msgs).toHaveLength(1);
  });

  it("SILENT on the approved getPath() form", () => {
    const msgs = lint('const p = path.join(getPath("memories", DATA_DIR), "x.json");', "no-hardcoded-data-paths");
    expect(msgs).toHaveLength(0);
  });

  it("SILENT when the joined segment is a variable, not a literal", () => {
    const msgs = lint("const p = path.join(DATA_DIR, name);", "no-hardcoded-data-paths");
    expect(msgs).toHaveLength(0);
  });
});

describe("w351 yoy/no-stale-dir-names — fires, and only on pre-v3 names", () => {
  const STALE = ["user_memories", "user_works", "knowledge-input", "generated_images", "agent-traces"];

  for (const name of STALE) {
    it(`REPORTS stale dir '${name}'`, () => {
      const msgs = lint(`const p = path.join(dataDir, "${name}");`, "no-stale-dir-names");
      expect(msgs).toHaveLength(1);
      expect(msgs[0].message).toContain("Stale directory");
    });
  }

  it("REPORTS a stale name in a later argument position, not just the second", () => {
    const msgs = lint('const p = path.join(root, "sub", "user_memories");', "no-stale-dir-names");
    expect(msgs).toHaveLength(1);
  });

  it("SILENT on the post-v3 replacement form", () => {
    const msgs = lint('const p = path.join(getPath("memories", dataDir), "a.json");', "no-stale-dir-names");
    expect(msgs).toHaveLength(0);
  });

  it("SILENT on non-path.join strings that merely contain a stale word", () => {
    const msgs = lint('const label = "user_memories";', "no-stale-dir-names");
    expect(msgs).toHaveLength(0);
  });
});

describe("w351 eslint.config.js wiring — owner drift", () => {
  it("registers both yoy rules as error on src/**/*.js", () => {
    const block = yoyBlock();
    expect(block, "no flat-config block binds the `yoy` plugin").toBeTruthy();
    expect(block.files).toEqual(["src/**/*.js"]);
    expect(block.rules["yoy/no-hardcoded-data-paths"]).toBe("error");
    expect(block.rules["yoy/no-stale-dir-names"]).toBe("error");
  });

  it("binds the yoy plugin to the same rule modules this test exercises", () => {
    const block = yoyBlock();
    expect(block.plugins.yoy.rules["no-hardcoded-data-paths"]).toBe(yoyRules.rules["no-hardcoded-data-paths"]);
    expect(block.plugins.yoy.rules["no-stale-dir-names"]).toBe(yoyRules.rules["no-stale-dir-names"]);
  });
});
