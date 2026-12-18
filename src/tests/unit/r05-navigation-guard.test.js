// [re-anchor 2026-12-09 — Hugo, email IMAP credential bridge] src/main.js touched (loadImapCredentials ctx key only — one added hand-off line, no assertion target changed). Deliberate re-pin: this guard was re-run green in the same change; no assertion edit required.
/**
 * r05-navigation-guard.test.js — R05-F001 negative security tests
 *
 * The IPC route already validated URLs (ipc/file-operation-handlers.js ->
 * "open-external" -> _isSafeUrl). The two navigation guards in main.js did NOT:
 *   will-navigate        opened anything that was not "file://"
 *   setWindowOpenHandler opened every url unconditionally
 * so javascript:, smb://, x-apple.systempreferences:, ms-msdt: … reached
 * shell.openExternal. These tests lock the shared allowlist.
 */
const { describe, test, expect } = globalThis;
const path = require("path");
const fs = require("fs");

const REPO = path.join(__dirname, "../../..");
const { isSafeExternalUrl, isAppFileUrl } = require(path.join(REPO, "src/runtime/safe-open.js"));

const APP_ROOT = "/Applications/YOY.app/Contents/Resources/app";

describe("R05-F001 external URL scheme allowlist", () => {
  test("http/https are allowed", () => {
    expect(isSafeExternalUrl("https://yoyai.io")).toBe(true);
    expect(isSafeExternalUrl("http://localhost:8765/x")).toBe(true);
    expect(isSafeExternalUrl("https://fal.ai/dashboard?k=1#f")).toBe(true);
  });

  test("script / data / app-launch schemes are refused", () => {
    expect(isSafeExternalUrl("javascript:alert(1)")).toBe(false);
    expect(isSafeExternalUrl("data:text/html,<script>alert(1)</script>")).toBe(false);
    expect(isSafeExternalUrl("file:///etc/passwd")).toBe(false);
    expect(isSafeExternalUrl("smb://attacker/share")).toBe(false);
    expect(isSafeExternalUrl("x-apple.systempreferences:com.apple.preference")).toBe(false);
    expect(isSafeExternalUrl("ms-msdt:/id PCWDiagnostic")).toBe(false);
    expect(isSafeExternalUrl("vbscript:msgbox(1)")).toBe(false);
  });

  test("garbage input never throws and never passes", () => {
    expect(isSafeExternalUrl("")).toBe(false);
    expect(isSafeExternalUrl(null)).toBe(false);
    expect(isSafeExternalUrl(undefined)).toBe(false);
    expect(isSafeExternalUrl("not a url")).toBe(false);
    expect(isSafeExternalUrl({ toString: () => "https://evil.example" })).toBe(false);
  });
});

describe("R05-F001 in-app file navigation stays inside the app", () => {
  test("file URLs inside the app root are allowed", () => {
    expect(isAppFileUrl(`file://${APP_ROOT}/index.html`, APP_ROOT)).toBe(true);
    expect(isAppFileUrl(`file://${APP_ROOT}/renderer/index.html`, APP_ROOT)).toBe(true);
  });

  test("file URLs outside the app root are refused", () => {
    expect(isAppFileUrl("file:///etc/passwd", APP_ROOT)).toBe(false);
    expect(isAppFileUrl("file:///Users/someone/.ssh/id_rsa", APP_ROOT)).toBe(false);
    expect(isAppFileUrl(`file://${APP_ROOT}/../../../../etc/passwd`, APP_ROOT)).toBe(false);
  });

  test("non-file schemes and malformed input are refused", () => {
    expect(isAppFileUrl("https://yoyai.io", APP_ROOT)).toBe(false);
    expect(isAppFileUrl("javascript:alert(1)", APP_ROOT)).toBe(false);
    expect(isAppFileUrl("file:///tmp/x", "")).toBe(false);
    expect(isAppFileUrl(null, APP_ROOT)).toBe(false);
  });
});

describe("R05-F001 source contract — window guards consult the allowlist", () => {
  // [AME C70 2026-10-19] guards-follow-code rebase: createWindow (incl. will-navigate /
  // setWindowOpenHandler guards) moved to src/window-init.js — contract reads the union.
  const src =
    fs.readFileSync(path.join(REPO, "src/main.js"), "utf8") + "\n" +
    fs.readFileSync(path.join(REPO, "src/window-init.js"), "utf8");

  test("will-navigate checks the allowlist and blocks unsafe schemes", () => {
    const i = src.indexOf('on("will-navigate"');
    expect(i).toBeGreaterThan(-1);
    const block = src.slice(i, i + 700);
    expect(block).toMatch(/isSafeExternalUrl\(url\)/);
    expect(block).toMatch(/preventDefault\(\)/);
    expect(block).toMatch(/Blocked in-app navigation/);
  });

  test("setWindowOpenHandler checks the allowlist", () => {
    const i = src.indexOf("setWindowOpenHandler");
    expect(i).toBeGreaterThan(-1);
    const block = src.slice(i, i + 500);
    expect(block).toMatch(/isSafeExternalUrl\(url\)/);
    expect(block).toMatch(/action:\s*"deny"/);
  });

  test("no unguarded shell.openExternal(url) remains in the navigation guards", () => {
    // the only allowed occurrence is inside an isSafeExternalUrl branch
    const guardRegion = src.slice(src.indexOf('on("will-navigate"'), src.indexOf("setWindowOpenHandler") + 900);
    const calls = guardRegion.match(/shell\.openExternal\(/g) || [];
    const checks = guardRegion.match(/isSafeExternalUrl\(url\)/g) || [];
    expect(calls.length).toBeGreaterThan(0);
    expect(checks.length).toBe(calls.length);
  });
});
