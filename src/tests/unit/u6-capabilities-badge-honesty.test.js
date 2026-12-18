const fs = require("node:fs");
const path = require("node:path");

const HEALTH = fs.readFileSync(path.join(__dirname, "../../renderer/js/api-keys-health.js"), "utf8");
const SKILLS = fs.readFileSync(path.join(__dirname, "../../renderer/js/capabilities-skills.js"), "utf8");

// [2026-11-09 U6 BADGE-HONESTY] Same acceptance family as api-health-quota-display:
// the Capabilities tab skill badges must not present a configured-but-drained
// provider as plain green. Both surfaces source the SAME honesty function.
describe("U6 capabilities-tab badge honesty", () => {
  it("exposes one shared quota-honesty function from the API health UI family", () => {
    expect(HEALTH).toContain("async function _quotaBadgeForEntry(entry)");
    expect(HEALTH).toContain("window._quotaBadgeForEntry = _quotaBadgeForEntry;");
  });

  it("capabilities-skills badge consults the shared function, not its own copy", () => {
    // 2026-11-27 LAUNCH-READINESS: the call must carry the PROVIDER too. The keyId
    // the health state is indexed by is "provider:<fp>", so a bare key string derived
    // "unknown:<fp>" and never matched — the badge stayed green with a drained key.
    expect(SKILLS).toContain("await window._quotaBadgeForEntry({ provider: detected.provider, key: detected.key })");
    // must NOT duplicate the honesty logic locally
    expect(SKILLS).not.toContain("balanceExhausted");
    expect(SKILLS).not.toContain("quotaExhausted");
  });

  it("drained/dead/degraded surfaces override the green badge with honest states", () => {
    expect(HEALTH).toContain('kind: "spent"');
    expect(HEALTH).toContain('kind: "down"');
    expect(HEALTH).toContain('kind: "degraded"');
    expect(SKILLS).toContain("Quota spent");
  });

  it("display only — honesty label never blocks or alters routing", () => {
    expect(SKILLS).toMatch(/honesty label is a display aid only/);
    expect(SKILLS).not.toMatch(/routing\s*=|disable.*provider|skip.*provider/i);
  });
});
