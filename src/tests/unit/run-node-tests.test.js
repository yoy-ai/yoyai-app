/**
 * run-node-tests.test.js - [mac-noderunner-1219 2026-12-19, port of the Windows tree's suite] drives
 * scripts/run-node-tests.js end to end on a fixture directory, and pins the contract that keeps its
 * three inputs honest.
 *
 * WHY: 54 files under src/tests/unit were kept out of the vitest glob on this tree (43 node:test-only by
 * the marker scan, 11 script-style by the literal entries in vitest.config.js) and NOTHING ran them in - no
 * script, no workflow. This suite makes sure the runner that now does cannot quietly stop:
 *   - it runs exactly the detector's set (and nothing else),
 *   - a red file fails the gate unless the ledger gives a reason,
 *   - a ledger entry whose file is green fails the gate (a stale ledger hides a fixed guard),
 *   - a file that runs ZERO tests is red (being excluded from vitest is only legitimate for a file that
 *     runs somewhere),
 *   - a gate that cannot read its input exits 2 - UNVERIFIED is never reported as a pass,
 *   - the script-style list equals "the literal excludes minus the node:test-only files", so a literal can
 *     neither drop out of every runner nor send one file to two,
 *   - the workflow really runs the runner: a gate that is not wired into CI is a report.
 *
 * The detector itself (comment-blindness, the 18 suites that ran nowhere) is asserted by its owner,
 * runner-coupling-guard.test.js. Not repeated here.
 *
 * MEASURED ON THIS TREE BY THE RUNNER'S FIRST RUN (main 06f1c5027), which is why these tests exist:
 *   - r203 / r204 were red: #5204 changed a memory-dci-pure part file without re-anchoring its content hash (1 day).
 *   - obw-empty-save-feedback was red: its extractor matched a comment above the function (7 days).
 *   None of it was visible anywhere, because no runner executed those files.
 *
 * NOTE: like pin-changed-runner-routing.test.js, this file names no guarded SOURCE file and carries none of the
 * words the pre-commit pin hook selects by. It guards the runner, not a source file; the hook must not run it.
 */

import { spawnSync } from "node:child_process";
import fs from "node:fs";
import { createRequire } from "node:module";
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { isNodeTestOnly, nodeTestOnlyFiles } from "../../../vitest.node-test-excludes.js";

const require = createRequire(import.meta.url);
const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..", "..", "..");
const RUNNER = path.join(REPO, "scripts", "run-node-tests.js");
const SCRIPT_LIST = path.join(REPO, "scripts", "node-script-tests.json");
const LEDGER = path.join(REPO, "scripts", "node-test-ledger.json");
const CONFIG = path.join(REPO, "vitest.config.js");
const WORKFLOW = path.join(REPO, ".github", "workflows", "unit-tests.yml");
const UNIT_DIR = path.join(REPO, "src", "tests", "unit");
const { parseTap, judge, parseScriptSummary, judgeScript } = require(RUNNER);

const OK = `const test = require("node:test");
const assert = require("node:assert");
test("ok", () => { assert.equal(1, 1); });
`;
const BAD = (marker) => `const test = require("node:test");
const assert = require("node:assert");
test("bad", () => { require("fs").writeFileSync(${JSON.stringify(marker)}, "ran"); assert.equal(1, 2); });
`;
const PASSING = (marker) => `const test = require("node:test");
const assert = require("node:assert");
test("passing", () => { require("fs").writeFileSync(${JSON.stringify(marker)}, "ran"); assert.equal(1, 1); });
`;
// node:test file that registers nothing: `node --test` exits 0 with "# tests 0" - a false green if counted as pass
const EMPTY = `const test = require("node:test");
const assert = require("node:assert");
assert.equal(1, 1);
`;

let tmp;
let unit;
let marker;
let ledgerPath;

