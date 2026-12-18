/**
 * [T2 fs-owner sweep 2026-11-16] mission-store.js fs-site sentinel.
 *
 * eslint.config.js switches security/detect-non-literal-fs-filename OFF for
 * every path outside its input-facing allowlist — src/runtime/ame/** included.
 * Measured with the rule forced ON at 349296c51: 16 warnings. Invisible, not
 * absent. This PR (#sentinel) routes all 17 fs sites through 9 provenance-
 * documented single-owner wrappers (speech-tools #3163 / dci-index #3170 /
 * backup-handlers #3118 idiom). The rule cannot see this file, so THIS test is
 * the ratchet: every raw fs call outside the wrapper block fails here until
 * someone names it and gives it an owner.
 *
 * IF THE BLIND SPOT IS EVER FIXED PROPERLY (rule switched ON for this path and
 * sites rewritten behind declared owners), DELETE THIS TEST — it exists only
 * because lint cannot see this file.
 */
const fs = require("fs");
const path = require("path");

const FILE = path.join(__dirname, "..", "..", "runtime", "ame", "mission-store.js");

// The ONLY fs APIs this module may call directly, and only inside the wrapper
// block (between the provenance banner and the lifecycle-states divider).
const WRAPPER_APIS = [
  "existsSync",
  "readFileSync",
  "mkdirSync",
  "copyFileSync",
  "appendFileSync",
  "unlinkSync",
  "readdirSync",
  "renameSync",
];

describe("[T2 fs-owner] mission-store.js single-owner ratchet", () => {
  const src = fs.readFileSync(FILE, "utf-8");

  test("provenance banner names both classes (app-owned + plan recheck)", () => {
    expect(src).toContain("[T2 fs-owner sweep 2026-11-16] Single-owner wrappers");
    expect(src).toContain("APP-OWNED");
    expect(src).toContain("PLAN RECHECK PATH");
  });

  test("every raw fs.<api> call sits inside the wrapper block", () => {
    const banner = src.indexOf("[T2 fs-owner sweep 2026-11-16]");
    const divider = src.indexOf("── Unit lifecycle states");
    expect(banner).toBeGreaterThanOrEqual(0);
    expect(divider).toBeGreaterThan(banner);
    const wrapperZone = src.slice(banner, divider);
    const body = src.slice(divider);

    for (const api of WRAPPER_APIS) {
      const direct = body.match(new RegExp(`\\bfs\\.${api}\\b`, "g")) || [];
      expect(
        direct.length === 0 ? `${api}: all calls owned` : `${api}: ${direct.length} RAW call(s) escaped the wrappers`,
      ).toBe(`${api}: all calls owned`);
      expect((wrapperZone.match(new RegExp(`\\bfs\\.${api}\\b`, "g")) || []).length).toBeGreaterThanOrEqual(1); // each api still has exactly its owner
    }
  });

  test("the single class-b owner is the only plan-recheck probe and NUL-rejects", () => {
    expect(src).toContain("return _fsExistsPlan(recheck.value);");
    expect(src).toContain('p.includes("\\0")'); // NUL truncates paths in native code (#3092 spirit)
    // class-b must never gain a write surface: plan paths reach fs only via _fsExistsPlan
    expect(src).not.toContain("_fsWritePlan");
    expect(src).not.toContain("_fsUnlinkPlan");
  });
});
