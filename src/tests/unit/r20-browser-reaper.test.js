// R20-F001 regression: browser reaper must cover CDP tier (chrome-headless-shell),
// not just playwright's "Chrome for Testing". Production CDP port must be exempt.
// Source guards only — behaviour of the ps/kill loop is exercised live by the
// 10-minute sweep; here we lock the CONTRACT so nobody narrows it again.
//
// [2026-11-13] BYTE pins → CONTRACT pins: the old assertions named the
// duplication (_reapOrphanHeadlessShells as a separate loop) instead of the
// behaviour, which froze the copy-paste. Both classes must still be declared
// and swept by ONE owner; prod CDP port must still be excluded from the kill.

const fs = require("fs");
const path = require("path");

// [AME C80] web-browser.js three-way split — reaper zone now lives in web-browser-agent.js
// [AME C82] phase-2 split — reaper zone moved deeper into web-browser-agent-session.js
const WB =
  fs.readFileSync(path.join(__dirname, "../../tools/web-browser.js"), "utf8") +
  fs.readFileSync(path.join(__dirname, "../../tools/web-browser-agent.js"), "utf8") +
  fs.readFileSync(path.join(__dirname, "../../tools/web-browser-agent-session.js"), "utf8");

describe("R20-F001 reaper covers CDP tier (chrome-headless-shell)", () => {
  test("SC-1: existing playwright sweep still present", () => {
    expect(WB).toContain('grep -i "Chrome for Testing"');
  });

  test("SC-2: headless-shell sweep still declared as a reaped class", () => {
    // the class table must carry a chrome-headless-shell entry (not a dead helper)
    expect(WB).toContain("_ORPHAN_CLASSES");
    expect(WB).toContain("chrome-headless-shell");
    // must match on the actual process name, PPID==1 only (never our own children)
    expect(WB).toContain("grep chrome-headless-shell");
    expect(WB).toMatch(/\$2 == 1/);
  });

  test("SC-3: production CDP port exempt (persistent-by-design browser survives)", () => {
    // the exemption must still be evaluated against the resolved prod port …
    expect(WB).toMatch(/!== _cdpProdPortSafe\(\)/);
    // … and the safe port resolver must still have a hard fallback
    expect(WB).toContain("function _cdpProdPortSafe");
    expect(WB).toMatch(/return 9222/);
  });

  test("SC-4: every orphan class is swept by the ONE owner (10-min + boot wired)", () => {
    // single owner: the loop iterates the class table — an entry cannot be dead
    expect(WB).toMatch(/for \(const cls of _ORPHAN_CLASSES\)/);
    expect(WB).toMatch(/execSync\(cls\.ps/);
    // periodic + boot sweeps both call the reaper
    expect(WB).toContain("setInterval(reapOrphanBrowsers, 10 * 60 * 1000)");
    expect(WB).toContain("setTimeout(reapOrphanBrowsers, 30 * 1000)");
  });

  test("SC-5: kill is SIGKILL + per-pid try/catch (reaper never throws)", () => {
    const seg = WB.slice(WB.indexOf("_ORPHAN_CLASSES"));
    expect(seg).toContain("SIGKILL");
    // Pin the CONTRACT, not the prose:
    //   (a) the per-pid catch body stays comment-only (zero executable statements),
    //   (b) it still acks the "already gone" intent, and
    //   (c) SIGKILL is still the signal used.
    const perPidCatch = seg.match(/process\.kill\(hit\.pid, "SIGKILL"\);[\s\S]*?catch \(e\) \{([\s\S]*?)\n\s*\}/);
    expect(perPidCatch).not.toBeNull();
    const perPidBody = perPidCatch[1];
    // (a) comment-only body: strip block + line comments, require nothing left behind
    expect(
      perPidBody
        .replace(/\/\*[\s\S]*?\*\//g, "")
        .replace(/\/\/[^\n]*/g, "")
        .trim(),
    ).toBe("");
    // (b) intent ack preserved
    expect(perPidBody).toContain("already gone");
    // top-level guard: ps unavailable must not throw out of the reaper, and the
    // fail-open path must still leave a trail (single-owner warn-once).
    expect(seg).toMatch(/catch \(e\) \{[\s\S]*?_reaperWarnOnce\(cls\.label/);
  });

  // [2026-12-12 re-anchor, Grace — PR #5107 single launch owner]
  // web-browser-agent-session.js touched in this change: the headless singleton now launches through
  // launchChromium() (src/tools/playwright-launch.js). On a machine without the bundled Chromium that
  // starts the SYSTEM Chrome headless with a throwaway profile — a process this class table does not
  // match. Measured 2026-12-12 23:22 on this Mac: when the launcher dies, that browser exits by itself
  // within 4s (the remote-debugging pipe closes), so it is not an orphan and needs no class of its own.
  // The contract that keeps the user's real Chrome safe is the scope of the classes, pinned here.
  test("SC-6 [5107]: the fallback browser never widens the reaper onto the user's Chrome", () => {
    // class 1 still keys on Playwright's test-browser name AND a reparented (PPID 1) process
    expect(WB).toContain('grep -i "Chrome for Testing"');
    expect(WB).not.toMatch(/grep -i "Google Chrome"/);
    expect(WB).not.toContain("Google Chrome.app");
    // every class in the table still filters on PPID 1
    const table = WB.slice(WB.indexOf("const _ORPHAN_CLASSES"), WB.indexOf("function reapOrphanBrowsers"));
    const psPipes = table.match(/ps: `[^`]*`/g) || [];
    expect(psPipes.length).toBeGreaterThanOrEqual(2);
    for (const pipe of psPipes) expect(pipe).toContain("$2 == 1");
  });
});
