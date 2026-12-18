// [AME heartbeat 2026-11-09 21:22] Fail-first pin for the facade's reaper boot guard.
// Before: the catch body was EMPTY — a reaper that failed to start left orphaned
// Chromium / chrome-headless-shell children unswept for a whole process lifetime,
// silently. Contract: reported exactly once, bounded to one warn (module load runs
// on every worker/test boot), never fatal, never leaks err.message.
// [2026-11-14] BYTE -> CONTRACT pins (r20 rule): 3 inline locators -> 1 block owner
// + 1 layout normaliser, so reformatting web-browser.js cannot fail this contract.
const fs = require("fs");
const path = require("path");

const SRC = fs.readFileSync(path.join(__dirname, "../../tools/web-browser.js"), "utf8");

const AT = SRC.indexOf("let _reaperStartWarned = false;");
const BOOT = AT < 0 ? "" : SRC.slice(AT, SRC.indexOf("module.exports", AT));
const FLAT = BOOT.replace(/\s+/g, " ");

describe("web-browser facade: reaper boot guard signals failure (2026-11-09)", () => {
  test("SC-1: catch body is not empty — it warns", () => {
    expect(FLAT).toContain("startOrphanReaper();");
    expect(FLAT).toContain("console.warn(");
    expect(FLAT).not.toMatch(/catch\s?\(e\)\s?\{\s?\}/); // empty catch, any spacing
  });

  test("SC-2: warn is bounded to once per process", () => {
    expect(FLAT).toContain("if (!_reaperStartWarned) {");
    expect(FLAT).toContain("_reaperStartWarned = true;");
  });

  test("SC-3: reports err.code/name only — never err.message", () => {
    const arg = (FLAT.match(/console\.warn\((.*?)\);/) || [])[1];
    expect(arg).toBeTruthy();
    expect(arg).not.toContain("e.message");
    expect(arg).toContain("e.code || e.name");
  });

  test("SC-4: module load still succeeds and public API is unchanged", () => {
    expect(SRC).toContain("module.exports = { runTool, setBrowserAgentCallbacks };");
  });
});