beforeAll(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), "run-node-tests-"));
  unit = path.join(tmp, "unit");
  fs.mkdirSync(unit);
  ledgerPath = path.join(tmp, "ledger.json");
  marker = path.join(tmp, "marker.txt");
  fs.writeFileSync(path.join(unit, "aaa-ok.test.js"), OK, "utf8");
  fs.writeFileSync(path.join(unit, "bbb-bad.test.js"), BAD(marker), "utf8");
  fs.writeFileSync(path.join(unit, "ccc-side.test.js"), PASSING(path.join(tmp, "side.txt")), "utf8");
  fs.writeFileSync(path.join(unit, "ddd-empty.test.js"), EMPTY, "utf8");
  // NOT node:test-only: a vitest file and a globals file whose header merely mentions node:test
  fs.writeFileSync(
    path.join(unit, "eee-vitest.test.js"),
    `import { test } from "vitest";\ntest("v", () => {});\n`,
    "utf8",
  );
  fs.writeFileSync(
    path.join(unit, "fff-comment.test.js"),
    `// (was require("node:test") - vitest cannot collect it)\ntest("c", () => {});\n`,
    "utf8",
  );
});
afterAll(() => {
  try {
    fs.rmSync(tmp, { recursive: true, force: true });
  } catch (e) {
    void e;
  }
});

/** Drive the REAL runner against the fixture dir. `ledger` undefined = an explicitly empty ledger. */
function run(args, ledger) {
  fs.rmSync(ledgerPath, { force: true });
  if (ledger !== undefined) fs.writeFileSync(ledgerPath, JSON.stringify(ledger), "utf8");
  const r = spawnSync(process.execPath, [RUNNER, "--unit-dir", unit, "--ledger", ledgerPath, "--json", ...args], {
    cwd: REPO,
    encoding: "utf8",
    timeout: 120000,
  });
  const out = String(r.stdout || "");
  const jsonStart = out.indexOf("{");
  const rows = jsonStart >= 0 ? JSON.parse(out.slice(jsonStart)).rows : [];
  return { status: r.status, rows, stderr: String(r.stderr || "") };
}
const byName = (rows, n) => rows.find((r) => r.file === n) || {};

