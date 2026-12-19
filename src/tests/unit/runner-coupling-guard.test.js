// runner-coupling-guard.test.js — a node:test file inside the vitest glob is a permanent false red.
//
// WHY (Charles, 2026-11-23 23:45). Three times tonight a green suite still turned the canary red, and every time the cause
// was the same: a file written with `require("node:test")` landed under `src/tests/unit/**`, so vitest collected it and
// reported "No test suite found in file …". That reads as a failing test while nothing was tested:
//   - w1121-desktop-single-owner / -lease-wiring (desktop lease port)
//   - a5-math-katex (KaTeX vendoring)
//   - obw-first-impression (onboarding field report)
// Each time the fix was a manual exclusion, which means the next author pays the same tax. This guard makes the coupling
// visible at commit time instead of at 3am in a canary: every node:test file that the vitest glob would collect MUST be
// named in the vitest exclude list, or this test fails and prints the exact line to add.
//
// It is deliberately a vitest file itself: it must run in the same pass that would otherwise be polluted.

import { describe, it, expect, beforeAll, afterAll } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
// Same detector vitest.config.js uses to build its exclude array — the guard must assert the CONFIG's resolved
// behaviour, not a re-parse of the config text (auto-exclusions are computed, so they never appear as literals).
import {
  nodeTestExcludes,
  nodeTestOnlyFiles,
  isNodeTestOnly,
  stripComments,
} from "../../../vitest.node-test-excludes.js";

const ROOT = path.resolve(__dirname, "..", "..", "..");
const UNIT_DIR = path.join(ROOT, "src", "tests", "unit");
const CONFIG = path.join(ROOT, "vitest.config.js");

function testFiles(dir) {
  const out = [];
  for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) out.push(...testFiles(full));
    else if (entry.name.endsWith(".test.js")) out.push(full);
  }
  return out;
}

