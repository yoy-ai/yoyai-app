/**
 * OPS scanners — single-file-arg acceptance (row: drain:pr4649-testnames → fallback #4641)
 *
 * PR #4641 ships three files with ZERO coverage: ops/scan-success-after-catch.py,
 * ops/scan-unchecked-ipc.py and ops/fixtures/scanner-acceptance-fixture.js.
 *
 * The PR's whole claim is "the scanners accept a single-file PATH argument"
 * (previously they only walked a directory). These tests do not read the source
 * and assert on regexes — they spawn the real python3 scanners against the real
 * fixture and assert on stdout + exit code, so a refactor may move code freely
 * but cannot silently drop the single-file path, nor turn a refused path into a
 * fake clean zero.
 *
 * RED on merge-base `91d678602` (all three files absent → every spawn fails).
 * GREEN on head `c0d67205b`.
 */
import { describe, it, expect } from "vitest";
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.resolve(HERE, "..", "..", "..");
const SAC = path.join(ROOT, "ops", "scan-success-after-catch.py");
const UIPC = path.join(ROOT, "ops", "scan-unchecked-ipc.py");
const FIXTURE = path.join(ROOT, "ops", "fixtures", "scanner-acceptance-fixture.js");
const FIXTURE_REL = path.join("ops", "fixtures", "scanner-acceptance-fixture.js");

const run = (script, args) => {
  const r = spawnSync("python3", [script, ...args], { cwd: ROOT, encoding: "utf8" });
  return { rc: r.status, out: r.stdout || "", err: r.stderr || "" };
};

describe("OPS scanners accept a single-file PATH (PR #4641)", () => {
  it("both scanners and the acceptance fixture ship on this branch (RED on base: files absent)", () => {
    expect(existsSync(SAC), "ops/scan-success-after-catch.py missing").toBe(true);
    expect(existsSync(UIPC), "ops/scan-unchecked-ipc.py missing").toBe(true);
    expect(existsSync(FIXTURE), "ops/fixtures/scanner-acceptance-fixture.js missing").toBe(true);
  });

  it("scan-success-after-catch.py: a single .js file argument is scanned (not silently skipped)", () => {
    const { rc, out } = run(SAC, [FIXTURE_REL]);
    expect(rc).toBe(0);
    // The file argument is honoured: exactly ONE file scanned, and it is the one we asked for.
    expect(out).toContain(`scanned 1 file(s) under ${FIXTURE_REL}`);
    expect(out).toContain("success-after-swallowed-error candidates: 1");
  });

  it("scan-success-after-catch.py: finds the canonical swallowed-error site by channel and line", () => {
    const { out } = run(SAC, [FIXTURE_REL]);
    // The catch logs the error then returns success:true — that is the whole defect class.
    expect(out).toMatch(/scanner-acceptance-fixture\.js:9 \[fixture:save\]/);
  });

  it("scan-success-after-catch.py --json: emits machine-readable hits, not prose", () => {
    const { rc, out } = run(SAC, [FIXTURE_REL, "--json"]);
    expect(rc).toBe(0);
    const hits = JSON.parse(out);
    expect(Array.isArray(hits)).toBe(true);
    expect(hits).toHaveLength(1);
    expect(hits[0].channel).toBe("fixture:save");
    expect(hits[0].line).toBe(9);
    expect(typeof hits[0].catch_lines).toBe("number");
    expect(hits[0].file).toContain("scanner-acceptance-fixture.js");
  });

  it("scan-success-after-catch.py: a non-.js single file is REFUSED (rc=2), never a fake clean zero", () => {
    const { rc, err } = run(SAC, ["package.json"]);
    expect(rc).toBe(2);
    expect(err).toContain("Refusing to report 0 hits");
  });

  it("scan-success-after-catch.py: a missing path is REFUSED (rc=2), never a fake clean zero", () => {
    const { rc, err } = run(SAC, ["/tmp/definitely-nope-scanner-4641.js"]);
    expect(rc).toBe(2);
    expect(err).toContain("a missing path is not a clean tree");
  });

  it("scan-unchecked-ipc.py: a single .js file argument is scanned and the unchecked-IPC site is found", () => {
    const { rc, out } = run(UIPC, [FIXTURE_REL]);
    expect(rc).toBe(0);
    expect(out).toContain(`scanned 1 file(s) under ${FIXTURE_REL}`);
    expect(out).toContain("1 unchecked-IPC-then-success site(s)");
    // window.YOY call at line 16, success toast at line 17 with no .success check between them.
    expect(out).toMatch(/scanner-acceptance-fixture\.js:16 .*fixture:save.*success toast at line 17/);
  });

  it("scan-unchecked-ipc.py: a non-.js single file is REFUSED (rc=2), never a fake clean zero", () => {
    const { rc, err } = run(UIPC, ["package.json"]);
    expect(rc).toBe(2);
    expect(err).toContain("Refusing to report 0 hits");
  });

  it("the acceptance fixture still carries BOTH canonical bad patterns (it must not be neutered)", () => {
    const src = readFileSync(FIXTURE, "utf8");
    // bad pattern 1: swallow the error, still return success:true
    expect(src).toMatch(/catch\s*\([^)]*\)\s*\{[\s\S]{0,200}?success:\s*true/);
    // bad pattern 2: success toast on a window.YOY call with no .success check nearby
    expect(src).toMatch(/window\.YOY\.(invoke\("fixture:save"|fixture:save)/);
    expect(src).toMatch(/showToast\(\s*["'`]success/);
  });
});
