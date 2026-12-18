/**
 * [W1109] Pin — hamburger-menu.js timer-leak fix (18:35 tick)
 *
 * BEFORE (leak, L59):  setInterval(() => { if (_open) _refreshTopicStatus(); }, 2000)
 *   — handle dropped; interval fired forever, waking the event loop every 2s
 *     even with the menu closed. No way to clear or unref.
 *
 * AFTER: _startStatusPoll()/_stopStatusPoll() with _statusTimer binding.
 *   - poll runs ONLY while the menu is open (started in toggle(), stopped in hide())
 *   - settle-once guard: interval self-terminates within one tick if _open goes false
 *   - zero idle wake-ups when menu is closed
 *
 * Census evidence: audit-interval-leaks.js 9 findings/8 files → 8/7 (hamburger cleared).
 */
const { readFileSync } = require("node:fs");
const { join } = require("node:path");

const SRC = join(__dirname, "..", "..", "renderer", "js", "hamburger-menu.js");
const src = readFileSync(SRC, "utf8");
// Code-only view: strip // comment lines so documentation of the OLD pattern
// (kept in the fix comment for archaeology) does not trip the pin.
const code = src
  .split("\n")
  .filter((l) => !l.trim().startsWith("//"))
  .join("\n");

describe("W1109 hamburger-menu.js timer-leak fix", () => {
  test("dropped-interval pattern is gone (census L59 finding)", () => {
    // The exact leaking pattern must not reappear in CODE (comments excluded).
    expect(code).not.toMatch(/setInterval\(\(\) => \{ if \(_open\) _refreshTopicStatus\(\); \}, 2000\)/);
  });

  test("timer handle is declared and bound", () => {
    expect(src).toMatch(/let _statusTimer = null;/);
    expect(src).toMatch(/_statusTimer = setInterval\(/);
    expect(src).toMatch(/clearInterval\(_statusTimer\)/);
    expect(src).toMatch(/_statusTimer = null;/);
  });

  test("re-entry guard: _startStatusPoll is settle-once / idempotent", () => {
    expect(src).toMatch(/function _startStatusPoll\(\) \{\s*\n\s*if \(_statusTimer\) return;/);
  });

  test("stop is idempotent too", () => {
    expect(src).toMatch(/function _stopStatusPoll\(\) \{\s*\n\s*if \(!_statusTimer\) return;/);
  });

  test("settle-once: interval self-terminates when menu is closed", () => {
    // Inside the interval callback: if (!_open) → stop and return.
    expect(src).toMatch(/if \(!_open\) \{ _stopStatusPoll\(\); return; \}/);
  });

  test("open path starts the poll (toggle)", () => {
    // _open = true must be immediately followed by starting the poll.
    expect(src).toMatch(/_open = true;\s*\n\s*_startStatusPoll\(\);/);
  });

  test("close path stops the poll (hide)", () => {
    expect(src).toMatch(/_open = false;\s*\n\s*_stopStatusPoll\(\);/);
  });

  test("public API surface unchanged (no behaviour drift)", () => {
    expect(src).toMatch(/window\.HamburgerMenu = \{ toggle, hide, show: toggle \};/);
  });
});
