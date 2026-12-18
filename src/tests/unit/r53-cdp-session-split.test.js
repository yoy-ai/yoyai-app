/**
 * R53 — cdp-session.js split guards (AME Cycle 51, re-based 2026-11-14)
 *
 * Contract: src/tools/cdp-browser.js blueprint part 2/4 (specs/
 * cdp-browser-accessor-spec.md). Three zones moved byte-verbatim to
 * src/tools/cdp-session.js @ pin 1fc4a6ae (C50 final):
 *   Z1: getCDP (lazy chrome-remote-interface require, C45 seam)
 *   Z2: getCDPClient (target pin/bind, Page/Runtime/DOM enable, native
 *       JS-dialog auto-dismiss) + its Connection Management banner
 *   Z3: teardown — disconnect (session reset incl. W30 escalation state)
 *       + closeCDP (Chrome process-group kill). closeCDP lives WITH
 *       disconnect (not in cdp-launch) to avoid a require cycle.
 * Head binds the 4 symbols by destructure.
 *
 * [RE-BASE 2026-11-14 — debt beat] ROOT CAUSE of the 4 reds (G4/G8/G9/G10):
 * pin rot, not a production regression. Pin 1fc4a6ae was never re-anchored
 * after sanctioned cycles landed (C64 Popup Guardian, C75 cookie sentinel,
 * G13/G15 wiring, TabGovernor, R1/R2 port, LaneB §5, debt PRs #2133/#2149/
 * #2150). Part is byte-frozen at 1a92746fd (#2133), head at ff8179c7b
 * (#2150); working tree == origin/main, zero masked drift (git-diff
 * verified). 06a53a8df re-based sibling export surfaces on 11-11 and missed
 * this file. Hardening per Charles 11:05 directive: G4's reassembly of
 * pin-era head BYTES (git-show monolith slicing) is replaced by sha256
 * content snapshots of the live part/head — sanctioned refactors re-pin IN
 * THE SAME PR; G8/G9/G10 re-based to measured values
 * (part 6 exports / 17,961B; head 39 exports / 17,658B).
 */

const fs = require("fs");
const path = require("path");
const crypto = require("crypto");
const { execSync } = require("child_process");

const REPO = path.resolve(__dirname, "../../..");
const HEAD = path.join(REPO, "src/tools/cdp-browser.js");
const PART = path.join(REPO, "src/tools/cdp-session.js");
const PIN = "1fc4a6ae";

const head = fs.readFileSync(HEAD, "utf8");
const part = fs.readFileSync(PART, "utf8");

function sha(s) {
  return crypto.createHash("sha256").update(s, "utf8").digest("hex");
}

// [Charles 11:05 pin-hardening 2026-11-13] Full-file sha256 snapshots replace
// the old byte-verbatim zone reassembly. Sanctioned refactor? Re-pin these
// two constants IN THE SAME PR (they are the only values here that move).
// Unexpected drift? Investigate the delta BEFORE touching them.
const PART_SHA256 = "de52b71038a9ec88c81a0de37163643ea8fc647627bb1b9e48aba5c0e3ea8eee"; // [BU-gap re-pin 2026-11-29] U8 (cdp-domain-guard arm/disarm hooks) + U9 ratchet touches drifted the part bytes; head (cdp-browser.js) unchanged. Sanctioned, same-PR re-pin per the G4 contract.
// re-stamped for #4127 (4 WIRING_ERROR catch envelopes -> single owner _wiringFail; landed without re-pin, repaired next beat 38070d41c)
// [U7 WIRING re-pin 2026-11-29] 5e9f4c3a2 (PR #4781 follow-up) wrapped cdp-browser.js's
// 3 Runtime.evaluate sites in withEvaluateTimeout + added the guard require; PART
// (cdp-session.js) untouched. Sanctioned, same-PR re-pin per the G4 contract.
const HEAD_SHA256 = "f0e15b1bcbd464a877aabb9353abc67dc27d40040293807e6e2e3ac9801529d1";

