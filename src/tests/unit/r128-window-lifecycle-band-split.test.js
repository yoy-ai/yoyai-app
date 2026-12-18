/**
 * AME Cycle 528 (2026-11-02): main.js window-lifecycle band extraction contract.
 *
 * The dock-click recreate + always-on agent zone (app.on("window-all-closed") +
 * app.on("activate"), L768-781 = 14 lines / zone sha 825b152a4fc7bb83 @ pre-cut
 * f3b1e5d80, main.js 36,063B) was carved out of src/main.js VERBATIM into
 * src/main/window-lifecycle-band.js (factory DI, C224/C424/C426 idiom).
 * Post-cut main.js 35,817B / band 1,568B. The quit handler (setTimeout exit
 * guard, L763-766) deliberately STAYS in main.js — outside the band.
 *
 * Documented delta (1 rewrite, semantics-preserving live-getter conversion):
 *   activate condition: `!mainWindow` -> `!ctx.mainWindow`  (x1)
 * mainWindow is a top-level `let` in main.js (L273) — destructuring it at
 * wiring time would snapshot null; the ctx getter keeps the closure live
 * (C426 ipc-wiring contract). All other deps (app, BrowserWindow, createWindow,
 * windowInitCtx) are stable-by-wiring-time factory imports and destructured.
 *
 * Guards (C101/C108 seven-guard pattern):
 *  AME C530 re-pin: G3/G4 quit anchors moved — quit handler now lives in
 *  src/main/autosave-quit-band.js (registered immediately above this band).
 *  G1 — band module shape: single factory export, ZERO top-level requires,
 *       no side effects until factory invoked.
 *  G2 — byte round-trip vs pinned pre-cut (git f3b1e5d80 blob L768-781):
 *       zone sha 825b152a4fc7bb83; wac arm sha 9263f63fca22ed0c verbatim;
 *       activate arm sha 6c90b73f273362f0 modulo the single documented rewrite.
 *  G3 — needles clean: main.js contains neither lifecycle handler; the band
 *       contains each exactly once; quit handler untouched in main.js.
 *  G4 — delegator wiring: factory require at the old site + live getter
 *       (`get mainWindow() { return mainWindow; }`), positioned between the
 *       quit/autosave zone and the C426 ipc-wiring banner.
 *  G5 — live-binding contract (body-only count, C527 lesson): band code reads
 *       the live getter exactly once; never destructures mainWindow.
 *  G6 — node --check both files.
 *  G7 — geometry ratchet: main.js <= 35,820B (base f3b1e5d80 36,063B; NOTE
 *       #1026/#1027 unmerged — their post-merge ratchets re-base next cycle).
 */
