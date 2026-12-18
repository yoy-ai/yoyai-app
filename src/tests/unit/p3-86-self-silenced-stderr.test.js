"use strict";

/**
 * P3-86 — `Exit code N with no stderr` when the agent deleted stderr itself.
 *
 * The wrapper's "no stderr" phrasing is read by the model as "the tool produced
 * no diagnostic", but 31 of the 68 rows that carry it (all local logs, 4 agents,
 * 2026-10-26..29) put the suppressor in their OWN command line — `2>/dev/null`
 * on exactly the step that broke. 9 of those 31 also came back `No output.`:
 * zero diagnostics, and the retry re-deletes the evidence each time (the P3-50
 * white-turn loop with the caller holding the shovel).
 *
 * Canonical row (David 2026-10-29T02:15:58Z):
 *   `tesseract /tmp/house_full.png /tmp/ocr_full --psm 11 2>/dev/null && cat …`
 *   → `Exit code 1 with no stderr. No output.`
 *
 * Contract (additive, one-way — same rule as P3-40/P3-43/P3-63/P3-79):
 *   - fires ONLY when the wrapper itself said "with no stderr" (empty stderr is
 *     a fact of the result, not an accusation)
 *   - names the exact token found in the caller's own command
 *   - tells the model to drop that ONE token and re-run everything else
 *     byte-for-byte (safe: removing `2>/dev/null` cannot change an exit code)
 *   - NEVER fires for: no failure text, timeouts/pre-spawn blocks, real child
 *     stderr that names the step, or `2>&1` (a merge, not a deletion)
 */

const assert = require("node:assert");
const path = require("path");

const SRC = path.join(__dirname, "..", "..", "runtime", "loop-engine", "shell-preflight.js");
const { attachShellHints, shellPreflightHints } = require(SRC);

const MAC = { platform: "darwin" };

// ── Single owners ─────────────────────────────────────────────────────────
// The wrapper builds its failure text from ONE preamble. Every case below used
// to re-spell that preamble by hand, so a drifted copy kept asserting against a
// shape the wrapper no longer emits — green pin, dead contract. Same for the
// three hint-shape probes: one scanner, three named shapes.
const PREAMBLE = "Exit code 1 with no stderr.";
const noOutput = (cmd) => PREAMBLE + " No output.\n[cmd] Command failed: " + cmd;
const lastOutput = (cmd, text) => PREAMBLE + " Last output:\n" + text + "\n[cmd] Command failed: " + cmd;

const CLAIM_SHAPE = /your OWN command threw it away/;
const PROBE_SHAPE = /sits on a READ-ONLY probe/;
const CATCH_ALL_SHAPE = /^this command DID run/;

// find() and some() can no longer disagree: one scanner answers both.
const hintMatching = (re) => (h) => (Array.isArray(h) ? h : [h]).find((x) => re.test(x));
const claimHint = hintMatching(CLAIM_SHAPE);
const probeHint = hintMatching(PROBE_SHAPE);
const catchAllHint = hintMatching(CATCH_ALL_SHAPE);

// ── Fleet rows (verbatim command; failure text shape as the wrapper builds it)
const TESSERACT = "tesseract /tmp/house_full.png /tmp/ocr_full --psm 11 2>/dev/null && cat /tmp/ocr_full.txt";
const LS_NOOUTPUT = "ls -la evidence/W194/ 2>/dev/null; ls -d evidence/W19* 2>/dev/null";
const OSA = "osascript <<'EOF' 2>/dev/null\ntell application \"System Events\"\nend tell\nEOF";

