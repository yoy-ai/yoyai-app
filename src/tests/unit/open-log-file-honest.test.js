// [guard-drift re-anchor 2026-12-21] Advanced-tab inline depth controls + drop percentages + remove Ultra tier (PR #5331) — src/renderer/index.html, src/renderer/js/advanced-tab.js, src/renderer/i18n/packs/en.js, src/runtime/sdk/providers.js. This guard was re-run green in the same change; re-anchored per the guard-drift union rule.
// guard-drift re-anchor 2026-12-16 (pro-reserve, PR #5193): pinned source touched by the sub-agent removal; guard re-run locally and still green — assertions unchanged.
// open-log-file-honest.test.js — the diagnostics button must not open a fabricated empty log.
//
// WHY (2026-11-23 13:45, fleet check; error-branch replay of #4436): open-log-file's happy path opens the REAL sink
// ({dataDir}/system/logs/main.log). Its catch block — taken when the data dir is not writable — fell back to
// WORKSPACE_DIR/logs/yoy.log, CREATED it empty, opened it, and returned {success:true}. Nothing writes yoy.log, so the
// user is handed a blank file and reasonably concludes their logs are gone.
//
// The decision now lives in src/ipc/log-file-target.js (pure, no electron) and the handler is a thin caller. Pinned:
//   1. sink preparable            -> open the real sink
//   2. sink not preparable, legacy file ABSENT  -> failure naming the directory; create/open nothing
//   3. sink not preparable, legacy file PRESENT -> STILL a refusal
//      [2026-11-23 15:05] This used to be pinned as "still open it (back-compat)". That was wrong: yoy.log
//      exists only as the artifact of the old catch (no writer in the app produces it), so opening it on a
//      read-only data dir replayed the blank-log symptom. See open-log-file-unwritable-surfaces-error.test.js.
//
// RED on parent (before the extraction): case 2 returned success:true and opened a created-empty legacy file.

import { describe, it, expect } from "vitest";
import { createRequire } from "node:module";
import path from "node:path";
import fs from "node:fs";

const require = createRequire(import.meta.url);
const ROOT = path.resolve(__dirname, "..", "..", "..");
const { resolveLogTarget } = require("../../ipc/log-file-target.js");

describe("log-file target", () => {
  it("sink is usable -> real sink, not legacy", () => {
    const r = resolveLogTarget({ sinkDir: "/data/system/logs", legacyExists: false });
    expect(r).toEqual({ ok: true, legacy: false });
  });

  it("sink unusable and no legacy file -> refusal that names the folder (the bug)", () => {
    const r = resolveLogTarget({
      sinkDir: "/data/system/logs",
      legacyExists: false,
      sinkError: "EACCES: permission denied",
    });
    expect(r.ok).toBe(false);
    expect(r.error).toMatch(/not writable/);
    expect(r.error).toMatch(/\/data\/system\/logs/);
    expect(r.error).toMatch(/no log file was created/i);
  });

  it("sink unusable and a legacy yoy.log exists -> still a refusal, never the blank file", () => {
    const r = resolveLogTarget({ sinkDir: "/data/system/logs", legacyExists: true, sinkError: "EACCES" });
    expect(r.ok).toBe(false);
    expect(r.error).toMatch(/not writable/);
    expect(r.error).toMatch(/no log file was created/i);
  });

  it("no sink dir at all -> refusal, never a fabricated path", () => {
    expect(resolveLogTarget({ sinkDir: "", legacyExists: false }).ok).toBe(false);
  });

  it("the handler routes through the owner and creates no fake file", () => {
    const src = fs.readFileSync(path.join(ROOT, "src/ipc/workspace-handlers.js"), "utf8");
    const at = src.indexOf('ipcMain.handle("open-log-file"');
    expect(at).toBeGreaterThan(-1);
    const block = src.slice(at, at + 1800);
    expect(block).toContain("resolveLogTarget");
    // the old shape: create the legacy file inside the catch
    expect(/ensureDir\("logs"\)[\s\S]{0,120}writeFileAtomicSync/.test(block)).toBe(false);
  });

  it("the renderer acts on a failure instead of discarding it", () => {
    const src = fs.readFileSync(path.join(ROOT, "src/renderer/js/advanced-tab.js"), "utf8");
    const at = src.indexOf("async function advOpenLogFile()");
    expect(at).toBeGreaterThan(-1);
    const nextFn = src.indexOf("\nasync function", at + 10);
    const block = src.slice(at, nextFn > at ? nextFn : at + 900);
    expect(block).toContain("success === false");
    expect(block).toContain("showToast");
  });
});
