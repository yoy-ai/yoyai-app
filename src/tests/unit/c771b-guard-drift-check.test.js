/**
 * [C771b] guard-drift-check detector tests — end-to-end in a temp git repo.
 *
 * The detector (scripts/guard-drift-check.cjs) is the pre-merge tripwire for
 * the #1325/#1326/#1344/#1345 drift-tax class. Until now it had ZERO tests —
 * the tool guarding everyone else was itself unguarded.
 *
 * Fixture: base commit on `main`, ALL drift work on a `feat` branch (PR
 * simulation) — committing drift to main itself would make the detector's
 * `git diff main...HEAD` empty and the test would pass vacuously.
 *
 * Covers:
 *  1. drift detected: source with a real byte-pin guard touched, guard untouched → exit 1
 *  2. clean: import-only guard (no readFileSync+pin assertion) is NOT a pin → exit 0
 *  3. clean: guard itself updated in same commit → exit 0 (the desired workflow)
 *  4. GUARD_DRIFT_WARN=1 → drift found but exit 0 (rollout mode)
 *  5. no pinnable source touched → exit 0
 *  6. behaviour contract: a guard that declares `guard-drift: behaviour-contract <basename>`
 *     for the touched source, and has no strong pin term, is not a pin → exit 0 + honoured line
 *  7. a real pin can never opt out: byteLength / .length) guards that ALSO declare → exit 1
 *  8. the declaration is scoped to the named file: a guard declaring a different basename → exit 1
 */

import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

const DETECTOR = path.join(process.cwd(), "scripts", "guard-drift-check.cjs");

function sh(repo, cmd, opts = {}) {
  return execFileSync("bash", ["-c", cmd], { timeout: 120000, cwd: repo, encoding: "utf8", ...opts });
}

function makeRepo() {
  // NOTE: the byte/char literals below MUST equal the real values of the
  // source on main — guard-drift PROVES staleness (C780), so a made-up number
  // pins nothing and the fixture would assert an already-broken guard.
  const repo = fs.mkdtempSync(path.join(os.tmpdir(), "c771b-drift-"));
  sh(repo, "git init -q && git config user.email t@t && git config user.name t");
  fs.mkdirSync(path.join(repo, "src"), { recursive: true });
  fs.mkdirSync(path.join(repo, "src", "tests", "unit"), { recursive: true });
  fs.writeFileSync(path.join(repo, "src", "widget.js"), "export const v1 = 1;\n");
  fs.writeFileSync(
    path.join(repo, "src", "tests", "unit", "r99-widget-pin.test.js"),
    [
      'import { readFileSync } from "node:fs";',
      'import { it, expect } from "vitest";',
      'const src = readFileSync(new URL("../widget.js", import.meta.url), "utf8");',
      'it("pins widget.js bytes", () => {',
      "  expect(Buffer.byteLength(src)).toBe(21);",
      "});",
    ].join("\n"),
  );
  sh(repo, "git add -A && git commit -qm base && git branch -M main");
  // All drift work happens on a feature branch (PR simulation) — else diff vs base is empty.
  sh(repo, "git checkout -qb feat");
  return repo;
}

function runDetector(repo, env = {}) {
  return spawnSync("node", [DETECTOR], {
    timeout: 120000,
    cwd: repo,
    encoding: "utf8",
    env: { ...process.env, GUARD_DRIFT_BASE: "main", ...env },
  });
}

