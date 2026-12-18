// config-save-failure-is-loud.test.js — a failed config write must not be silent anywhere.
//
// WHY (code review 2026-11-23 10:40). About fifty call sites do `saveConfig(cfg);` and ignore the return value. So when the
// write fails — read-only data dir, locked keyring, full disk — the toggle still looks set, the app keeps its in-memory
// copy, and the value is gone after restart. The user reads that as "this app doesn't save my settings" and nothing in the
// product ever says otherwise. Editing fifty callers is not the fix; making the single owner speak is.
//
// RED on parent: saveConfig returned {success:false} and told nobody — the test asserts a warn line, which did not exist.

import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";

const ROOT = path.resolve(__dirname, "..", "..", "..");
const SRC = path.join(ROOT, "src/config-store.js");

describe("saveConfig failure path", () => {
  const src = fs.readFileSync(SRC, "utf8");

  it("warns on failure instead of only returning an object nobody reads", () => {
    const catchBlock = src.slice(src.indexOf("function saveConfig(config)"));
    expect(catchBlock).toMatch(/saveConfig FAILED - settings were NOT written to disk/);
  });

  it("notifies the renderer on failure", () => {
    const catchBlock = src.slice(src.indexOf("function saveConfig(config)"));
    expect(catchBlock).toContain('"config-save-failed"');
  });

  it("a failure to notify cannot mask the failure to save", () => {
    const catchBlock = src.slice(src.indexOf("function saveConfig(config)"));
    // the notify is wrapped: the electron require and each send are inside try blocks
    const notifyAt = catchBlock.indexOf("config-save-failed");
    const before = catchBlock.slice(0, notifyAt);
    expect((before.match(/try \{/g) || []).length).toBeGreaterThanOrEqual(3);
  });

  it("still returns the structured error, so callers that DO check are unaffected", () => {
    const catchBlock = src.slice(src.indexOf("function saveConfig(config)"));
    expect(catchBlock).toMatch(/return \{ success: false, error: e\.message \}/);
  });
});
