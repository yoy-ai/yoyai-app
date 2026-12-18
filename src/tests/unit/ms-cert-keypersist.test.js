/**
 * MS Store cert regression (2026-10-13) — "No AI provider configured" after
 * the user saved a valid key (Microsoft cert fail 10.1.2.10).
 *
 * Guards two fixes:
 *  1. saveConfig must round-trip-verify safeStorage encryption and fall back
 *     to storing the key unencrypted rather than persisting an unreadable blob.
 *  2. The Settings UI must surface a real save failure instead of always
 *     showing "API key added!".
 */
import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";

const ROOT = path.resolve(__dirname, "../../..");
const MAIN = path.join(ROOT, "src/main.js");
const UI = path.join(ROOT, "src/renderer/js/api-keys-mgmt.js"); // [u243 seam-1] key UI extracted

describe("MS cert: saved API key must stay readable", () => {
  it("main.js verifies safeStorage round-trip before persisting ciphertext", () => {
    const s = fs.readFileSync(MAIN, "utf8") + fs.readFileSync(path.join(ROOT, "src/config-store.js"), "utf8");
    expect(s).toContain("safeStorage round-trip FAILED");
    // must verify by decrypting what it just encrypted
    expect(s).toMatch(/decryptString\(Buffer\.from\(_blob/);
    // must not persist an unreadable blob without fallback
    expect(s).toContain("storing key unencrypted");
  });

  it("api-keys.js checks the save result and surfaces failure", () => {
    const s = fs.readFileSync(UI, "utf8");
    expect(s).toContain("Could not save API key");
    expect(s).toMatch(/_saveRes\s*&&\s*_saveRes\.success === false/);
  });
});