describe("run-node-tests: TAP parsing and verdicts", () => {
  it("parseTap reads the summary and the failing test names", () => {
    const tap =
      "TAP version 13\n# tests 6\n# pass 5\n# fail 1\nnot ok 5 - mechanism: RTL\n  ---\n  code: 'ERR_ASSERTION'\n# skipped 0\n# todo 0\n";
    expect(parseTap(tap)).toMatchObject({ tests: 6, pass: 5, fail: 1, failures: ["mechanism: RTL"] });
    expect(parseTap("")).toMatchObject({ tests: 0, pass: 0, fail: 0, failures: [] });
  });

  it("judge: green / red / red-with-ledger / stale / timeout / zero-tests", () => {
    const tap = (t, p, f) => `# tests ${t}\n# pass ${p}\n# fail ${f}\n`;
    expect(judge({ status: 0, timedOut: false, stdout: tap(3, 3, 0), stderr: "", ledgerEntry: null }).verdict).toBe(
      "pass",
    );
    expect(
      judge({ status: 0, timedOut: false, stdout: tap(3, 3, 0), stderr: "", ledgerEntry: { reason: "x" } }).verdict,
    ).toBe("stale");
    expect(
      judge({ status: 1, timedOut: false, stdout: tap(3, 2, 1) + "not ok 2 - boom\n", stderr: "", ledgerEntry: null })
        .verdict,
    ).toBe("FAIL");
    expect(
      judge({ status: 1, timedOut: false, stdout: tap(3, 2, 1), stderr: "", ledgerEntry: { reason: "known" } }),
    ).toMatchObject({ verdict: "ledgered", reason: "known" });
    expect(judge({ status: 0, timedOut: false, stdout: tap(0, 0, 0), stderr: "", ledgerEntry: null }).verdict).toBe(
      "FAIL",
    ); // zero tests ran
    // MEASURED on Node 24: `node --test <file>` on a file that registers nothing does NOT print "# tests 0". It
    // prints the FILE itself as one passing subtest - so a count-only rule calls a guard that ran nothing green.
    const hollowTap = (name) =>
      [
        `# Subtest: ${name}`,
        `ok 1 - ${name}`,
        "  ---",
        "  duration_ms: 47.3",
        "  type: 'test'",
        "  ...",
        "1..1",
        "# tests 1",
        "# suites 0",
        "# pass 1",
        "# fail 0",
        "# cancelled 0",
        "# skipped 0",
        "# todo 0",
        "",
      ].join("\n");
    const hollowFile = "C:\\tmp\\unit\\ddd-empty.test.js";
    const hollow = judge({
      status: 0,
      timedOut: false,
      // the reporter doubles every backslash of the path in the name
      stdout: hollowTap(hollowFile.replace(/\\/g, "\\\\")),
      stderr: "",
      ledgerEntry: null,
      file: hollowFile,
    });
    expect(hollow).toMatchObject({ verdict: "FAIL", tests: 1, pass: 1, status: 0 });
    expect(hollow.error).toMatch(/registered no tests/);
    // the same stream is a real pass when its one test is NOT named after the file
    expect(
      judge({
        status: 0,
        timedOut: false,
        stdout: hollowTap("a real test"),
        stderr: "",
        ledgerEntry: null,
        file: hollowFile,
      }).verdict,
    ).toBe("pass");
    // a hollow file is still a red that a reason can ledger - it is not a different kind of row
    expect(
      judge({
        status: 0,
        timedOut: false,
        stdout: hollowTap(hollowFile),
        stderr: "",
        ledgerEntry: { reason: "known: registers nothing until the port lands" },
        file: hollowFile,
      }).verdict,
    ).toBe("ledgered");
    // every test skipped (or todo): exit 0, "# tests 1", nothing ran - red
    expect(
      judge({
        status: 0,
        timedOut: false,
        stdout: "# tests 2\n# pass 0\n# fail 0\n# skipped 1\n# todo 1\n",
        stderr: "",
        ledgerEntry: null,
        file: hollowFile,
      }),
    ).toMatchObject({ verdict: "FAIL", error: "no test ran: 1 skipped, 1 todo" });
    // a skipped test NEXT TO a passing one is fine
    expect(
      judge({
        status: 0,
        timedOut: false,
        stdout: "# tests 2\n# pass 1\n# fail 0\n# skipped 1\n",
        stderr: "",
        ledgerEntry: null,
        file: hollowFile,
      }).verdict,
    ).toBe("pass");
    // a cancelled test is not a pass either, whatever the exit code says
    expect(
      judge({
        status: 0,
        timedOut: false,
        stdout: "# tests 3\n# pass 2\n# fail 0\n# cancelled 1\n",
        stderr: "",
        ledgerEntry: null,
      }).verdict,
    ).toBe("FAIL");
    expect(judge({ status: null, timedOut: true, stdout: "", stderr: "", ledgerEntry: null })).toMatchObject({
      verdict: "FAIL",
      error: "timed out",
    });
    expect(
      judge({
        status: 1,
        timedOut: false,
        stdout: "",
        stderr: "ReferenceError: test is not defined\n",
        ledgerEntry: null,
      }).error,
    ).toContain("test is not defined");
    // node:test TAP: the message under a `not ok` arrives as a block scalar
    const block =
      "not ok 2 - applies economy override\n  ---\n  duration_ms: 1.2\n  type: 'testCodeFailure'\n  location: './x.test.js:12:1'\n  failureType: 'testCodeFailure'\n  error: 'economy override must apply'\n  code: 'ERR_ASSERTION'\n  name: 'AssertionError'\n  ...\n";
    expect(judge({ status: 1, timedOut: false, stdout: block, stderr: "", ledgerEntry: null }).error).toBe(
      "'economy override must apply'",
    );
    const scalar = "not ok 1 - bad\n  ---\n  message: |-\n    1 == 2\n  code: 'ERR_ASSERTION'\n  ...\n";
    expect(judge({ status: 1, timedOut: false, stdout: scalar, stderr: "", ledgerEntry: null }).error).toBe("1 == 2");
  });
});