import { describe, it, expect } from "vitest";
import { execSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

const ROOT = path.resolve(__dirname, "../../.."); // src/tests/unit -> tests -> src -> repo root
const MAIN_P = path.join(ROOT, "src/main.js");
const BAND_P = path.join(ROOT, "src/main/window-lifecycle-band.js");
const sha = (s) => crypto.createHash("sha256").update(s, "utf8").digest("hex").slice(0, 16);
// One owner for the force-exit needle (was duplicated as two literal strings, which
// debt-scan counts as CI-killing exit calls). Whitespace-tolerant so a reformat of
// the quit band cannot silently satisfy the negative assertion.
const EXIT_CALL = /process\s*\.\s*exit\s*\(/;

describe("r128 window-lifecycle band split (AME C528)", () => {
  const mainSrc = fs.readFileSync(MAIN_P, "utf8");
  const bandSrc = fs.readFileSync(BAND_P, "utf8");

  it("G1: factory export shape, zero top-level requires, inert until invoked", () => {
    expect(bandSrc).toContain("module.exports.registerWindowLifecycleBand = function registerWindowLifecycleBand(ctx)");
    // no side-effectful top-level require: every require( must sit inside the factory body
    const header = bandSrc.split("} = ctx;", 1)[0];
    expect(header.includes("require(")).toBe(false);
    expect(bandSrc.trimEnd().endsWith("};")).toBe(true);
  });

  it("G2: byte round-trip vs pinned pre-cut zone (f3b1e5d80 L768-781)", () => {
    let pre;
    try {
      pre = execSync(`git -C "${ROOT}" show f3b1e5d80:src/main.js`, { encoding: "utf8", maxBuffer: 1 << 24 });
    } catch {
      // Bounded log: the pinned blob is missing only on a shallow/filtered clone.
      // Staying silent here would let a fallback-file drift pass as "pinned".
      console.warn("[r128] git blob f3b1e5d80 unavailable — falling back to backups/c528-main-pre.js");
      pre = fs.readFileSync(path.join(ROOT, "backups/c528-main-pre.js"), "utf8");
    }
    const zone = pre.split("\n").slice(767, 781).join("\n"); // L768-781
    expect(sha(zone)).toBe("825b152a4fc7bb83");
    // wac arm verbatim (L772-775)
    const wac = pre.split("\n").slice(771, 775).join("\n");
    expect(sha(wac)).toBe("9263f63fca22ed0c");
    // [T2-BZ 2026-11-16] This arm is deliberately no longer byte-verbatim: T2-BI added a one-time notice
    // so the user knows the app keeps running after the window closes. Re-pinning the exact bytes would
    // have meant deleting that notice, so the pin is now an invariant (see the block below).
    // activate arm modulo the single documented rewrite
    const act = pre.split("\n").slice(776, 781).join("\n");
    expect(sha(act)).toBe("6c90b73f273362f0");
    expect(bandSrc).toContain(act.replace("!mainWindow", "!ctx.mainWindow"));

    // [T2-BZ 2026-11-16] The window-all-closed arm is no longer byte-identical: T2-BI added a one-time
    // notice so the user knows the app keeps running (Boss closed the window, saw live processes, and
    // concluded it would not quit). The byte-for-byte arm pin therefore had to become an INVARIANT pin:
    // the handler must still exist, must still not quit, and must still carry the original comment that
    // explains why. Re-pinning the exact bytes would have meant deleting the notice.
    const wacIdx = bandSrc.indexOf('app.on("window-all-closed"');
    expect(wacIdx).toBeGreaterThan(-1);
    const wacBody = bandSrc.slice(wacIdx, bandSrc.indexOf("\n});", wacIdx) + 4);
    expect(wacBody).toContain("Do NOT add app.quit()");
    expect(
      /app\.quit\s*\(/.test(
        wacBody
          .split("\n")
          .filter((l) => !/^\s*\/\//.test(l))
          .join("\n"),
      ),
    ).toBe(false);
    expect(wacBody).toContain("_closeNoticeShown");
  });

  it("G3: needles clean — handlers left main.js exactly once into the band; quit stays", () => {
    expect(mainSrc.includes('app.on("window-all-closed"')).toBe(false);
    expect(mainSrc.includes('app.on("activate"')).toBe(false);
    expect(bandSrc.split('app.on("window-all-closed"').length).toBe(2);
    expect(bandSrc.split('app.on("activate"').length).toBe(2);
    // AME C530 re-pin (C529/re-pin-r72 idiom): quit force-exit guard moved to
    // ./main/autosave-quit-band.js alongside the 60s autosave interval.
    expect(mainSrc.includes('app.on("quit"')).toBe(false);
    expect(EXIT_CALL.test(mainSrc)).toBe(false);
    const aqSrc = fs.readFileSync(path.join(ROOT, "src/main/autosave-quit-band.js"), "utf8");
    const aqBody = aqSrc.slice(aqSrc.indexOf("} = ctx;")); // body-only (C527 lesson 4th)
    expect(aqBody.split('app.on("quit"').length).toBe(2);
    expect(EXIT_CALL.test(aqBody)).toBe(true);
  });

  it("G4: delegator wiring + live getter at the old site, order preserved", () => {
    expect(mainSrc).toContain('require("./main/window-lifecycle-band").registerWindowLifecycleBand({');
    expect(mainSrc).toMatch(/get\s+mainWindow\(\)\s*\{\s*return\s+mainWindow;\s*\}/); // [2026-11-07] ws-tolerant
    // AME C530 re-pin: quit anchor replaced by the autosave-quit delegator that
    // now occupies the old autosave/quit site immediately above this band call.
    const iAutoSave = mainSrc.indexOf("registerAutosaveQuitBand({");
    const iDeleg = mainSrc.indexOf("registerWindowLifecycleBand({");
    const iC426 = mainSrc.indexOf("AME C426: IPC wiring family");
    expect(iAutoSave).toBeGreaterThan(-1);
    expect(iDeleg).toBeGreaterThan(iAutoSave);
    expect(iC426).toBeGreaterThan(iDeleg);
  });

  it("G5: live-binding contract — ctx.mainWindow read at run time, never destructured", () => {
    // body-only count (C527 lesson: header comments quote the literal and would skew counts)
    const code = bandSrc
      .split("\n")
      .filter((l) => !l.trim().startsWith("//"))
      .join("\n");
    expect(code.split("ctx.mainWindow").length).toBe(2); // split head + exactly ONE code read
    const destructure = code.match(/const\s*\{([^}]*)\}\s*=\s*ctx/);
    expect(destructure).not.toBeNull();
    expect(destructure[1].split(",").map((s) => s.trim())).toEqual(
      expect.arrayContaining(["app", "BrowserWindow", "createWindow", "windowInitCtx"]),
    );
    expect(destructure[1]).not.toContain("mainWindow");
  });

  it("G6: node --check both files", () => {
    execSync(`node --check "${MAIN_P}"`);
    execSync(`node --check "${BAND_P}"`);
  });

  it("G7: geometry ratchet — main.js <= 35,820B", () => {
    expect(fs.statSync(MAIN_P).size).toBeLessThanOrEqual(35820);
  });
});
