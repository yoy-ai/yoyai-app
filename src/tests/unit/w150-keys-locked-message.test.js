/**
 * [W150 2026-10-27] "No AI provider configured" must not lie when the keys are
 * merely locked.
 *
 * Failure class this locks down (cost: hours of misdiagnosis, twice in one day):
 * a headless relaunch (SSH / launchd with no Aqua GUI session) makes
 * safeStorage.decryptString() fail, config-store marks every entry `_locked`
 * and blanks the key, then selectModel falls through to its "no provider"
 * branch and tells the user "Add an API key in Settings" — while the Account/API
 * tab is full of keys. The real remedy is "relaunch from the desktop".
 */
import { describe, it, expect } from "vitest";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const { selectModel } = require("../../runtime/sdk/providers");

const lockedConfig = () => ({
  apiKeys: [
    { provider: "zai-coding", model: "glm-5.3", key: "", _locked: true },
    { provider: "deepseek", model: "deepseek-v4.1-flash", key: "", _locked: true },
  ],
});

describe("W150 — locked keys are reported as locked, not as 'no provider'", () => {
  it("G1: all-locked config names the Keychain and the desktop relaunch", () => {
    let err = null;
    try {
      selectModel(lockedConfig(), "hello");
    } catch (e) {
      err = e;
    }
    expect(err).toBeTruthy();
    expect(String(err.message)).toMatch(/locked/i);
    expect(String(err.message)).toMatch(/Keychain/i);
    expect(String(err.message)).toMatch(/desktop/i);
    // The misleading half of the old copy must be gone for this branch.
    expect(String(err.message)).not.toMatch(/No AI provider configured/i);
  });

  it("G2: the count reflects the locked entries (2 of 2)", () => {
    let msg = "";
    try {
      selectModel(lockedConfig(), "hello");
    } catch (e) {
      msg = String(e.message);
    }
    expect(msg).toContain("2 of 2");
  });

  it("G3: a genuinely empty config keeps the original onboarding message", () => {
    let msg = "";
    try {
      selectModel({ apiKeys: [] }, "hello");
    } catch (e) {
      msg = String(e.message);
    }
    expect(msg).toMatch(/No AI provider configured/i);
    expect(msg).not.toMatch(/locked/i);
  });

  it("G4: a key that is present but has no secret counts as locked too", () => {
    let msg = "";
    try {
      selectModel({ apiKeys: [{ provider: "openai", model: "gpt-5", key: "", _locked: true }] }, "hello");
    } catch (e) {
      msg = String(e.message);
    }
    expect(msg).toMatch(/locked/i);
  });
});