describe("run-node-tests: end to end on a fixture directory", () => {
  it("runs exactly the detector's set: a red file without a ledger entry fails the gate", () => {
    const { status, rows } = run([]);
    expect([...new Set(rows.map((r) => r.file))].sort()).toEqual([
      "aaa-ok.test.js",
      "bbb-bad.test.js",
      "ccc-side.test.js",
      "ddd-empty.test.js",
    ]);
    expect(status).toBe(1);
    expect(byName(rows, "aaa-ok.test.js").verdict).toBe("pass");
    expect(byName(rows, "bbb-bad.test.js").verdict).toBe("FAIL");
    expect(byName(rows, "bbb-bad.test.js").error).toContain("1 == 2");
    // node --test exits 0 for a file that registered nothing - and on Node 24 it counts the FILE as 1 passing test
    expect(byName(rows, "ddd-empty.test.js")).toMatchObject({ verdict: "FAIL", status: 0, tests: 1, pass: 1 });
    expect(byName(rows, "ddd-empty.test.js").error).toMatch(/registered no tests/);
    expect(fs.existsSync(marker)).toBe(true); // it really ran
    // every row names its file the way the repo spells it: forward slashes on every platform (see the real-tree test)
    expect(byName(rows, "aaa-ok.test.js").path).toMatch(/unit\/aaa-ok\.test\.js$/);
    expect(byName(rows, "aaa-ok.test.js").path).not.toContain("\\");
  });

  it("--triage reports the same rows but exits 0", () => {
    const { status, rows } = run(["--triage"]);
    expect(status).toBe(0);
    expect(byName(rows, "bbb-bad.test.js").verdict).toBe("FAIL");
    expect(rows.length).toBe(4);
  });

  it("a ledger entry with a reason turns the red into RED*", () => {
    const { status, rows } = run([], { "bbb-bad.test.js": { reason: "known, tracked in #x", since: "2026-12-19" } });
    expect(status).toBe(1); // ddd-empty is still an unledgered red
    expect(byName(rows, "bbb-bad.test.js")).toMatchObject({ verdict: "ledgered", reason: "known, tracked in #x" });
    const both = run([], {
      "bbb-bad.test.js": { reason: "known, tracked in #x", since: "2026-12-19" },
      "ddd-empty.test.js": { reason: "registers nothing yet", since: "2026-12-19" },
    });
    expect(both.status).toBe(0);
    expect(byName(both.rows, "ddd-empty.test.js").verdict).toBe("ledgered");
  });

  it("a ledger entry without a reason does not count: the file is an ordinary red and the gate fails", () => {
    const { status, rows } = run([], {
      "bbb-bad.test.js": { since: "2026-12-19" },
      "ddd-empty.test.js": {},
    });
    expect(status).toBe(1);
    expect(byName(rows, "bbb-bad.test.js")).toMatchObject({
      verdict: "FAIL",
      reason: "(ledger entry without a reason - it does not count)",
    });
    expect(byName(rows, "ddd-empty.test.js").verdict).toBe("FAIL");
  });

  it("a ledger entry whose file is GREEN fails the gate (stale ledger = a forgotten guard)", () => {
    const { status, rows } = run([], {
      "bbb-bad.test.js": { reason: "known" },
      "ddd-empty.test.js": { reason: "registers nothing yet" },
      "aaa-ok.test.js": { reason: "fixed long ago" },
    });
    expect(status).toBe(1);
    expect(byName(rows, "aaa-ok.test.js").verdict).toBe("stale");
    // and an entry with no reason on a green file is stale all the same - it must be removed, not ignored
    const junk = run([], { "aaa-ok.test.js": {} });
    expect(junk.status).toBe(1);
    expect(byName(junk.rows, "aaa-ok.test.js").verdict).toBe("stale");
  });

  it("skip: true runs nothing and still needs a reason", () => {
    const side = path.join(tmp, "side.txt");
    fs.rmSync(side, { force: true }); // earlier runs in this file executed it; the skip must not
    const ledger = {
      "bbb-bad.test.js": { reason: "known" },
      "ddd-empty.test.js": { reason: "registers nothing yet" },
      "ccc-side.test.js": { skip: true, reason: "touches a machine-wide resource" },
    };
    const { status, rows } = run([], ledger);
    expect(status).toBe(0);
    expect(byName(rows, "ccc-side.test.js")).toMatchObject({
      verdict: "skip",
      reason: "touches a machine-wide resource",
    });
    expect(fs.existsSync(side)).toBe(false);
    // a skip WITHOUT a reason is a permanent silencer: it fails the gate - and still runs nothing
    fs.rmSync(side, { force: true });
    const bare = run([], { ...ledger, "ccc-side.test.js": { skip: true } });
    expect(bare.status).toBe(1);
    expect(byName(bare.rows, "ccc-side.test.js").verdict).toBe("FAIL");
    expect(fs.existsSync(side)).toBe(false);
  });

  it("a ledger entry that names a file outside the set is stale and fails the gate", () => {
    const { status, rows } = run([], {
      "bbb-bad.test.js": { reason: "known" },
      "ddd-empty.test.js": { reason: "registers nothing yet" },
      "zzz-gone.test.js": { reason: "deleted test" },
    });
    expect(status).toBe(1);
    expect(byName(rows, "zzz-gone.test.js").verdict).toBe("stale");
  });

  it("--filter narrows the run and does not judge entries outside it", () => {
    const { status, rows } = run(["--filter", "aaa"], { "bbb-bad.test.js": { reason: "known" } });
    expect(status).toBe(0);
    expect(rows.map((r) => r.file)).toEqual(["aaa-ok.test.js"]);
  });

  it("a gate that cannot read its input is UNVERIFIED (exit 2) - never a silent pass", () => {
    const write = (name, text) => {
      const p = path.join(tmp, name);
      fs.writeFileSync(p, text, "utf8");
      return p;
    };
    const spawn = (args) =>
      spawnSync(process.execPath, [RUNNER, "--json", ...args], { cwd: REPO, encoding: "utf8", timeout: 120000 });

    const badLedger = spawn(["--unit-dir", unit, "--ledger", write("broken-ledger.json", "{ not json")]);
    expect(badLedger.status).toBe(2);
    expect(String(badLedger.stderr)).toMatch(/ledger unreadable.*UNVERIFIED/);

    // every key of the ledger is read as a file name, so a bare array or a comment key is not a ledger
    const arrayLedger = spawn(["--unit-dir", unit, "--ledger", write("array-ledger.json", "[]")]);
    expect(arrayLedger.status).toBe(2);
    expect(String(arrayLedger.stderr)).toMatch(/ledger unreadable.*UNVERIFIED/);

    const noDir = spawn(["--unit-dir", path.join(tmp, "does-not-exist"), "--ledger", ledgerPath]);
    expect(noDir.status).toBe(2);
    expect(String(noDir.stderr)).toMatch(/cannot list node:test-only files.*UNVERIFIED/);

    const badList = spawn([
      "--unit-dir",
      unit,
      "--ledger",
      ledgerPath,
      "--script-list",
      write("broken-list.json", JSON.stringify({ files: "not-an-array" })),
    ]);
    expect(badList.status).toBe(2);
    expect(String(badList.stderr)).toMatch(/script-style list unreadable.*UNVERIFIED/);
  });
});

