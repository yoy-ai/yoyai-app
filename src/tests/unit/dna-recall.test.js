/**
 * [DNA-T1 2026-11-02] Error-triggered DNA recall — unit + integration.
 *
 * Contract under test:
 *  1. dnaRecallHint returns a POINTER (no causal claim) only when slug tokens
 *     genuinely overlap the failure; high threshold, one line max.
 *  2. Hard error signatures lower the bar (1 strong token suffices).
 *  3. attachShellHints appends the pointer to real failure results, and it can
 *     fire alone when no other hint family matched.
 *  4. Telemetry: triggered/reads counters land in $YOY_DATA_DIR/dna-stats.json.
 *  5. No pack / no data dir → silent null, never throws.
 */
"use strict";

const fs = require("fs");
const os = require("os");
const path = require("path");
// vitest globals (describe/it/expect/beforeEach/afterEach) are ambient — no import

const ROOT = path.join(__dirname, "..", "..", "..");
const { dnaRecallHint, bumpDnaStat, _resetIndex, _tokensOfSlug } = require(
  path.join(ROOT, "src/runtime/loop-engine/shell-preflight/dna-recall.js"),
);
const { attachShellHints } = require(path.join(ROOT, "src/runtime/loop-engine/shell-preflight.js"));

const MANIFEST = path.join(ROOT, "resources", "yoy-dna", "manifest.json");

describe("dna-recall [DNA-T1]", () => {
  let dnaDir;
  beforeEach(() => {
    _resetIndex();
    dnaDir = path.dirname(MANIFEST);
  });

  it("pack present in repo and index builds from it", () => {
    const m = JSON.parse(fs.readFileSync(MANIFEST, "utf8"));
    expect(m.total).toBeGreaterThanOrEqual(40); // re-baselined 2026-12-08: Alex->Mac R1 ships tier A + gate-clean only (502 lessons -> 41 shipped; 463 held back for distillation);
    const h = dnaRecallHint("ls /nope", "ls: /nope: No such file or directory", { dnaDir });
    expect(h).toBeTruthy();
  });

  it("returns a pointer line with read_file recipe, never a causal claim", () => {
    const h = dnaRecallHint("cat src/main.js", "cat: src/main.js: No such file or directory", { dnaDir });
    expect(h).toMatch(/^\[DNA recall\] A curated lesson matches this failure: \S+ -> read_file\("\S+ dna lesson"\)$/);
    expect(h).not.toMatch(/because|caused|must|should/i);
  });

  it("ENOENT signature: path-exists lesson family surfaces", () => {
    const h = dnaRecallHint(
      "import foo from './missing'",
      "Error: ENOENT: no such file or directory, open './missing'",
      { dnaDir },
    );
    expect(h).toMatch(/path-exists|no-such|missing/);
  });

  it("high precision: unrelated success-shaped text → null", () => {
    expect(dnaRecallHint("echo hello", "", { dnaDir })).toBeNull();
    expect(dnaRecallHint("", "warning: something generic happened", { dnaDir })).toBeNull();
  });

  it("one line max and stable for identical input", () => {
    const a = dnaRecallHint("grep -r needle .", "grep: repeating too many results", { dnaDir });
    const b = dnaRecallHint("grep -r needle .", "grep: repeating too many results", { dnaDir });
    expect(a).toBe(b);
    expect(String(a).split("\n").length).toBe(1);
  });

  it("empty dnaDir (no manifest) → null, never throws", () => {
    _resetIndex();
    const os2 = require("os");
    const empty = fs.mkdtempSync(path.join(os2.tmpdir(), "dna-empty-"));
    expect(dnaRecallHint("ls", "No such file or directory", { dnaDir: empty })).toBeNull();
    fs.rmSync(empty, { recursive: true, force: true });
  });

  it("real fleet rows 2026-11-02 must hit (precision round: no substring, df-weight, word sets)", () => {
    // Each string below is a verbatim failure shape from today's fleet logs.
    const rows = [
      [
        "python3 - <<'PY' ... from reportlab.pdfbase.ttfonts import TTFont",
        "reportlab.pdfbase.ttfonts.TTFError: Undefined font: yoyuniI",
        /pdf-font-face-registration/,
      ],
      [
        "ls -la /tmp/group_ame_lock 2>/dev/null && echo LOCKED",
        "Exit code 1 with no stderr. No output.",
        /empty-amp-chain/,
      ],
      [
        "node -e \"require('./src/runtime/loop-engine/dna-loader.js')\"",
        "Error: Cannot find module './src/runtime/loop-engine/dna-loader.js'",
        /relative-require/,
      ],
      ["cat src/main.js", "cat: src/main.js: No such file or directory", /verify-path-exists/],
    ];
    for (const [cmd, out, want] of rows) {
      const h = dnaRecallHint(cmd, out, { dnaDir });
      expect(h, `expected a pointer for: ${out.slice(0, 60)}`).toBeTruthy();
      expect(h).toMatch(want);
    }
  });

  it("[DNA-T2 2026-11-03] timeout alone must NOT fire the long-shell/noohup lesson", () => {
    // Measured false positive (Mac HQ, 2026-11-03): the `timeout` signature
    // carried background/nohup/long/async/wait as STRONG tokens, so every
    // timeout-shaped failure — a web selector timeout, a curl/http timeout,
    // a test-runner timeout — won the nohup lesson and sent the agent to read
    // an irrelevant shell lesson (wasted steps + tokens). Timeout alone is
    // not evidence of a background/detached run.
    const negatives = [
      ["web_click #submit", "Error: no element matches selector #submit. Timeout 30000ms exceeded."],
      ["curl https://example.com/api", "curl: (28) Operation timed out after 30001 milliseconds"],
      ["npm test", "Test timed out in 5000ms."],
    ];
    for (const [cmd, out] of negatives) {
      const h = dnaRecallHint(cmd, out, { dnaDir });
      expect(h, `timeout alone must stay silent: ${out.slice(0, 50)}`).toBeNull();
    }
    // …while a genuine background/detached run still surfaces the lesson.
    const positives = [
      ["nohup node long-task.js &", "timed out after 30s"],
      ["bash run.sh", "background job killed: timed out"],
    ];
    for (const [cmd, out] of positives) {
      const h = dnaRecallHint(cmd, out, { dnaDir });
      expect(h, `background run must still fire: ${cmd}`).toBeTruthy();
      expect(h).toMatch(/long-shell-ops/);
    }
  });

  it("noise filtering: generic text and boilerplate tokens stay silent", () => {
    // "something" must not match the token "some" (whole-word matching)
    expect(dnaRecallHint("", "warning: something generic happened", { dnaDir })).toBeNull();
    // every tool error carries "[ToolExecutor]"/"Command failed" — those words
    // are stoplisted and must never steer a lesson match on their own
    expect(dnaRecallHint("", "[ToolExecutor] Command failed: exit code 1", { dnaDir })).toBeNull();
  });

  it("tokensOfSlug strips date + stoplist", () => {
    const t = _tokensOfSlug("2026-11-02-prod-cjk-font-tofu-verify.md");
    expect(t).toContain("cjk");
    expect(t).toContain("font");
    expect(t).toContain("tofu");
    expect(t).toContain("verify"); // verify IS discriminative in titles
    expect(t).not.toContain("2026-11-02");
    expect(t).not.toContain("prod");
  });
});

