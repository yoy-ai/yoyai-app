/**
 * [2026-11-10] web-browser-agent-tasks silent-catch answers — pin test (07:43 tick)
 *
 * Locks the two audit-cleared sites in src/tools/web-browser-agent-tasks.js
 * (census 1292->1290, file 2->0):
 *   1. fill_profile candidate loop   L92  EMPTY -> expected sentinel (candidate loop tries next mapping)
 *   2. price_monitor per-monitor     L545 SILENT -> non-fatal sentinel (error recorded in results, returned to caller)
 *
 * Both are intentional swallows: site 1 is candidate-selector scan mechanics
 * (next mapping is the recovery); site 2 already surfaces the error through
 * the results array to the caller. Fix is comment-only vocabulary alignment,
 * ZERO behavior change.
 * Convention: globals style — no vitest import, vi.* NOT jest.* (r110 lesson).
 *
 * Anti-neutering: assertions require the full sentinel comment text — reverting
 * either body back to a bare "try next" comment or dropping the recorded
 * error push fails the pin.
 */
const fs = require("fs");
const path = require("path");

const SRC = path.join(__dirname, "..", "..", "tools", "web-browser-agent-tasks.js");

function src() {
  return fs.readFileSync(SRC, "utf8");
}

describe("w1110 web-browser-agent-tasks silent-catch pins (2 sites)", () => {
  test("fill_profile candidate-loop swallow carries an 'expected' sentinel", () => {
    const s = src();
    expect(s).toMatch(
      /catch \(e\) \{\s*\/\* expected: selector not found or not fillable — candidate loop tries the next profile mapping \(non-fatal\) \*\/\s*\}/,
    );
  });

  test("price-monitor per-monitor catch carries a 'non-fatal' sentinel AND still records the error in results", () => {
    const s = src();
    expect(s).toMatch(
      /catch \(e\) \{\s*\/\* non-fatal: per-monitor failure recorded in results and returned to the caller \*\/\s*results\.push\(\{ id: monitor\.id, url: monitor\.url, error: e\.message \}\);/,
    );
  });

  test("anti-neutering: no bare 'try next' comment catch remains in the fill_profile zone", () => {
    const s = src();
    const zone = s.slice(s.indexOf("agentTasksPart"), s.indexOf('pf.auditLog("fill_profile"'));
    expect(zone).not.toMatch(/catch \(e\) \{\s*\/\* selector not found or not fillable, try next \*\/\s*\}/);
  });
});
