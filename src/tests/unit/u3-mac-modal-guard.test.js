/** U3 φ4 acceptance tests — mac-modal-guard (mock runner table + invariants) */
"use strict";
// [debt 2026-11-13] vitest expect() is the single owner of the verdict
// (same defect class + template as u3-popup-dispatcher #2286).
// Before: 21 cases pushed verdicts into a private pass/fail counter and printed
// their own PASS/FAIL lines, so the runner saw ONE test gated by a magic floor
// `expect(pass).toBeGreaterThanOrEqual(14)` — up to 7 checks could vanish and it
// stayed green. Now one it() per case. vitest globals come from the vitest config
// (do NOT require("vitest")): staying CJS keeps `node --check` meaningful.

const g = require("../../tools/mac-modal-guard.js");

/* ── probe parser ── */
it("P1 probe NONE", () => {
  expect(g.parseProbeOutcome("YOY_MODAL_NONE").action).toBe("none");
});

it("P2 probe FOUND passes title through (sanitation lives OSA-side)", () => {
  const r = g.parseProbeOutcome("YOY_MODAL_FOUND:Save Changes: 3 files");
  expect(r.action).toBe("found");
  expect(r.title).toBe("Save Changes: 3 files");
});

it("P3 probe garbage → unknown (never throw)", () => {
  expect(g.parseProbeOutcome(null).action).toBe("unknown");
  expect(g.parseProbeOutcome("BLAH").action).toBe("unknown");
});

/* ── close parser (identical contract to win) ── */
it("P4 close CLOSED/SKIP/FAIL/NONE table", () => {
  expect(g.parseModalOutcome("YOY_MODAL_CLOSED:Alert").action).toBe("closed");
  expect(g.parseModalOutcome("YOY_MODAL_SKIP:Login Password").action).toBe("skip");
  expect(g.parseModalOutcome("YOY_MODAL_FAIL:Print").action).toBe("fail");
  expect(g.parseModalOutcome("YOY_MODAL_NONE").action).toBe("none");
  expect(g.parseModalOutcome("").action).toBe("unknown");
});

/* ── script builders: invariants ── */
it("P5 probe is read-only (no AXPress/perform action)", () => {
  expect(/AXPress|perform action|click button/.test(g.buildModalProbeScript())).toBe(false);
});

it("P6 probe requires AXDialog/AXSheet", () => {
  const s = g.buildModalProbeScript();
  expect(/AXDialog/.test(s)).toBe(true);
  expect(/AXSheet/.test(s)).toBe(true);
});