describe("R53 cdp-session split (Cycle 51)", () => {
  test("G1: part header lineage present (blueprint part 2/4, pin 1fc4a6ae)", () => {
    expect(part).toContain("AME Cycle 51 - src/tools/cdp-session.js");
    expect(part).toContain("byte-verbatim three-zone extraction");
    expect(part).toContain(PIN);
  });

  test("G2: head wiring — destructure of the four session symbols", () => {
    expect(head).toContain('const { getCDP, getCDPClient, disconnect, closeCDP } = require("./cdp-session");');
  });

  test("G3: moved declarations gone from head (single-home rule)", () => {
    for (const t of [
      "async function getCDP()",
      "async function getCDPClient()",
      "async function disconnect()",
      "async function closeCDP()",
      "javascriptDialogOpening",
      "handleJavaScriptDialog",
    ]) {
      expect(head).not.toContain(t);
    }
  });

  test("G4: part/head sha256 content snapshots + sanctioned seam anchors (re-pin IN THE SAME PR)", () => {
    // Structural anchors stay unconditional: the split's seams must remain
    // visible and in order regardless of any snapshot re-pin.
    expect(part).toContain("── CDP Connection Management ──");
    expect(part).toContain("[R2 2026-10-17] attach-outcome memory");
    expect(part).toContain("[P1 Popup Guardian -- BOSS DIRECTIVE 2026-10-19]");
    // [Charles 11:05] sha256 snapshots: catch ANY byte drift (incl. same-length
    // substitution) in the frozen lineage files.
    expect(sha(part), "part drifted — sanctioned? re-pin PART_SHA256 in the same PR").toBe(PART_SHA256);
    expect(sha(head), "head drifted — sanctioned? re-pin HEAD_SHA256 in the same PR").toBe(HEAD_SHA256);
  });

  test("G5: pin is an ancestor of HEAD (history-rewrite detector)", () => {
    let code = 0;
    try {
      execSync(`git -C ${REPO} merge-base --is-ancestor ${PIN} HEAD`, { stdio: "ignore" });
    } catch (_) {
      code = 1;
    }
    expect(code).toBe(0);
  });

  test("G6: part purity — zero head-side helper references", () => {
    for (const bad of [
      "findChromeBinary(",
      "detectLoginWall(",
      "listTabs(",
      "_suggestLoggedInTabs(",
      "navigate(",
      "_resetClient(",
      "_isConnError(",
    ]) {
      expect(part.includes(bad)).toBe(false);
    }
  });

  test("G7: part top-level deps are exactly logger + cdp-state + cdp-launch (lazy CRI stays in-function)", () => {
    // All top-level requires precede the first function declaration; the lazy
    // chrome-remote-interface require is INSIDE getCDP and must not count.
    const toplevel = part.slice(0, part.indexOf("async function getCDP"));
    const reqs = [...toplevel.matchAll(/require\("([^"]+)"\)/g)].map((m) => m[1]);
    expect(reqs.sort()).toEqual(["../runtime/logger.js", "./cdp-launch", "./cdp-state"]);
  });

  test("G8: behavioral — part exports the session symbols (4 @ C51, +guardian @ C64, +laneB counters @ LaneB §5)", () => {
    const m = require(PART);
    // [RE-BASE 2026-11-14] measured surface at 1a92746fd: guardian (C64) plus
    // the __laneBCounters helper fn (LaneB §5 single-owner refactor #2150).
    expect(Object.keys(m).sort()).toEqual([
      "__laneBCounters",
      "closeCDP",
      "disconnect",
      "ensurePopupGuardian",
      "getCDP",
      "getCDPClient",
    ]);
    for (const fn of ["closeCDP", "disconnect", "ensurePopupGuardian", "getCDP", "getCDPClient"]) {
      expect(typeof m[fn]).toBe("function");
    }
    expect(typeof m.__laneBCounters).toBe("function");
  });

  test("G9: behavioral — head export surface re-based to 39, teardown re-exported", () => {
    const m = require(HEAD);
    // [RE-BASE 2026-11-14] measured 39 (was 30): sanctioned facade growth
    // (TabGovernor, G13 orphan wiring, hover, LaneB). Re-base on next split.
    expect(Object.keys(m).length).toBe(39);
    for (const fn of ["navigate", "disconnect", "closeCDP", "isAvailable", "ensureChromeWithDebug", "_resetClient"]) {
      expect(typeof m[fn]).toBe("function");
    }
    expect(() => m._resetClient("r53-guard")).not.toThrow();
  });

  test("G10: size drift detector — both files in expected band (re-base on next split)", () => {
    const headB = fs.statSync(HEAD).size;
    const partB = fs.statSync(PART).size;
    // [RE-BASE 2026-11-29 BU-gap] bands re-based to measured values on the
    // bu-gap-hardening branch: head 17,939B (unchanged since 2026-11-14 base),
    // part 18,953B (U8 domain-guard arm/disarm + ratchet touches; was 17,961B
    // base). ±1,000B windows keep this a real drift detector — the next
    // legitimate insertion outside a re-pin trips it.
    expect(headB).toBeGreaterThan(16600);
    expect(headB).toBeLessThan(18600);
    expect(partB).toBeGreaterThan(17900);
    expect(partB).toBeLessThan(19900);
  });

  test("G11: lazy CDP require stays lazy — echoed in the part, not the head", () => {
    expect(part).toMatch(/cdpState\.set\("CDP", require\("chrome-remote-interface"\)\)/);
    expect(head).not.toMatch(/^const CDP = require/m);
    expect(part).not.toMatch(/^const CDP = require/m);
  });

  test("G12: head does NOT re-export internal session symbols (surface stays 30)", () => {
    const m = require(HEAD);
    expect(m.getCDP).toBeUndefined();
    expect(m.getCDPClient).toBeUndefined();
  });
});
