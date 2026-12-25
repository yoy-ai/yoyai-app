// security-setting-keys.test.js — the settings writer may only speak the gate's vocabulary.
//
// WHY (code review 2026-11-23 11:25). save-security-setting did `config.security[setting] = !!enabled` with no allow-list,
// so a misspelled key (cameraAccess vs camera) saved happily, the toggle showed ON, and the permission gate — reading its own
// fixed key — never saw it. The user enables the camera and it still does not work, with no error anywhere. The gate has a
// closed vocabulary; the writer must use the same one, and a refusal has to say what was asked.
//
// RED on parent: src/shared/security-setting-keys.js does not exist and the handler had no check.

import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const ROOT = path.resolve(__dirname, "..", "..", "..");
const { checkSecurityKey, SECURITY_KEYS } = require("../../shared/security-setting-keys.js");

describe("security setting vocabulary", () => {
  it("accepts every key the gate actually reads", () => {
    for (const k of ["camera", "microphone", "developerMode", "shell", "fileAccess", "browserControl"]) {
      expect(checkSecurityKey(k).ok).toBe(true);
    }
  });

  it("refuses a plausible-but-wrong name and names it in the error", () => {
    const res = checkSecurityKey("cameraAccess");
    expect(res.ok).toBe(false);
    expect(res.error).toContain("cameraAccess");
    expect(res.error).toMatch(/nothing was saved/);
  });

  it("refuses non-strings and empty names", () => {
    expect(checkSecurityKey(null).ok).toBe(false);
    expect(checkSecurityKey("").ok).toBe(false);
    expect(checkSecurityKey(42).ok).toBe(false);
  });

  it("refuses prototype-shaped names", () => {
    for (const bad of ["__proto__", "constructor", "prototype", "toString"]) {
      expect(checkSecurityKey(bad).ok).toBe(false);
    }
  });

  it("the handler consults the list and checks the save result", () => {
    const src = fs.readFileSync(path.join(ROOT, "src/ipc/integration-mcp-handlers.js"), "utf8");
    const at = src.indexOf('ipcMain.handle("save-security-setting"');
    expect(at).toBeGreaterThan(-1);
    const block = src.slice(at, at + 1600);
    expect(block).toContain("checkSecurityKey");
    expect(block).toContain("_saved");
  });

  it("the renderer does not toast success on a failed save", () => {
    const src = fs.readFileSync(path.join(ROOT, "src/renderer/js/knowledge-settings.js"), "utf8");
    const at = src.indexOf("function saveDeveloperMode()");
    const block = src.slice(at, at + 1200);
    expect(block).toContain("res.success === false");
  });

  it("the list has no duplicates and is not empty", () => {
    expect(SECURITY_KEYS.length).toBeGreaterThan(8);
    expect(new Set(SECURITY_KEYS).size).toBe(SECURITY_KEYS.length);
  });
});

// [guard-drift re-anchor 2026-12-19] pinned source touched by the mcp toggle/enable fix;
// no byte/geometry assertion in this file moved — verified by running the suite.
// [guard-drift re-anchor 2026-12-22] pinned source touched by the USR cache-invalidation
// wiring (_usrInvalidate added to integration-connect / integration-disconnect, both
// ABOVE the save-security-setting handler this test slices). No assertion here moved —
// the slice is handler-relative, verified by running this suite green.
// [guard-drift re-anchor 2026-12-22b — PR #5417] pinned source touched again (USR invalidateSafe on MCP toggle/set-enabled/add/remove) — slice still handler-relative; suite green.
