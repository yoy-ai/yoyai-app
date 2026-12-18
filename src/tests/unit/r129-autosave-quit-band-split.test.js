/**
 * AME Cycle 530 (2026-11-02): main.js autosave + quit-guard band extraction contract.
 *
 * The 60s chat-history auto-save interval + app.on("quit") force-exit guard zone
 * (L745-766 = 22 lines / 678B / zone sha 094d50022bac9d36 @ pre-cut 33d1b653d,
 * main.js 35,817B) was carved out of src/main.js VERBATIM into
 * src/main/autosave-quit-band.js (factory DI, C224/C424/C426 idiom).
 * Post-cut main.js 35,523B / band 1,527B.
 *
 * Zero documented rewrites (unlike C528's ctx.mainWindow live-getter conversion):
 * relayState is a module singleton (./main/chatroom-relay-state) — passing the same
 * instance via ctx keeps live property mutations visible; app is stable by wiring
 * time. Zone body is byte-identical.
 *
 * Guards (C101/C108 seven-guard pattern):
 *  G1 — band module shape: single factory export, ZERO top-level requires,
 *       no side effects until factory invoked.
 *  G2 — byte round-trip vs pinned pre-cut (git 33d1b653d blob L745-766):
 *       zone sha 094d50022bac9d36; auto arm sha 7a9e4138253f2e80 verbatim;
 *       quit arm sha a6e90d79eb24642e verbatim.
 *  G3 — needles clean: main.js contains neither _autoSaveTimer nor the quit
 *       handler; the band contains each exactly once.
 *  G4 — delegator wiring: registerAutosaveQuitBand({ app, relayState }) at the
 *       old site, ordered between the _cleanupAllChildProcesses alias and the
 *       C528 window-lifecycle delegator (which precedes the C426 ipc banner).
 *  G5 — zero-rewrite contract (body-only, C527 lesson): the zone body carries
 *       no ctx.* conversion; ctx destructure limited to { app, relayState }.
 *  G6 — node --check both files.
 *  G7 — geometry ratchet: main.js <= 35,530B (base 33d1b653d 35,817B; NOTE
 *       #1026/#1027/#1028 unmerged — post-merge ratchets re-base next cycle).
 */
import { describe, it, expect } from "vitest";
import { execSync } from "node:child_process";
import crypto from "node:crypto";
import fs from "node:fs";
import path from "node:path";

const ROOT = path.resolve(__dirname, "../../.."); // src/tests/unit -> src -> repo root (r128 idiom)
const MAIN_P = path.join(ROOT, "src/main.js");
const BAND_P = path.join(ROOT, "src/main/autosave-quit-band.js");
const sha = (s) => crypto.createHash("sha256").update(s, "utf8").digest("hex").slice(0, 16);