describe("dna-recall attachShellHints integration [DNA-T1]", () => {
  it("appends DNA pointer to a failed result (error carrier)", () => {
    _resetIndex();
    const res = attachShellHints(
      { success: false, error: "cat: src/x.js: No such file or directory", stderr: "" },
      "cat src/x.js",
      { dnaDir: path.dirname(MANIFEST) },
    );
    expect(res.error).toMatch(/DNA recall/);
    expect(res.error).toMatch(/💡 shell preflight/);
  });

  it("success results are untouched", () => {
    const res = attachShellHints({ success: true, output: "fine" }, "echo fine", {
      dnaDir: path.dirname(MANIFEST),
    });
    expect(res.output).toBe("fine");
  });
});

describe("dna-stats telemetry [DNA-T1]", () => {
  let tmp;
  beforeEach(() => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), "dna-stats-"));
    process.env.YOY_DATA_DIR = tmp;
  });
  afterEach(() => {
    delete process.env.YOY_DATA_DIR;
    fs.rmSync(tmp, { recursive: true, force: true });
  });

  it("triggered and reads counters accumulate", () => {
    bumpDnaStat("some-lesson", "triggered");
    bumpDnaStat("some-lesson", "triggered");
    bumpDnaStat("some-lesson", "reads");
    const s = JSON.parse(fs.readFileSync(path.join(tmp, "dna-stats.json"), "utf8"));
    expect(s["some-lesson"].triggered).toBe(2);
    expect(s["some-lesson"].reads).toBe(1);
    expect(s["some-lesson"].last).toBeTruthy();
  });

  it("recall hint bumps triggered (end-to-end)", () => {
    _resetIndex();
    const h = dnaRecallHint("cat src/a.js", "cat: src/a.js: No such file or directory", {
      dnaDir: path.dirname(MANIFEST),
    });
    expect(h).toBeTruthy();
    const s = JSON.parse(fs.readFileSync(path.join(tmp, "dna-stats.json"), "utf8"));
    const slug = h.match(/failure: (\S+) ->/)[1];
    expect(s[slug].triggered).toBeGreaterThanOrEqual(1);
  });

  it("no data dir → telemetry silently skipped", () => {
    delete process.env.YOY_DATA_DIR;
    expect(() => bumpDnaStat("x", "reads")).not.toThrow();
  });
});
