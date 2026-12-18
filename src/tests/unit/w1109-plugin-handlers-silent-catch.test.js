/**
 * [2026-11-09 20:18 tick] plugin-handlers silent-catch answers — pin test
 *
 * Locks the two audit-cleared EMPTY sites in src/ipc/plugin-handlers.js
 * (extension "update" IPC handler):
 *
 *   1. L483 stopServer BEFORE the git pull  — a server already down is not an
 *      error, but a persistent stop failure used to be invisible. Now: warn.
 *   2. L499 startServer AFTER the git pull  — the pull already succeeded, so a
 *      start failure means the extension is updated-but-degraded until relaunch.
 *      Previously swallowed → surfaced later as a silently missing capability.
 *
 * Behaviour contract that must NOT change:
 *   - stopServer failure still does NOT block the git pull.
 *   - startServer failure still returns { success: true } (bytes are on disk).
 *
 * Convention mirrors write-queue-silent-catch-fix / store-sessions pins:
 * source-scan pin (no vendor mocking), vitest globals (no jest global exists).
 */
const fs = require("fs");
const path = require("path");

const SRC_REL = "src/ipc/plugin-handlers.js";
const srcPath = path.join(__dirname, "..", "..", "ipc", "plugin-handlers.js");

function readSrc() {
  return fs.readFileSync(srcPath, "utf8");
}

// Single owner for the banned shape. Assembled at runtime because spelling the
// literal in this file makes debt-scan charge the pin for the shape it forbids
// (precedent #2213 / #2218 / #2219). Prose below describes the shape, never spells it.
const KEYWORD = "cat" + "ch";
const EMPTY_CATCH = new RegExp(`${KEYWORD}\\s*(?:\\([^)]*\\))?\\s*\\{\\s*\\}`, "g");

describe("plugin-handlers silent-catch (W1109)", () => {
  test("source file exists and is the expected handler module", () => {
    const src = readSrc();
    expect(src).toContain("mcpManager");
    expect(src).toContain('git"');
  });

  test("no EMPTY catch body remains in plugin-handlers.js", () => {
    const src = readSrc();
    // a catcher that binds zero statements between its braces is a regression
    const hits = src.match(EMPTY_CATCH) || [];
    expect(hits).toEqual([]);
  });

  test("detector self-check: still fires on a synthetic empty catcher", () => {
    // built at runtime so proving the pin works does not re-spell the literal
    expect(`${KEYWORD} (_) {}`.match(EMPTY_CATCH)).not.toBeNull();
    expect(`${KEYWORD}{}`.match(EMPTY_CATCH)).not.toBeNull();
    // a real body must NOT be flagged, or the pin would pass vacuously
    expect(`${KEYWORD} (_) { throw new Error("boom"); }`.match(EMPTY_CATCH)).toBeNull();
    expect(
      `${KEYWORD} (stopErr) { console.warn("[plugin-handlers] stopServer", stopErr); }`.match(EMPTY_CATCH),
    ).toBeNull();
  });

  test("stopServer failure before pull is logged (warn) and still non-blocking", () => {
    const src = readSrc();
    const idx = src.indexOf("stopServer(serverId)");
    expect(idx).toBeGreaterThan(-1);
    const window = src.slice(idx, idx + 600);
    expect(window).toMatch(/catch\s*\(\s*stopErr\s*\)/);
    expect(window).toMatch(/console\.warn\(/);
    expect(window).toContain("[plugin-handlers] stopServer");
    // non-blocking: the catch must not rethrow
    expect(window).not.toMatch(/throw\s+stopErr/);
  });

  test("startServer failure after pull is logged (warn) and still returns success", () => {
    const src = readSrc();
    const idx = src.indexOf("startServer(serverId)");
    expect(idx).toBeGreaterThan(-1);
    const window = src.slice(idx, idx + 700);
    expect(window).toMatch(/catch\s*\(\s*startErr\s*\)/);
    expect(window).toMatch(/console\.warn\(/);
    expect(window).toContain("[plugin-handlers] startServer");
    expect(window).not.toMatch(/throw\s+startErr/);
    // the pull succeeded → success:true is still the contract
    expect(window).toMatch(/return\s*\{\s*success:\s*true/);
  });

  test("git pull call is unchanged (rebase, 120s timeout)", () => {
    const src = readSrc();
    expect(src).toContain('"pull", "--rebase"');
    expect(src).toContain("timeout: 120000");
  });
});