describe("[C771b] guard-drift-check detector (e2e temp repo)", () => {
  let repo;

  beforeEach(() => {
    repo = makeRepo();
  });
  afterEach(() => {
    fs.rmSync(repo, { recursive: true, force: true });
  });

  it("detects drift: pinned source touched, guard untouched → exit 1", () => {
    fs.writeFileSync(path.join(repo, "src", "widget.js"), "export const v2 = 2; // changed\n");
    sh(repo, "git add -A && git commit -qm touch-src");
    const r = runDetector(repo);
    expect(r.status).toBe(1);
    expect(r.stderr).toMatch(/r99-widget-pin\.test\.js/);
  });

  it("import-only usage is NOT a pin (no false positive)", () => {
    fs.writeFileSync(
      path.join(repo, "src", "tests", "unit", "r98-widget-import.test.js"),
      [
        'import { execFileSync } from "node:child_process";',
        'import { it, expect } from "vitest";',
        'const v = execFileSync("node", ["-e", "console.log(1)"], { timeout: 120000 });',
        'it("uses widget indirectly", () => { expect(String(v)).toContain("1"); });',
      ].join("\n"),
    );
    fs.rmSync(path.join(repo, "src", "tests", "unit", "r99-widget-pin.test.js")); // only the import-only test remains
    fs.writeFileSync(path.join(repo, "src", "widget.js"), "export const v3 = 3;\n");
    sh(repo, "git add -A && git commit -qm src+import-only-test");
    const r = runDetector(repo);
    expect(r.status).toBe(0); // only the import-only test exists; no pin guard → clean
  });

  it("guard updated in same commit → clean (desired workflow)", () => {
    fs.writeFileSync(path.join(repo, "src", "widget.js"), "export const v4 = 4;\n");
    fs.writeFileSync(
      path.join(repo, "src", "tests", "unit", "r99-widget-pin.test.js"),
      'import { readFileSync } from "node:fs";\nimport { it, expect } from "vitest";\nconst src = readFileSync(new URL("../widget.js", import.meta.url), "utf8");\nit("pins new bytes", () => { expect(Buffer.byteLength(src)).toBe(32); });\n',
    );
    sh(repo, "git add -A && git commit -qm src+guard-together");
    expect(runDetector(repo).status).toBe(0);
  });

  it("GUARD_DRIFT_WARN=1 → drift reported but exit 0 (rollout mode)", () => {
    fs.writeFileSync(path.join(repo, "src", "widget.js"), "export const v5 = 5; // warn-mode\n");
    sh(repo, "git add -A && git commit -qm drift-again");
    const r = runDetector(repo, { GUARD_DRIFT_WARN: "1" });
    expect(r.status).toBe(0);
    expect(r.stderr).toMatch(/guard\(s\) pin a touched source file/);
  });

  it("non-pinnable change (README) → clean", () => {
    fs.writeFileSync(path.join(repo, "README.md"), "docs only\n");
    sh(repo, "git add -A && git commit -qm docs");
    expect(runDetector(repo).status).toBe(0);
  });

  // The base fixture's only guard is the byte pin. Each case below swaps in the guards it needs
  // ON MAIN, so that on `feat` only the source changes (the guards are all untouched).
  function guardsOnMain(files) {
    sh(repo, "git checkout -q main");
    fs.rmSync(path.join(repo, "src", "tests", "unit"), { recursive: true });
    fs.mkdirSync(path.join(repo, "src", "tests", "unit"), { recursive: true });
    for (const [name, lines] of Object.entries(files)) {
      fs.writeFileSync(path.join(repo, "src", "tests", "unit", name), lines.join("\n") + "\n");
    }
    sh(repo, "git add -A && git commit -qm guards");
    sh(repo, "git checkout -qb feat2 main");
    fs.writeFileSync(path.join(repo, "src", "widget.js"), "export const v7 = 7; // changed\n");
    sh(repo, "git add -A && git commit -qm touch-src-only");
  }

  const READ_WIDGET = 'const src = readFileSync(new URL("../widget.js", import.meta.url), "utf8");';
  const IMPORTS = ['import { readFileSync } from "node:fs";', 'import { it, expect } from "vitest";'];
  const DECLARE = "// guard-drift: behaviour-contract widget.js";

  it("declared behaviour contract (no strong pin term) is not a pin → exit 0 + honoured line", () => {
    guardsOnMain({
      "r97-behaviour.test.js": [
        ...IMPORTS,
        DECLARE,
        READ_WIDGET,
        'it("cuts v1 out of widget.js and runs it", () => { expect(src.includes("v1")).toBe(true); });',
      ],
    });
    const r = runDetector(repo);
    expect(r.status).toBe(0);
    expect(r.stdout).toMatch(
      /behaviour-contract declared, not a byte\/geometry pin: src\/tests\/unit\/r97-behaviour\.test\.js\s+->\s+src\/widget\.js/,
    );
  });

  it("a real pin can never opt out: byteLength and .length) guards that ALSO declare → exit 1", () => {
    guardsOnMain({
      "r96-bytepin.test.js": [
        ...IMPORTS,
        DECLARE,
        READ_WIDGET,
        'it("pins widget.js bytes", () => { expect(Buffer.byteLength(src)).toBe(21); });',
      ],
      "r95-lenpin.test.js": [
        ...IMPORTS,
        DECLARE,
        READ_WIDGET,
        'it("pins widget.js length", () => { expect(src.length).toBe(21); });',
      ],
    });
    const r = runDetector(repo);
    expect(r.status).toBe(1);
    expect(r.stderr).toMatch(/2 guard\(s\) pin a touched source file/);
    expect(r.stderr).toMatch(/r96-bytepin\.test\.js/);
    expect(r.stderr).toMatch(/r95-lenpin\.test\.js/);
    expect(r.stdout).not.toMatch(/behaviour-contract declared/);
  });

  it("declares a .json contract correctly: `foo.json` must not be captured as `foo.js` → exit 0", () => {
    sh(repo, "git checkout -q main");
    fs.writeFileSync(path.join(repo, "src", "registry.json"), JSON.stringify({ providers: { a: 1 } }) + "\n");
    sh(repo, "git add -A && git commit -qm add-json");
    guardsOnMain({
      "r92-json-behaviour.test.js": [
        ...IMPORTS,
        "// guard-drift: behaviour-contract registry.json",
        'const reg = JSON.parse(readFileSync(new URL("../registry.json", import.meta.url), "utf8"));',
        'it("asserts a schema invariant", () => { expect(Object.keys(reg.providers).includes("a")).toBe(true); });',
      ],
    });
    fs.writeFileSync(path.join(repo, "src", "registry.json"), JSON.stringify({ providers: { a: 2 } }) + "\n");
    sh(repo, "git add -A && git commit -qm touch-json");
    const r = runDetector(repo);
    expect(r.stdout).toMatch(
      /behaviour-contract declared, not a byte\/geometry pin: src\/tests\/unit\/r92-json-behaviour\.test\.js\s+->\s+src\/registry\.json/,
    );
    expect(r.status).toBe(0);
  });

  it("the declaration is scoped to the named file: a guard declaring another basename → exit 1", () => {
    guardsOnMain({
      "r94-otherfile.test.js": [
        ...IMPORTS,
        "// guard-drift: behaviour-contract other.js",
        READ_WIDGET,
        'it("reads widget.js", () => { expect(src.includes("v1")).toBe(true); });',
      ],
    });
    const r = runDetector(repo);
    expect(r.status).toBe(1);
    expect(r.stderr).toMatch(/r94-otherfile\.test\.js/);
  });

  it("an undeclared toBe-only guard is still a pin (rule unchanged for it) → exit 1", () => {
    guardsOnMain({
      "r93-undeclared.test.js": [
        ...IMPORTS,
        READ_WIDGET,
        'it("reads widget.js", () => { expect(src.includes("v1")).toBe(true); });',
      ],
    });
    const r = runDetector(repo);
    expect(r.status).toBe(1);
    expect(r.stderr).toMatch(/r93-undeclared\.test\.js/);
  });
});