it("P7 close embeds CJK skip keywords + uses osa skip array", () => {
  const s = g.buildModalCloseScript();
  expect(/密碼/.test(s)).toBe(true);
  expect(/credential/.test(s)).toBe(true);
  expect(/repeat with kw in \{/.test(s)).toBe(true);
});

it("P8 close orders role-check → skip-loop → close (race guard at script start)", () => {
  const s = g.buildModalCloseScript();
  const role = s.indexOf("AXDialog");
  const skip = s.indexOf("repeat with kw");
  const press = s.indexOf("AXPress");
  expect(role).toBeGreaterThanOrEqual(0);
  expect(skip, "role checked before skip loop").toBeGreaterThan(role);
  expect(press, "close press after skip loop").toBeGreaterThan(skip);
});

it("P9 close graceful: AXCloseButtonSubrole → Cancel fallback, never kill", () => {
  const s = g.buildModalCloseScript();
  expect(/AXCloseButtonSubrole/.test(s)).toBe(true);
  expect(/button "Cancel"/.test(s)).toBe(true);
  expect(/kill|killall|force quit/i.test(s)).toBe(false);
});

it("P10 CJK literals safe: no argv dependence in contract comment", () => {
  // builders return SOURCE (file/stdin transfer), not an argv command
  expect(typeof g.buildModalCloseScript()).toBe("string");
});

/* ── tryDismissModal via mock runner (full truth table, one row per case) ── */
// single owner for the mock: a row supplies only what the OSA call returns.
// src containing AXPress/perform action is the close call, everything else probes.
const mr = (probe, close) => async (src) => {
  const out = /AXPress|perform action/.test(src) ? close : probe;
  return out === undefined ? { success: false } : { success: true, stdout: out };
};

const dismissCases = [
  ["D1 none: no dialog → none", mr("YOY_MODAL_NONE"), { action: "none" }],
  ["D2 probe fails → unknown", mr(""), { action: "unknown" }],
  ["D3 skip via JS RE (CJK title)", mr("YOY_MODAL_FOUND:登入 - 密碼"), { action: "skip", title: "登入 - 密碼" }],
  ["D4 skip via JS RE (ascii)", mr("YOY_MODAL_FOUND:Windows Security"), { action: "skip" }],
  ["D5 closed", mr("YOY_MODAL_FOUND:Save changes?", "YOY_MODAL_CLOSED:Save changes?"), { action: "closed" }],
  ["D6 close script FAIL → fail", mr("YOY_MODAL_FOUND:Alert", "YOY_MODAL_FAIL:Alert"), { action: "fail" }],
  ["D7 close race → NONE (dialog gone)", mr("YOY_MODAL_FOUND:Alert", "YOY_MODAL_NONE"), { action: "none" }],
  [
    "D8 close skipped inside OSA → skip",
    mr("YOY_MODAL_FOUND:Vault unlocked", "YOY_MODAL_SKIP:Vault unlocked"),
    { action: "skip" },
  ],
  [
    "D9 runner throws → unknown (never throw)",
    async () => {
      throw new Error("boom");
    },
    { action: "unknown" },
  ],
  ["D10 runner success:false → unknown", async () => ({ success: false }), { action: "unknown" }],
];

it.each(dismissCases)("%s", async (_name, runner, expected) => {
  const r = await g.tryDismissModal(runner);
  expect(r.action).toBe(expected.action);
  if (expected.title !== undefined) expect(r.title).toBe(expected.title);
});

/* ── REAL-MACHINE SMOKE (macOS live): probe must be read-only & non-blocking ── */
/* darwin-gated per p3-113 precedent: on the Linux CI runner /usr/bin/osascript
   does not exist (ENOENT), so E1 reports skipped — not a pass, not a failure. */
it.skipIf(process.platform !== "darwin")("E1 real-machine probe is read-only & non-blocking", async (ctx) => {
  // [debt 3.0] unattended / TTY-denied → named ctx.skip via the shared owner
  // (../probes/osascript-env.cjs); attended boxes keep the full assertions,
  // and genuine script defects still FAIL — now with stderr visible.
  const { execFile } = require("child_process");
  const os = require("os"),
    fs = require("fs"),
    path = require("path");
  const { envSkipReason } = require("../probes/osascript-env.cjs");
  const tmp = path.join(os.tmpdir(), "yoy-phi4-probe.scpt");
  fs.writeFileSync(tmp, g.buildModalProbeScript());

  const real = await new Promise((resolve) => {
    execFile("/usr/bin/osascript", [tmp], { timeout: 5000 }, (err, stdout, stderr) => {
      resolve({ err: err || null, out: String(stdout || "").trim(), stderr: String(stderr || "") });
    });
  });

  const skipWhy = real.err ? envSkipReason(real.err, real.stderr, real.out) : "";
  if (skipWhy) ctx.skip(skipWhy.slice(0, 200));
  const blob = (real.err ? real.err.message : "") + "\n" + real.stderr;
  expect(real.err === null || /ASS|not allowed|assistive|not authorized/i.test(blob), String(blob).trim()).toBe(true);
  const parsed = g.parseProbeOutcome(real.out);
  expect(["none", "found", "unknown"]).toContain(parsed.action);
});