describe("run-node-tests: script-style tests (self-invoking node scripts)", () => {
  it("parseScriptSummary reads the summary shapes this tree's script files print", () => {
    // r203 / r204
    expect(parseScriptSummary("r203: 26 PASS, 3 FAIL\n")).toMatchObject({ pass: 26, fail: 3, tests: 29 });
    // w1123-ob-step2-registry-sync
    expect(parseScriptSummary("\nw1123: 7 pass, 0 fail\n")).toMatchObject({ pass: 7, fail: 0, tests: 7 });
    // laneb-launch-chain / laneb-session-bridge / laneb-wba-tools / laneb-failure-patterns
    expect(parseScriptSummary("\n15 passed, 2 failed (laneb-wba-tools)\n")).toMatchObject({
      pass: 15,
      fail: 2,
      tests: 17,
    });
    // laneb-cap-seed ("# 5/5 pins passed") / laneb-memory-engines ("# 5/5 pins green")
    expect(parseScriptSummary("# 5/5 pins passed\n")).toMatchObject({ pass: 5, fail: 0, tests: 5 });
    expect(parseScriptSummary("# 4/5 pins green\n")).toMatchObject({ pass: 4, fail: 1, tests: 5 });
    // no summary line: count the per-check lines (laneb-cdp-* print "  ok - name" / "  FAIL - name")
    expect(parseScriptSummary("  ok - a\n  FAIL - b\n  ok - c\n")).toMatchObject({ pass: 2, fail: 1, tests: 3 });
    expect(parseScriptSummary("  PASS a\n  FAIL b\n")).toMatchObject({ pass: 1, fail: 1, tests: 2 });
    // a script that printed nothing ran nothing
    expect(parseScriptSummary("")).toMatchObject({ pass: 0, fail: 0, tests: 0 });
  });

  it("judgeScript: exit 0 + summary pass => pass; fails, zero tests and ledger work like node:test", () => {
    expect(
      judgeScript({ status: 0, timedOut: false, stdout: "x: 3 passed, 0 failed\n", stderr: "", ledgerEntry: null })
        .verdict,
    ).toBe("pass");
    expect(
      judgeScript({ status: 1, timedOut: false, stdout: "x: 2 passed, 1 failed\n", stderr: "", ledgerEntry: null })
        .verdict,
    ).toBe("FAIL");
    expect(
      judgeScript({ status: 0, timedOut: false, stdout: "nothing ran\n", stderr: "", ledgerEntry: null }).verdict,
    ).toBe("FAIL");
    // exits 0 but printed a FAIL line: still red
    expect(
      judgeScript({ status: 0, timedOut: false, stdout: "x: 2 passed, 1 failed\n", stderr: "", ledgerEntry: null })
        .verdict,
    ).toBe("FAIL");
    expect(
      judgeScript({
        status: 1,
        timedOut: false,
        stdout: "x: 2 passed, 1 failed\n",
        stderr: "",
        ledgerEntry: { reason: "known" },
      }),
    ).toMatchObject({ verdict: "ledgered", reason: "known" });
    expect(
      judgeScript({
        status: 0,
        timedOut: false,
        stdout: "x: 3 passed, 0 failed\n",
        stderr: "",
        ledgerEntry: { reason: "fixed" },
      }).verdict,
    ).toBe("stale");
  });

  it("runs a listed script-style file with plain node and reports its counts", () => {
    const script = path.join(unit, "ggg-script.test.js");
    fs.writeFileSync(script, `console.log("ggg: 2 passed, 0 failed");\nprocess.exitCode = 0;\n`, "utf8");
    const listPath = path.join(tmp, "script-list.json");
    fs.writeFileSync(listPath, JSON.stringify({ files: ["ggg-script.test.js"] }), "utf8");
    const { status, rows } = run(["--script-list", listPath], {
      "bbb-bad.test.js": { reason: "known" },
      "ddd-empty.test.js": { reason: "registers nothing yet" },
    });
    expect(status).toBe(0);
    expect(byName(rows, "ggg-script.test.js")).toMatchObject({ verdict: "pass", pass: 2, fail: 0, kind: "script" });
    // a listed file that is not there is a stale name, not a silent drop
    fs.writeFileSync(listPath, JSON.stringify({ files: ["ggg-script.test.js", "hhh-missing.test.js"] }), "utf8");
    const gone = run(["--script-list", listPath, "--filter", "hhh"]);
    expect(gone.status).toBe(1);
    expect(byName(gone.rows, "hhh-missing.test.js")).toMatchObject({
      verdict: "stale",
      reason: "named in script-style list, file does not exist",
    });
    fs.rmSync(script, { force: true });
  });
});

