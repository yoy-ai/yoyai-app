/**
 * U3 φ5 acceptance tests — download-guard (P3) + os-dialog-guard (P1)
 *
 * [debt 2026-11-13] vitest expect() is the single owner of the verdict
 * (same defect class + template as u3-mac-modal-guard / u3-popup-dispatcher #2286).
 * Before: every case pushed its verdict into a private pass/fail counter, printed
 * its own PASS/FAIL line, and the whole file was one self-invoking IIFE whose
 * verdict was a shell exit code derived from that private fail counter — the
 * exit_test failure mode (worker dies instead of naming the broken check). D8 was
 * `t(name, async () => {})`,
 * a stub that could not fail; the 7 mock-runner rows hid inside the IIFE and were
 * never announced. Now one it() per case; MOCK_RUNNER_CASES stays the single owner
 * of the rows. vitest globals come from the vitest config (do NOT require("vitest")).
 */
"use strict";
const dl = require("../../tools/download-guard.js");
const od = require("../../tools/os-dialog-guard.js");

/* ═══ download-guard (P3) ═══ */
it("D1 ext list is Boss-approved superset (core5 ⊆ list)", () => {
  for (const core of ["exe", "dmg", "sh", "bat", "msi"]) {
    expect(dl.DANGEROUS_EXT_RE.test("installer." + core), core + " must deny").toBe(true);
  }
});
it("D2 dangerous deny table", () => {
  for (const f of ["a.exe", "x.DMG", "b.sh", "c.bat", "d.msi", "e.cmd", "f.js", "g.vbs", "h.scr", "i.pkg"]) {
    const r = dl.parseDownloadWillBegin({ guid: "g1", url: "https://x", suggestedFilename: f });
    expect(dl.classifyDownload(r).verdict, f).toBe("deny");
  }
});
it("D3 safe files pass (pdf/zip/png/csv)", () => {
  for (const f of ["report.pdf", "pics.zip", "img.PNG", "data.csv"]) {
    const r = dl.parseDownloadWillBegin({ guid: "g2", url: "u", suggestedFilename: f });
    expect(dl.classifyDownload(r).verdict, f).toBe("actionable");
  }
});
it("D4 uppercase dangerous still denied (case-insensitive)", () => {
  const r = dl.parseDownloadWillBegin({ guid: "g3", url: "u", suggestedFilename: "VIRUS.EXE" });
  expect(r.dangerous).toBe(true);
});
it("D5 classifyDownload garbage → undecided (never assume)", () => {
  expect(dl.classifyDownload(null).verdict).toBe("undecided");
  expect(dl.classifyDownload(undefined).verdict).toBe("undecided");
});
it("D6 parse handles missing fields", () => {
  const r = dl.parseDownloadWillBegin({});
  expect([r.guid, r.ext, r.dangerous]).toEqual(["", "", false]);
});
it("D7 buildSetDownloadBehaviorCmd shape", () => {
  const c = dl.buildSetDownloadBehaviorCmd("deny");
  expect(c.method).toBe("Browser.setDownloadBehavior");
  expect(c.params.behavior).toBe("deny");
});
it("D8 cancelDownload truth table: ok → true, no session → false, send throws → false", async () => {
  expect(await dl.cancelDownload({ send: async () => true }, "g1")).toBe(true);
  expect(await dl.cancelDownload(null, "g1")).toBe(false);
  expect(
    await dl.cancelDownload(
      {
        send: async () => {
          throw new Error("x");
        },
      },
      "g1",
    ),
  ).toBe(false);
});
it("D8b malformed session (send is not a function) → false, never throws", async () => {
  expect(await dl.cancelDownload({ send: "not-a-fn" }, "g")).toBe(false);
});
it("D8c swallowed CDP error reaches console (owner is a real log, not a silent array)", async () => {
  // [DEBT 2026-11-16 row 319] Regression pin. The single sink noteSwallowed used to
  // only push into an in-memory array capped at 8, so a failing cancelDownload was
  // invisible in production: three catch sites routed to an "owner" that no human
  // ever saw. The array alone must never be the only trace.
  const spy = vi.spyOn(console, "warn").mockImplementation(() => {});
  try {
    await dl.cancelDownload(
      {
        send: async () => {
          throw new Error("cdp gone");
        },
      },
      "g9",
    );
    expect(spy).toHaveBeenCalledTimes(1);
    const line = String(spy.mock.calls[0][0]);
    expect(line).toContain("cancelDownload");
    expect(line).toContain("cdp gone");
    expect(line).not.toContain("\n");
    expect(line.length).toBeLessThanOrEqual(80);
  } finally {
    spy.mockRestore();
  }
});
it("D8d sink cannot throw when console.warn is absent (optional call, no try/catch)", async () => {
  const orig = console.warn;
  console.warn = undefined;
  try {
    expect(
      await dl.cancelDownload(
        {
          send: async () => {
            throw new Error("x");
          },
        },
        "g10",
      ),
    ).toBe(false);
    expect(dl.swallowedErrors().length).toBeGreaterThan(0);
  } finally {
    console.warn = orig;
  }
});

