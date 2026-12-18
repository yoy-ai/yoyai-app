// [W-audit interval-leaks 2026-11-09] Reaper timer release pins (fail-first).
// Fix tick 12:11: web-browser-agent-session.js L207 `_reaperTimer` was bound
// but never released/unref'd; L209 boot-sweep setTimeout handle was dropped.
// In any node-only path that requires this module (test runners, scripts) the
// 10-min interval pinned the event loop for the process lifetime.
//
// Source-contract style (same precedent as r20-browser-reaper.test.js): the
// module registers real process signal handlers on require, so we pin the
// contract by reading the split sources, NOT by loading the module.

const fs = require("fs");
const path = require("path");

const WB =
  fs.readFileSync(path.join(__dirname, "../../tools/web-browser.js"), "utf8") +
  fs.readFileSync(path.join(__dirname, "../../tools/web-browser-agent.js"), "utf8") +
  fs.readFileSync(path.join(__dirname, "../../tools/web-browser-agent-session.js"), "utf8");

describe("W-audit interval-leaks: reaper timer release (2026-11-09)", () => {
  test("SC-1: periodic sweep still wired at 10-min interval (unchanged)", () => {
    expect(WB).toContain("setInterval(reapOrphanBrowsers, 10 * 60 * 1000)");
  });

  test("SC-2: stored _reaperTimer handle is unref'd via guarded form", () => {
    // guarded unref — same convention as scheduler health-family; the sweep
    // still runs while the process is alive but never keeps it alive.
    expect(WB).toMatch(/if \(_reaperTimer && _reaperTimer\.unref\) _reaperTimer\.unref\(\)/);
  });

  test("SC-3: boot-sweep setTimeout handle is bound and unref'd (no longer dropped)", () => {
    expect(WB).toContain("const bootSweep = setTimeout(reapOrphanBrowsers, 30 * 1000)");
    expect(WB).toMatch(/if \(bootSweep && bootSweep\.unref\) bootSweep\.unref\(\)/);
  });

  test("SC-4: single-start guard still present (idempotency unchanged)", () => {
    expect(WB).toContain("if (_reaperTimer) return;");
  });
});