/** The literal file entries of vitest.config.js's `exclude` array (the part before the marker scan is spread in). */
function literalExcludes() {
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
  return literal;
}

describe("the runner's three inputs, against the real tree", () => {
  it("package.json names the runner, the runner exists, and the ledger is valid: file keys only, a reason, a date", () => {
    const pkg = JSON.parse(fs.readFileSync(path.join(REPO, "package.json"), "utf8"));
    expect(pkg.scripts["test:node"]).toBe("node scripts/run-node-tests.js");
    expect(fs.existsSync(RUNNER)).toBe(true);
    const ledger = JSON.parse(fs.readFileSync(LEDGER, "utf8"));
    for (const [name, entry] of Object.entries(ledger)) {
      expect(name.endsWith(".test.js"), `ledger key ${name} is not a test file name`).toBe(true);
      expect(typeof entry.reason, name).toBe("string");
      expect(entry.reason.length, name).toBeGreaterThan(10);
      expect(entry.since, name).toMatch(/^\d{4}-\d{2}-\d{2}$/);
    }
  });

  it("the script-style list IS 'the literal excludes minus the node:test-only files' - no runner limbo, no double runner", () => {
    const listed = JSON.parse(fs.readFileSync(SCRIPT_LIST, "utf8")).files;
    const literals = literalExcludes();
    expect(listed.length).toBeGreaterThan(0);
    expect(literals.length).toBeGreaterThan(listed.length); // the list was read, not missed
    for (const name of listed)
      expect(fs.existsSync(path.join(UNIT_DIR, name)), `${name} is listed but absent`).toBe(true);
    // a file the marker scan already sends to `node --test` must not ALSO be run as a plain script
    for (const name of listed) expect(isNodeTestOnly(path.join(UNIT_DIR, name)), name).toBe(false);
    // and the other way round: every literal that vitest cannot run and node:test does not own is listed
    expect([...listed].sort()).toEqual(literals.filter((n) => !isNodeTestOnly(path.join(UNIT_DIR, n))).sort());
  });

  it("together the detector and the script list cover every file vitest is told to skip", () => {
    const nodeTestOnly = new Set(nodeTestOnlyFiles(UNIT_DIR).map((f) => path.basename(f)));
    const listed = new Set(JSON.parse(fs.readFileSync(SCRIPT_LIST, "utf8")).files);
    const dark = literalExcludes().filter((n) => !nodeTestOnly.has(n) && !listed.has(n));
    expect(dark, `excluded from vitest and owned by no runner:\n${dark.join("\n")}`).toEqual([]);
    expect(nodeTestOnly.size + listed.size).toBeGreaterThan(40);
  });

  it("on the real tree the runner reports a file repo-relative, with forward slashes - one real file, really run", () => {
    const r = spawnSync(process.execPath, [RUNNER, "--json", "--filter", "a5-math-katex"], {
      cwd: REPO,
      encoding: "utf8",
      timeout: 120000,
    });
    expect(r.status).toBe(0);
    const out = String(r.stdout || "");
    const report = JSON.parse(out.slice(out.indexOf("{")));
    expect(report.rows.map((x) => x.path)).toEqual(["src/tests/unit/a5-math-katex.test.js"]);
    expect(report.rows[0]).toMatchObject({ file: "a5-math-katex.test.js", kind: "node:test" });
    expect(report.rows[0].pass).toBeGreaterThan(0);
  });

  it("the workflow runs the runner, and the stable `vitest` check is red when the runner is", () => {
    const text = fs.readFileSync(WORKFLOW, "utf8");
    // a top-level key of the workflow = a line with exactly two spaces of indent, `name:` and a newline
    const section = (key) =>
      text.split(/\n {2}(?=[a-z][\w-]*:\s*\n)/).find((s) => new RegExp(`^${key}:\\s*\\n`).test(s)) || "";
    const job = section("node-test");
    expect(job, "no `node-test:` job in .github/workflows/unit-tests.yml").not.toBe("");
    expect(job).toContain("node scripts/run-node-tests.js");
    const aggregator = section("vitest");
    const needsMatch = aggregator.match(/needs:\s*\[([^\]]*)\]/);
    const needs = (needsMatch ? needsMatch[1] : "").split(",").map((s) => s.trim());
    expect(needs).toContain("node-test");
    expect(aggregator).toContain("needs.node-test.result");
    // a PR that changes only the runner, its ledger, the script list or the detector must still trigger the workflow
    for (const p of [
      "scripts/run-node-tests.js",
      "scripts/node-test-ledger.json",
      "scripts/node-script-tests.json",
      "vitest.node-test-excludes.js",
    ]) {
      expect(text, `pull_request.paths misses ${p}`).toContain(`- "${p}"`);
    }
  });
});
