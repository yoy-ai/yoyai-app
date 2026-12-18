/**
 * Health-aware capability selection.
 *
 * Boss's requirement (2026-11-16): use the user's current chat provider first, fall back to any of
 * their saved keys, and — the part that actually matters — only lean on keys that WORK, cascading
 * when one does not.
 *
 * Tonight's own fleet is the evidence for why presence is not enough: four API keys existed in the
 * config, appeared valid, and could not answer (two exhausted z.ai keys, an OpenAI quota, a DeepSeek
 * key that failed over). A selector that trusts presence would have chosen them every time.
 *
 * skOrderByHealth ranks candidates by what the app's own health monitor knows:
 *   0 healthy, 1 unknown, 2 degraded/dead
 * with the user's chat provider pinned first when it can serve the capability.
 */
import { describe, it, expect } from "vitest";
import fs from "fs";
import path from "path";

const SRC = fs.readFileSync(path.resolve(__dirname, "../../renderer/js/capabilities-skills.js"), "utf8");
// seam-2 (2026-11-17): the health-ordering helpers moved to capabilities-skills-health.js,
// loaded before the host — pins follow the owner file, not the old address.
const HEALTH = fs.readFileSync(path.resolve(__dirname, "../../renderer/js/capabilities-skills-health.js"), "utf8");

describe("health-aware capability selection", () => {
  it("reads real key health instead of trusting that a saved key exists", () => {
    expect(SRC).toMatch(/skOrderByHealth\(priority, null, await skHealthRanks\(\)\)/); // host call site
    expect(HEALTH).toContain("apiHealthGetStatus");
    expect(HEALTH).toMatch(/async function skHealthRanks\(\)/);
  });

  it("classifies healthy / unknown / degraded-or-dead", () => {
    expect(HEALTH).toMatch(/s === "healthy" \? 0 : s === "dead"/);
  });

  it("orders candidates by health before falling back down the list", () => {
    expect(HEALTH).toMatch(/const ordered = \[\.\.\.priority\]\.sort\(\(a, b\) => rankOf\(a\) - rankOf\(b\)\)/);
  });

  it("keeps the user's chat provider first when it can serve the capability", () => {
    expect(HEALTH).toMatch(/return \[chatProvider, \.\.\.ordered\.filter\(\(p\) => p !== chatProvider\)\]/);
  });

  it("applies the same health ordering to purpose-built capabilities", () => {
    expect(HEALTH).toMatch(/for \(const pid of skOrderByHealth\(allowed, null, await skHealthRanks\(\)\)\)/);
  });

  it("degrades to unknown rather than crashing when health is unavailable", () => {
    // a capability must still work before the health monitor has any data
    expect(HEALTH).toMatch(/ranks\[pid\] === undefined \? 1 : ranks\[pid\]/);
    expect(HEALTH).toMatch(/health unavailable — everything is .unknown./); // re-pinned 2026-11-17: #3491 bounded log-once sentinel (replaced the pre-#3491 catch comment text)
  });
});