describe("r129 autosave + quit-guard band split (AME C530)", () => {
  const mainSrc = fs.readFileSync(MAIN_P, "utf8");
  const bandSrc = fs.readFileSync(BAND_P, "utf8");

  it("G1: factory export shape, zero top-level requires, inert until invoked", () => {
    expect(bandSrc).toContain("module.exports.registerAutosaveQuitBand = function registerAutosaveQuitBand(ctx)");
    const header = bandSrc.split("} = ctx;", 1)[0];
    expect(header.includes("require(")).toBe(false);
    expect(bandSrc.trimEnd().endsWith("};")).toBe(true);
  });

  it("G2: byte round-trip vs pinned pre-cut zone (33d1b653d L745-766)", () => {
    let pre;
    try {
      pre = execSync(`git -C "${ROOT}" show 33d1b653d:src/main.js`, { encoding: "utf8", maxBuffer: 1 << 24 });
    } catch {
      pre = fs.readFileSync(path.join(ROOT, "backups/c530-main-pre.js"), "utf8");
    }
    const zone = pre.split("\n").slice(744, 766).join("\n"); // L745-766
    expect(sha(zone)).toBe("094d50022bac9d36");
    // [W1113-G1 2026-11-13] The band gained ONE bounded log-once line in the silent
    // catch (debt queue transform #1), so byte-equal containment is re-pinned as a
    // sha256 content snapshot of the instrumented zone (queue transform #3). The
    // three historical pins above still bind the PRE-CUT source verbatim.
    const silentLine = "    /* silent — don't crash on save error */";
    const logLine =
      '    if (!_autoSaveBandLog) { _autoSaveBandLog = true; console.warn("[autosave-quit-band] saveHistory failed:", e && e.message); } // [W1113-G1 bounded]';
    const instrumentedZone = zone.replace(silentLine, silentLine + "\n" + logLine);
    expect(sha(instrumentedZone)).toBe("83dfcaa0cdafca33");
    expect(bandSrc).toContain(instrumentedZone); // instrumented zone verbatim inside the band
    const auto = pre.split("\n").slice(744, 756).join("\n"); // L745-756 autosave arm
    expect(sha(auto)).toBe("7a9e4138253f2e80");
    const quit = pre.split("\n").slice(760, 766).join("\n"); // L761-766 quit arm
    expect(sha(quit)).toBe("a6e90d79eb24642e");
  });

  it("G3: needles clean — autosave interval and quit handler left main.js exactly once into the band", () => {
    expect(mainSrc.includes("_autoSaveTimer")).toBe(false);
    expect(mainSrc.includes('app.on("quit"')).toBe(false);
    const body = bandSrc.slice(bandSrc.indexOf("} = ctx;")); // body-only (C527 lesson 4th)
    // [W1110-A19 2026-11-10] count-only re-pin 3→4: a third occurrence is added OUTSIDE
    // the verbatim zone (the module-handle capture `_autosaveBandTimer = _autoSaveTimer;`
    // that makes stopAutosaveQuitBand() possible). The zone itself is untouched — G2's
    // byte round-trip and G5's zero-rewrite contract still pin it verbatim.
    expect(body.split("_autoSaveTimer").length).toBe(4); // decl + unref + teardown capture
    expect(body.split('app.on("quit"').length).toBe(2);
    // crash-handler call sites keep their own saveHistory calls (out of zone)
    expect(mainSrc).toContain("if (relayState.chatroomRelay) relayState.chatroomRelay.saveHistory();");
  });

  it("G4: delegator wiring at the old site, order alias < autosave-quit < window-lifecycle < C426", () => {
    expect(mainSrc).toContain('require("./main/autosave-quit-band").registerAutosaveQuitBand({ app, relayState });');
    const iAlias = mainSrc.indexOf("_shutdownOrch.cleanupAllChildProcesses;");
    const iAuto = mainSrc.indexOf("registerAutosaveQuitBand({");
    const iWlb = mainSrc.indexOf("registerWindowLifecycleBand({");
    const iC426 = mainSrc.indexOf("AME C426: IPC wiring family");
    expect(iAlias).toBeGreaterThan(-1);
    expect(iAuto).toBeGreaterThan(iAlias);
    expect(iWlb).toBeGreaterThan(iAuto);
    expect(iC426).toBeGreaterThan(iWlb);
  });

  it("G5: zero-rewrite contract — zone body carries no ctx.* conversion (body-only)", () => {
    let pre;
    try {
      pre = execSync(`git -C "${ROOT}" show 33d1b653d:src/main.js`, { encoding: "utf8", maxBuffer: 1 << 24 });
    } catch {
      pre = fs.readFileSync(path.join(ROOT, "backups/c530-main-pre.js"), "utf8");
    }
    const zone = pre.split("\n").slice(744, 766).join("\n");
    expect(zone.includes("ctx.")).toBe(false); // no live-getter rewrite needed this cycle
    expect(bandSrc).toContain("const { app, relayState } = ctx;");
    // body-only scan (C527 lesson): strip header comment block before counting ctx reads
    const body = bandSrc.slice(bandSrc.indexOf("} = ctx;"));
    expect((body.match(/ctx\./g) || []).length).toBe(0);
  });

  it("G6: node --check both files", () => {
    execSync(`node --check "${MAIN_P}"`);
    execSync(`node --check "${BAND_P}"`);
  });

  it("G7: geometry ratchet — main.js <= 35,530B", () => {
    expect(fs.statSync(MAIN_P).size).toBeLessThanOrEqual(35_530);
  });
});
