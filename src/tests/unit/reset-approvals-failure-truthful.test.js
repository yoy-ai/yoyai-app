// [guard-drift re-anchor 2026-12-22 — PR #5417] src/ipc/email-handlers.js touched (invalidateSafe() call added after calendar-set-ics-url — one added line; no assertion target in this file moved; suite re-run green).
// [guard-drift re-anchor 2026-12-21] Learn-My-Style (voice-learning) removal — src/renderer/index.html, src/renderer/i18n/packs/*, src/preload.js, src/ipc/email-handlers.js, src/runtime/paths.js, src/email/draft-engine.js, src/tool-handlers/a11y-tools.js, src/email/voice-learning.js (deleted). This guard was re-run green in the same change; re-anchored per the guard-drift union rule.
// [guard-drift re-anchor 2026-12-20d] src/ipc/email-handlers.js touched by the 4-level trust-ladder removal (email approval: YOY drafts, the user decides) — trust levels, auto-send countdown and their IPC/preload/i18n keys deleted; this guard re-run green in the same change.
// [re-anchor 2026-12-20 — Hugo, email digest persist] src/ipc/email-handlers.js touched (persistDigest hand-off line only — no assertion target changed). Deliberate re-pin: this guard was re-run green in the same change; no assertion edit required.
// [re-anchor 2026-12-19 — Eric, digest calendar hand-off] src/ipc/email-handlers.js touched (calendarIntelligence ctx key only — one added hand-off line, no assertion target changed). Deliberate re-pin: this guard was re-run green in the same change; no assertion edit required.
// [re-anchor 2026-12-09 — Hugo, email IMAP credential bridge] src/ipc/email-handlers.js touched (loadImapCredentials ctx key only — one added hand-off line, no assertion target changed). Deliberate re-pin: this guard was re-run green in the same change; no assertion edit required.
// reset-approvals-failure-truthful.test.js — "Reset all approvals" must not claim a revoke it did not store.
//
// DEFECT (scan-unchecked-ipc top feelable hit, 2026-11-24): src/renderer/js/security-safety.js resetAllApprovals()
// awaited window.YOY.resetApprovedTools() and never looked at the answer — it only read clearedPermanent/clearedSession.
// The main handler src/ipc/email-handlers.js "reset-approved-tools" had the mirror-image bug: it called
// `cfg.approvedTools = []; saveConfig(cfg);` and threw the saveConfig result away, then returned
// {success:true, clearedPermanent:N} unconditionally, and cleared sessionTrustedTools BEFORE knowing the write landed.
//
// saveConfig answers {success:false, error} when the atomic write fails (read-only data dir, full disk, sealed
// keystore). loadConfig() re-reads from disk, so the approvals that "were cleared" are still there — and the user was
// told "✅ Reset complete … YOY will ask again for PC access" while YOY keeps executing the approved tools without
// asking. Worse on the renderer half: with {success:false} the counts are undefined, total === 0, so the user got
// "No saved approvals found — nothing to reset." — a second, different lie about the same failed write.
//
// WHAT MUST HOLD:
//   A. renderer — a {success:false} answer surfaces as an ERROR toast carrying the reason, never "nothing to reset"
//   B. main     — a failed save answers {success:false, error} and leaves session trust intact (no phantom revoke)
"use strict";

const fs = require("fs");
const path = require("path");
const vm = require("vm");

const RENDERER = path.resolve(__dirname, "../../renderer/js/security-safety.js");
const src = fs.readFileSync(RENDERER, "utf8");
const ipcResult = require("../../renderer/js/ipc-result.js");

// Isolate the function so an assertion can never match a neighbouring handler.
function resetFnSource() {
  const start = src.indexOf("async function resetAllApprovals()");
  expect(start).toBeGreaterThan(-1);
  const end = src.indexOf("// ── Browser Trust Tier Selector", start);
  expect(end).toBeGreaterThan(start);
  return src.slice(start, end);
}

function runReset(verdict) {
  const toasts = [];
  const sandbox = {
    console,
    window: { YOY: { resetApprovedTools: async () => verdict } },
    showToast: (msg, kind) => toasts.push({ msg, kind }),
    assertIpcOk: ipcResult.assertIpcOk,
    ipcFailed: ipcResult.ipcFailed,
  };
  const ctx = vm.createContext(sandbox);
  vm.runInContext(resetFnSource() + "\n;globalThis.__run = resetAllApprovals;", ctx);
  return { toasts, run: () => ctx.__run() };
}

describe("Reset all approvals tells the user what actually happened", () => {
  it("A. a failed reset surfaces the reason as an error, not 'nothing to reset'", async () => {
    const { toasts, run } = runReset({ success: false, error: "EACCES: config.json read-only" });
    await run();
    const errorToast = toasts.find((t) => t.kind === "error");
    expect(errorToast).toBeTruthy();
    expect(errorToast.msg).toContain("EACCES: config.json read-only");
    // the old silent path: counts undefined -> total 0 -> "nothing to reset"
    expect(toasts.some((t) => /nothing to reset/i.test(t.msg))).toBe(false);
    // and no green success toast may appear on a failed reset
    expect(toasts.some((t) => t.kind === "success")).toBe(false);
  });

  it("A2. a confirmed reset still reports the real counts as success", async () => {
    const { toasts, run } = runReset({ success: true, clearedPermanent: 2, clearedSession: 1 });
    await run();
    const ok = toasts.find((t) => t.kind === "success");
    expect(ok).toBeTruthy();
    expect(ok.msg).toContain("2 permanent");
    expect(ok.msg).toContain("1 session");
  });

  it("B. the main handler answers {success:false} and keeps session trust when the write fails", () => {
    const handlerSrc = fs.readFileSync(path.resolve(__dirname, "../../ipc/email-handlers.js"), "utf8");
    const start = handlerSrc.indexOf('ipcMain.handle("reset-approved-tools"');
    expect(start).toBeGreaterThan(-1);
    const end = handlerSrc.indexOf("});", start);
    const block = handlerSrc.slice(start, end);
    // the saveConfig answer must be captured, not thrown away
    expect(block).toMatch(/const\s+\w+\s*=\s*saveConfig\(/);
    expect(block).toMatch(/success\s*===\s*false|!\s*\w+\.success|!\s*\w+\b\s*\|\|/);
    // memory may only be cleared after the durable write is confirmed: the
    // clear must come after the saveConfig line, never before it
    const saveIdx = block.indexOf("saveConfig(");
    const clearIdx = block.indexOf("sessionTrustedTools.clear()");
    expect(clearIdx).toBeGreaterThan(saveIdx);
  });
});

// [guard-drift re-anchor 2026-12-20] src/ipc/email-handlers.js touched by the Google-connectors honest-path fix;
// assertions unchanged — re-verified green by running the suite.