function isNodeTest(file) {
  // Strip BOTH comment styles before deciding: several files mention node:test in a header explaining why they use it,
  // and a test that merely documents the other runner must not be classified as one. A file that imports vitest is a
  // vitest file no matter what it mentions in prose.
  const src = fs
    .readFileSync(file, "utf8")
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/^\s*\/\/.*$/gm, "");
  const usesVitest = /require\(\s*["']vitest["']\s*\)|from\s+["']vitest["']/.test(src);
  if (usesVitest) return false;
  // Dual-runner shim: `typeof globalThis.test === "function" ? globalThis.test : require("node:test")` works under BOTH
  // runners, so it is not a coupling problem. Only a file that has no other way to get `test` is.
  if (/globalThis\.(test|describe|it)\b/.test(src)) return false;
  return /require\(\s*["']node:test["']\s*\)|from\s+["']node:test["']/.test(src);
}

describe("runner coupling", () => {
  it("every node:test file under src/tests/unit is excluded from the vitest glob", () => {
    const excluded = nodeTestExcludes();

    const offenders = testFiles(UNIT_DIR)
      .filter((f) => isNodeTestOnly(f))
      .map((f) => path.basename(f))
      .filter((base) => !excluded.includes(`**/src/tests/unit/${base}`));

    expect(
      offenders,
      `These files use node:test but are NOT excluded from the vitest glob, so they report "No test suite found" and read as red.\n` +
        `Do NOT add another literal to vitest.config.js. Fix vitest.node-test-excludes.js so its runner-marker scan catches them:\n` +
        offenders.map((f) => `  ${f}`).join("\n"),
    ).toEqual([]);
  });

  // [un-dark 2026-12-18, the half of window #1220's inverse rule that needs no script-style list] The test above
  // checks "node:test file => excluded". Its inverse - "excluded => runs somewhere else" - needs the list of
  // script-style files that window keeps in scripts/node-script-tests.json. [2026-12-19 mac-noderunner-1219]
  // this tree keeps that list now too, and the whole inverse rule (every literal exclude is node:test-only OR
  // named there) is asserted next to the runner that owns the list: src/tests/unit/run-node-tests.test.js.
  // This half stays here, it needs no list: a LITERAL exclude may not name a file vitest can run - one that imports
  // vitest in code or uses the dual-runner shim - nor a file that does not exist. Measured: w1109-a5-gmail-
  // oauth-timeout-release (it imports vitest) sat behind a literal for 35 days, 5 tests dark.
  it("no literal exclude names a file vitest can run, or a file that does not exist", () => {
    const lines = fs.readFileSync(CONFIG, "utf8").split(/\r?\n/);
    const literal = [];
    let inExclude = false;
    for (const line of lines) {
      if (/exclude:\s*\[/.test(line)) inExclude = true;
      if (!inExclude) continue;
      if (/\.\.\.nodeTestExcludes\(\)/.test(line)) break;
      const m = line.match(/"\*\*\/src\/tests\/unit\/([^"]+\.test\.js)"/);
      if (m) literal.push(m[1]);
    }
    expect(literal.length).toBeGreaterThan(20); // the list was read, not missed
    const offenders = literal.filter((base) => {
      const full = path.join(UNIT_DIR, base);
      if (!fs.existsSync(full)) return true; // a literal that names no file is dead config
      if (isNodeTestOnly(full)) return false; // legitimately excluded: node:test-only, vitest cannot collect it
      const code = stripComments(fs.readFileSync(full, "utf8"));
      const vitestCanRunIt =
        /from\s+["']vitest["']|require\(\s*["']vitest["']\s*\)/.test(code) ||
        /globalThis\.(test|describe|it)\b/.test(code);
      return vitestCanRunIt;
    });
    expect(
      offenders,
      `These files are literally excluded from vitest although vitest can run them (or they do not exist),\n` +
        `so they run under NO runner. Fix: delete the literal in vitest.config.js and make the file green here:\n` +
        offenders.map((f) => `  ${f}`).join("\n"),
    ).toEqual([]);
  });

  // [un-dark 2026-12-18, port of window 9aa725be6 (#1113)] THE OTHER HALF OF THE COUPLING. The test above checks
  // "node:test file => excluded"; it never checked "excluded => really node:test". The detector used to match its
  // markers on the RAW text, so 18 plain vitest files (globals:true) whose HEADER says `(was require("node:test") …)`
  // were classified node:test-only and dropped out of the vitest glob — and under `node` they die with
  // "test is not defined", so they ran under NO runner since the gate landed (2026-11-23). 172 tests, dark for
  // 25 days. The detector is comment-blind now; these pin that.
  describe("the runner-marker detector is comment-blind", () => {
    let tmp;
    beforeAll(() => {
      tmp = fs.mkdtempSync(path.join(os.tmpdir(), "node-test-excludes-"));
    });
    afterAll(() => {
      fs.rmSync(tmp, { recursive: true, force: true });
    });
    const write = (name, src) => {
      fs.writeFileSync(path.join(tmp, name), src, "utf8");
      return path.join(tmp, name);
    };
    const classify = (name, src) => isNodeTestOnly(write(name, src));

    it("stripComments removes line and block comments; keeps a `//` that sits inside a string", () => {
      // the window #1113 sample - same output on both lineages
      expect(
        stripComments(
          '// was require("node:test")\nconst a = 1; // trailing\nconst u = "http://x"; // tail\n/* block require("node:test") */\nconst b = 2;',
        ),
      ).toBe('\nconst a = 1; \nconst u = "http://x"; // tail\n\nconst b = 2;');
    });

    it("a glob inside a line comment (src/tests/unit/**) must not open a phantom block comment", () => {
      // The window shape stripped block comments FIRST, so the "/*" inside the header's glob swallowed
      // everything up to the next "*/" - here the vitest import. Found on this tree in
      // w357-g5b-g5c-bridge-controls.test.js and in this very file.
      const src = [
        "// a file under src/tests/unit/**, so vitest collects it and reports No test suite found",
        'import { test } from "vitest";',
        'const glob = "**/src/tests/unit/x.test.js";',
        'test("mentions require(\\"node:test\\") in a string", () => {});',
        "",
      ].join("\n");
      expect(stripComments(src)).toContain('import { test } from "vitest";');
      expect(isNodeTestOnly(write("glob-hdr.test.js", src))).toBe(false);
    });

    it("a block comment is one comment: a line that looks like a line comment inside it does not cut it short", () => {
      const src = [
        "/*",
        "// looks like a line comment, and holds the close */",
        'const test = require("node:test");',
        'test("t", () => {});',
        "codeAfter(); /* one */ more(); /* two */ end();",
        "",
      ].join("\n");
      expect(stripComments(src)).toContain('const test = require("node:test");');
      expect(stripComments(src)).toContain("codeAfter();  more();  end();");
      expect(isNodeTestOnly(write("blk-close.test.js", src))).toBe(true);
    });

    it("a file that merely MENTIONS node:test in a comment is a vitest file - it is NOT excluded", () => {
      // the exact shape of the 18: header line + vitest globals, no vitest import
      expect(
        classify(
          "hdr.test.js",
          '// was require("node:test") — vitest cannot collect node:test suites\ndescribe("x", () => { it("y", () => {}); });\n',
        ),
      ).toBe(false);
      expect(classify("blk.test.js", '/*\n * require("node:test") was here\n */\ndescribe("x", () => {});\n')).toBe(
        false,
      );
      expect(classify("tail.test.js", 'const a = 1; // see require("node:test")\ndescribe("x", () => {});\n')).toBe(
        false,
      );
    });

    it("a real import in CODE is still excluded - comment-blindness must not open the other leak", () => {
      expect(classify("real.test.js", 'const test = require("node:test");\ntest("t", () => {});\n')).toBe(true);
      expect(classify("esm.test.js", 'import test from "node:test";\ntest("t", () => {});\n')).toBe(true);
      // a `//` inside a string literal is not a comment, so an import on that line is CODE
      expect(classify("str.test.js", 'const u = "http://x"; const test = require("node:test");\n')).toBe(true);
    });

    it("every excluded file imports node:test in CODE, and nothing else is excluded", () => {
      const all = fs
        .readdirSync(UNIT_DIR)
        .filter((n) => n.endsWith(".test.js"))
        .map((n) => path.join(UNIT_DIR, n));
      const excluded = new Set(nodeTestOnlyFiles(UNIT_DIR).map((f) => path.basename(f)));
      for (const f of all) {
        const code = stripComments(fs.readFileSync(f, "utf8"));
        const importsNodeTest = /require\(\s*["']node:test["']\s*\)|from\s+["']node:test["']/.test(code);
        const importsVitest = /from\s+["']vitest["']|require\(\s*["']vitest["']\s*\)/.test(code);
        const hasShim = /globalThis\.(test|describe|it)\b/.test(code);
        expect(excluded.has(path.basename(f)), path.basename(f)).toBe(importsNodeTest && !importsVitest && !hasShim);
      }
    });

    it("regression: the 18 suites that ran nowhere are vitest files again (all 18 named)", () => {
      const back = [
        "w5a-deepseek.test.js",
        "w5b-zai.test.js",
        "w5c-xai.test.js",
        "w5d-mistral.test.js",
        "w5e-qwen.test.js",
        "w5f-moonshot.test.js",
        "w5g-minimax.test.js",
        "w5h-turbo-crowd.test.js",
        "w5i-cn-crowd.test.js",
        "w5j-perplexity.test.js",
        "w5k-ollama.test.js",
        "w5l-amazon.test.js",
        "w1-provider-native.test.js",
        "w3-cache-unblock.test.js",
        "w4-anthropic-refine.test.js",
        "w6-think-replay.test.js",
        "audit-unref-member-pins.test.js",
        "w1110-a134-runtime-lifecycle-kill-visibility.test.js",
      ];
      const excluded = nodeTestExcludes();
      for (const name of back) {
        // exists (the pin cannot rot into a vacuous pass), is NOT node:test-only, is NOT excluded
        expect(fs.existsSync(path.join(UNIT_DIR, name)), name).toBe(true);
        expect(isNodeTestOnly(path.join(UNIT_DIR, name)), name).toBe(false);
        expect(excluded.includes(`**/src/tests/unit/${name}`), name).toBe(false);
      }
      // …and the real node:test files stay on the other side of the gate
      for (const name of ["orphan-sweep.test.js", "a5-math-katex.test.js", "obw-first-impression.test.js"]) {
        expect(isNodeTestOnly(path.join(UNIT_DIR, name)), name).toBe(true);
      }
    });
  });
});
