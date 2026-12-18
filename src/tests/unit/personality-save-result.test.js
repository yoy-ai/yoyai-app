// personality-save-result.test.js — "Saved" must not appear when the save failed.
//
// WHY (code review 2026-11-23 11:45). savePersonality in this renderer only handled the THROWN case. The IPC resolves with
// {success:false, error} when the config write fails (read-only data dir, locked keyring, full disk) — it does not throw. So
// a failed save still showed "✓ Saved" / "✅ Personality saved!", and the user re-entered their AI name and personality every
// session without ever being told. Same silent-failure family as #4442, one layer up in the UI.
//
// RED on parent: the resolved-result check did not exist.

import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";

const ROOT = path.resolve(__dirname, "..", "..", "..");
const SRC = path.join(ROOT, "src/renderer/js/personality-settings.js");

describe("personality save", () => {
  const src = fs.readFileSync(SRC, "utf8");

  it("captures the resolved result of savePersonality", () => {
    expect(src).toMatch(/_saveRes = await window\.YOY\.savePersonality\(personality\)/);
  });

  it("treats {success:false} as a failure BEFORE the success toast", () => {
    // anchor inside savePersonality: the same toast string appears elsewhere in this file for presets
    const fnAt = src.indexOf("async function savePersonality(");
    expect(fnAt).toBeGreaterThan(-1);
    // strip comments first: the fix's own comment quotes the success toast, and a scan that cannot tell code from prose
    // fails the fix it protects (this trap has bitten three times today).
    const body = src
      .slice(fnAt)
      .replace(/\/\*[\s\S]*?\*\//g, "")
      .replace(/^\s*\/\/.*$/gm, "");
    const resAt = body.indexOf("_saveRes && _saveRes.success === false");
    const okAt = body.indexOf('"✅ Personality saved!"');
    expect(resAt).toBeGreaterThan(-1);
    expect(okAt).toBeGreaterThan(-1);
    expect(resAt).toBeLessThan(okAt);
  });

  it("the failure path shows an error, not silence", () => {
    const at = src.indexOf("_saveRes && _saveRes.success === false");
    const block = src.slice(at, at + 400);
    expect(block).toContain("showToast");
    expect(block).toContain("NOT saved");
    expect(block).toContain("return");
  });
});