describe("P3-86 — self-silenced stderr (behaviour)", () => {
  test("G1: names the token on the canonical tesseract row (No output.)", () => {
    const h = shellPreflightHints(TESSERACT, MAC, noOutput(TESSERACT));
    const mine = claimHint(h);
    assert.ok(mine, "expected the self-silence claim, got: " + JSON.stringify(h));
    assert.match(mine, /2>\/dev\/null/);
    assert.match(mine, /drop THAT ONE token/);
  });

  // [P3-149 2026-11-01] This row is two READ-ONLY probes, so the deleted
  // stderr can only be `No such file or directory` — a fact the empty output
  // already states. P3-149 owns it and P3-86's "drop that token and re-run"
  // stands down; the original intent of this case (exactly one hint family
  // speaks, nothing historical is displaced) is unchanged.
  test("G2: the `;` row is owned by P3-149 instead of the re-run order", () => {
    const h = shellPreflightHints(LS_NOOUTPUT, MAC, noOutput(LS_NOOUTPUT));
    assert.ok(probeHint(h), JSON.stringify(h));
    assert.ok(!claimHint(h), "P3-86 must stand down for a probe: " + JSON.stringify(h));
  });

  test("G3: `&>/dev/null` and `>/dev/null 2>&1` are recognised spellings", () => {
    for (const cmd of ["make build &>/dev/null", "rsync -a a b >/dev/null 2>&1"]) {
      const h = shellPreflightHints(cmd, MAC, noOutput(cmd));
      assert.ok(claimHint(h), cmd);
    }
  });

  // [P3-149 2026-11-01] `ls … 2>/dev/null | head` is a pure probe, so the probe
  // hint now owns it (it carries the same DID-run fact implicitly and stops the
  // re-run). What this case still pins: the P3-63 catch-all must stand down.
  test("G4: `Last output:` variant replaces the P3-63 catch-all", () => {
    const cmd = "ls -la evidence/W194/ 2>/dev/null | head -20";
    const h = shellPreflightHints(cmd, MAC, lastOutput(cmd, "nothing"));
    const mine = probeHint(h);
    assert.ok(mine, JSON.stringify(h));
    assert.match(mine, /not a wrapper problem/);
    assert.ok(!catchAllHint(h), "catch-all must stand down");
  });

  test("G5: heredoc row (redirect on the osascript line, not in the body)", () => {
    const h = shellPreflightHints(OSA, MAC, noOutput(OSA));
    assert.ok(claimHint(h));
  });
});

describe("P3-86 — negative controls (one-way: no false accusations)", () => {
  test("N1: no redirect in cmd → NO claim (the P3-63 catch-all stays byte-identical)", () => {
    const cmd = "grep -q foo bar.txt";
    const h = shellPreflightHints(cmd, MAC, lastOutput(cmd, "ok"));
    assert.ok(!claimHint(h));
    assert.ok(catchAllHint(h));
  });

  test("N2: `2>&1` merges into stdout — nothing was deleted, NO claim", () => {
    const cmd = "ls missing 2>&1 | head -3";
    const h = shellPreflightHints(cmd, MAC, lastOutput(cmd, "x"));
    assert.ok(!claimHint(h));
  });

  test("N3: real child stderr names the step → P3-79 keeps the floor, NO claim", () => {
    const cmd = "cd x && wc -l y";
    const h = shellPreflightHints(
      cmd,
      MAC,
      "wc: y: open: No such file or directory\n[cmd] Command failed: cd x && wc -l y",
    );
    assert.ok(!claimHint(h));
  });

  test("N4: timeout with a redirect in cmd → not a redirect problem, NO claim", () => {
    const cmd = "sleep 5 2>/dev/null";
    const h = shellPreflightHints(cmd, MAC, "Command timed out after 30 seconds");
    assert.ok(!claimHint(h));
  });

  test("N5: no failure text → NO claim (failure-gated like P3-40)", () => {
    const h = shellPreflightHints(TESSERACT, MAC, "");
    assert.ok(!claimHint(h));
  });

  test("N6: success result is returned untouched by attachShellHints", () => {
    const ok = { success: true, stdout: "fine" };
    assert.strictEqual(attachShellHints(ok, TESSERACT, MAC), ok);
  });

  test("N7: hint is appended to the failed result's error carrier, never replaces it", () => {
    const base = noOutput(TESSERACT);
    const r = attachShellHints({ success: false, error: base }, TESSERACT, MAC);
    assert.ok(r.error.includes(PREAMBLE), "original text intact");
    assert.match(r.error, /shell preflight:/);
    assert.ok(claimHint(r.error));
  });
});

describe("P3-86 — fail-first", () => {
  test.skipIf(process.platform === "win32")(
    // TODO(windows-variant): environment-dependent output shape — needs Windows variant
    "G6: the parent of the introducing commit had no self-silence claim",
    () => {
      const { execSync, execFileSync } = require("node:child_process");
      const REPO = path.join(__dirname, "..", "..", "..");
      const shas = execSync("git log --format=%H -S selfSilencedStderr -- src/runtime/loop-engine/shell-preflight.js", {
        cwd: REPO,
        maxBuffer: 24 * 1024 * 1024,
      })
        .toString()
        .split("\n")
        .filter(Boolean);
      if (shas.length === 0) return; // shallow clone — nothing to verify
      const intro = shas[shas.length - 1]; // git log is newest-first
      const old = execFileSync("git", ["show", `${intro}^:src/runtime/loop-engine/shell-preflight.js`], {
        timeout: 120000,
        cwd: REPO,
        maxBuffer: 24 * 1024 * 1024,
      }).toString();
      assert.ok(!claimHint(old));
    },
  );
});