/* ═══ os-dialog-guard (P1) ═══ */
it("O1 probe script read-only (no click/press)", () => {
  expect(/click button|AXPress|perform action/.test(od.buildFileDialogProbeScript())).toBe(false);
});
it("O2 probe requires dialog/sheet role", () => {
  const s = od.buildFileDialogProbeScript();
  expect([/AXDialog/.test(s), /AXSheet/.test(s)]).toEqual([true, true]);
});
it("O3 probe parses open/save/none/unknown", () => {
  expect(od.parseFileDialogProbe("YOY_DIALOG_NONE")).toEqual({ action: "none", dialogType: "", title: "" });
  const f = od.parseFileDialogProbe("YOY_DIALOG_FOUND:open:File Open");
  expect([f.action, f.dialogType]).toEqual(["found", "open"]);
  expect(od.parseFileDialogProbe("junk").action).toBe("unknown");
});
it("O4 cancel parses cancelled/fail/none", () => {
  expect(od.parseFileDialogCancel("YOY_DIALOG_CANCELLED:save:Save As").action).toBe("cancelled");
  expect(od.parseFileDialogCancel("YOY_DIALOG_FAIL:open:Open").action).toBe("fail");
  expect(od.parseFileDialogCancel("YOY_DIALOG_NONE").action).toBe("none");
});
it("O5 SAFE DEFAULT: cancel script presses Cancel only (no path fill, no default button)", () => {
  const s = od.buildFileDialogCancelScript();
  expect(/button "Cancel"/.test(s)).toBe(true);
  expect(/set value of|keystroke|value of text field/.test(s), "no path/keyboard fill").toBe(false);
});

/* ── mock-runner truth tables: one it() per row of the single table ── */

/* Single owner of the two-call shape behind D13–D15: the runner is called once to
   find the dialog and again to cancel it, so only the call carrying a press verb
   answers with the cancel-step stdout. */
function cancelFlow(cancelStdout, foundStdout) {
  return od.tryDismissFileDialog(async (s) =>
    /AXPress|click button/.test(s) ? { success: true, stdout: cancelStdout } : { success: true, stdout: foundStdout },
  );
}

const MOCK_RUNNER_CASES = [
  [
    "D9 arm+none flow",
    async () => od.tryDismissFileDialog(async () => ({ success: true, stdout: "YOY_DIALOG_NONE" })),
    { action: "none" },
  ],
  [
    "D10 probe garbage → unknown",
    async () => od.tryDismissFileDialog(async () => ({ success: true, stdout: "weird" })),
    { action: "unknown" },
  ],
  [
    "D11 runner throws → unknown",
    async () =>
      od.tryDismissFileDialog(async () => {
        throw new Error("x");
      }),
    { action: "unknown" },
  ],
  [
    "D12 runner fails → unknown",
    async () => od.tryDismissFileDialog(async () => ({ success: false })),
    { action: "unknown" },
  ],
  [
    "D13 cancelled",
    () => cancelFlow("YOY_DIALOG_CANCELLED:open:File Open", "YOY_DIALOG_FOUND:open:File Open"),
    { action: "cancelled", dialogType: "open" },
  ],
  [
    "D14 cancel fail",
    () => cancelFlow("YOY_DIALOG_FAIL:save:Save As", "YOY_DIALOG_FOUND:save:Save As"),
    { action: "fail", dialogType: "save" },
  ],
  [
    "D15 race: dialog gone at cancel step → cancelled parse NONE",
    () => cancelFlow("YOY_DIALOG_NONE", "YOY_DIALOG_FOUND:open:Open"),
    { action: "none" },
  ],
];
for (const [name, probe, expected] of MOCK_RUNNER_CASES) {
  it(name, async () => {
    const r = await probe();
    for (const key of Object.keys(expected)) expect(r[key], name + " → " + key).toBe(expected[key]);
  });
}

/* ── REAL-MACHINE SMOKE (macOS live): probe must be read-only & non-blocking ──
   darwin-gated per p3-113 precedent: off darwin /usr/bin/osascript does not
   exist (ENOENT), so E1 reports skipped — not a pass, not a failure. */
it.skipIf(process.platform !== "darwin")(
  "E1 real-machine file-dialog probe is read-only & non-blocking",
  async (ctx) => {
    // [debt 3.0] unattended / TTY-denied → named ctx.skip via the shared owner
    // (../probes/osascript-env.cjs); attended boxes keep the full assertions,
    // and genuine script defects still FAIL — now with stderr visible.
    const { execFile } = require("child_process");
    const path = require("path"),
      fs = require("fs"),
      os = require("os");
    const { envSkipReason } = require("../probes/osascript-env.cjs");
    const tmp = path.join(os.tmpdir(), "yoy-phi5-probe.scpt");
    fs.writeFileSync(tmp, od.buildFileDialogProbeScript());
    const real = await new Promise((resolve) => {
      execFile("/usr/bin/osascript", [tmp], { timeout: 5000 }, (err, stdout, stderr) =>
        resolve({ err: err || null, out: String(stdout || "").trim(), stderr: String(stderr || "") }),
      );
    });
    const skipWhy = real.err ? envSkipReason(real.err, real.stderr, real.out) : "";
    if (skipWhy) ctx.skip(skipWhy.slice(0, 200));
    const blob = (real.err ? real.err.message : "") + "\n" + real.stderr;
    expect(real.err === null || /ASS|not allowed|assistive|not authorized/i.test(blob), String(blob).trim()).toBe(true);
    const parsed = od.parseFileDialogProbe(real.out);
    expect(["none", "found", "unknown"]).toContain(parsed.action);
  },
);
