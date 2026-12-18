// R15 Pass 7 — type() typed-value verification (source contract)
// Locks the read-back comparison into cdp-browser.js type() so a refactor
// cannot silently drop it. Live-browser behavior covered by r15-e2e-gauntlet.
const { describe, test, expect } = globalThis;
const fs = require("fs");
const path = require("path");

const src = fs.readFileSync(path.join(process.cwd(), "src", "tools", "cdp-browser.js"), "utf8"); // [AME C52] nav split: source contracts follow the moved bytes
const navSrc =
  fs.readFileSync(path.join(process.cwd(), "src", "tools", "cdp-nav.js"), "utf8") +
  fs.readFileSync(path.join(process.cwd(), "src", "tools", "cdp-registry.js"), "utf8") +
  fs.readFileSync(path.join(process.cwd(), "src", "tools", "cdp-interact.js"), "utf8"); // [AME C79] + registry/interact
const srcAll = src + "\n" + navSrc;

describe("R15 pass7 type() typed-value verification", () => {
  test("SG-1: type() reads back final value and compares with intended text", () => {
    expect(srcAll).toContain("const finalVal = el.isContentEditable ? (el.textContent || '') : (el.value || '');");
    expect(srcAll).toContain("const typedValueVerified = finalVal === t;");
    expect(srcAll).toContain("typedValueVerified, submitButtons: btnState");
  });

  test("SG-2: contentEditable path no longer reports el.value (undefined for CE)", () => {
    expect(srcAll).not.toContain("return JSON.stringify({ ok: true, value: el.value, submitButtons: btnState });");
  });

  test("SG-3: React native-setter fix (2026-09-13) still in place — no regression", () => {
    expect(srcAll).toContain("getOwnPropertyDescriptor(proto, 'value').set");
    expect(srcAll).toContain("el.dispatchEvent(new Event('input', { bubbles: true }));");
  });
});
