const fs = require("node:fs");
const path = require("node:path");

const UI = fs.readFileSync(path.join(__dirname, "../../renderer/js/api-keys-health.js"), "utf8");

describe("quota display semantics", () => {
  // 2026-11-14: re-anchored to the single owner _badgeForHealth() after the
  // duplicated inline if/else chain was collapsed into it (same wording and
  // branch-precedence contract, one decision table instead of three).
  it("never treats GET /models reachability as confirmed funding", () => {
    expect(UI).toContain('text: "Quota unknown"');
    expect(UI).toContain("A real AI call is required to confirm usable quota");
  });

  it("keeps confirmed zero-credit and provider balance branches before unknown", () => {
    const spent = UI.indexOf('text: "Quota spent"');
    const unknown = UI.indexOf('text: "Quota unknown"');
    const healthy = UI.indexOf('text: "Connected"');
    expect(spent).toBeGreaterThan(-1);
    expect(unknown).toBeGreaterThan(spent);
    expect(healthy).toBeGreaterThan(unknown);
    expect(UI).not.toContain('badge.textContent = "Healthy"'); // wording: connection must not claim health
  });

  it("does not add a completion/token probe", () => {
    expect(UI).not.toMatch(/chat|completion|generateContent|responses\/create/i);
  });
});
