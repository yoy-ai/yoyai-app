/**
 * w-ds-badge — invalid DeepSeek key rendered green + funded (2026-11-18, Boss report)
 *
 * THE DEFECT THIS PINS
 * --------------------
 * DeepSeek had no case in _pingProvider's switch and its config entries carry
 * no baseURL, so pings fell to _pingGeneric's "No baseURL — can't ping, assume
 * OK" path: an INVALID key returned { success: true } with 0 ms latency on
 * every hourly check (measured live: 401 from api.deepseek.com while the badge
 * showed green since Nov 5). The balance probe failure additionally left the
 * pre-death "$489.54" reading in place, so a dead key rendered as FUNDED for
 * 13 days.
 *
 * Fix contract:
 *   P1: _pingProvider routes "deepseek" to _pingDeepSeek (real GET /models).
 *   P2: a null/failed balance probe CLEARS the stale balance fields (success
 *       branch), and a failed ping clears them too (failure branch).
 */
const fs = require("fs");
const path = require("path");

const read = (rel) => fs.readFileSync(path.join(__dirname, "../../..", rel), "utf8");

describe("w-ds-badge — invalid key must never render green + funded", () => {
  it("P1: _pingProvider has an explicit deepseek case routing to _pingDeepSeek", () => {
    const src = read("src/runtime/sdk/api-health-monitor-ping-family.js");
    expect(src).toMatch(/case\s+"deepseek":\s*\n(\s*\/\/[^\n]*\n)*\s*return await this\._pingDeepSeek\(/);
    expect(src).toMatch(/function _pingDeepSeek\(/);
    expect(src).toMatch(/api\.deepseek\.com/);
    // exported so the prototype mixin wires it (Object.assign pattern)
    expect(src).toMatch(/_pingDeepSeek,\s*\n/);
  });

  it("P1b: _pingDeepSeek treats non-OK as failure (no assume-OK fallacy)", () => {
    const src = read("src/runtime/sdk/api-health-monitor-ping-family.js");
    const fn = src.slice(src.indexOf("async function _pingDeepSeek"));
    expect(fn).toContain("if (res.ok) return { success: true");
    expect(fn).toContain("_throwForResponse");
    // must NOT return success unconditionally
    expect(fn).not.toMatch(/return\s*\{\s*success:\s*true\s*\}\s*;\s*\}/);
  });

  it("P2: null balance probe clears stale balance fields (success branch)", () => {
    const src = read("src/runtime/sdk/api-health-monitor.js");
    const marker = "} else {";
    const i = src.indexOf("// [2026-11-18 STALE-BALANCE] Probe ran and returned nothing");
    expect(i).toBeGreaterThan(-1);
    const block = src.slice(i, i + 700);
    for (const f of ["balanceText", "balanceValue", "balanceExhausted", "balanceSource"]) {
      expect(block).toContain(`health.${f} = null;`);
    }
  });

  it("P2b: failed ping clears balance fields (failure branch)", () => {
    const src = read("src/runtime/sdk/api-health-monitor.js");
    const i = src.indexOf("// [2026-11-18 STALE-BALANCE] A key that just FAILED its ping");
    expect(i).toBeGreaterThan(-1);
    const block = src.slice(i, i + 700);
    for (const f of ["balanceText", "balanceValue", "balanceExhausted", "balanceSource"]) {
      expect(block).toContain(`health.${f} = null;`);
    }
  });
});
