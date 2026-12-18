/**
 * CFBundleName must equal the product name, not the short brand.
 *
 * What went wrong (2026-12-02, caught only by actually launching the artifact):
 * `scripts/afterPack.js` and `scripts/patch-electron-brand-macos.js` both forced
 * `CFBundleName = "YOY AI"` while `build.productName` — and therefore the executable and every
 * helper bundle — stayed "YOY AI AGENT". Electron resolves its helpers as
 * `<CFBundleName> Helper.app` under `Contents/Frameworks`, so it looked for
 * "YOY AI Helper.app", found nothing and aborted:
 *
 *   FATAL:electron_main_delegate_mac.mm(65) Unable to find helper app  → SIGTRAP / EXC_BREAKPOINT
 *
 * The 1.7.0 DMG built, signed, passed `hdiutil verify`, reported CFBundleShortVersionString 1.7.0
 * and could not start. Every check we had was green and the product was dead — which is why the
 * release script must assert the invariant instead of trusting a screenshot of a build log.
 *
 * CFBundleDisplayName is the field Dock/Finder/permission dialogs actually show, so branding belongs
 * there and nowhere else.
 */
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "..");
const read = (rel) => readFileSync(join(ROOT, "scripts", rel), "utf8");

const AFTER_PACK = read("afterPack.js");
const BRAND = read("patch-electron-brand-macos.js");
const PKG = JSON.parse(readFileSync(join(ROOT, "package.json"), "utf8"));
const PRODUCT = (PKG.build && PKG.build.productName) || "YOY AI AGENT";

describe("CFBundleName invariant — Electron's helper resolution depends on it", () => {
  it("product name is the multi-word product, and the brand is the short display name", () => {
    expect(PRODUCT).toMatch(/AGENT/);
    expect(PRODUCT).not.toBe("YOY AI");
  });

  it("afterPack never hardcodes CFBundleName to the short brand", () => {
    expect(AFTER_PACK).not.toMatch(/Set :CFBundleName YOY AI(?!\s*\$\{)/);
    // it must derive the value from package.json's productName
    expect(AFTER_PACK).toMatch(/productName/);
    expect(AFTER_PACK).toContain("Set :CFBundleName ${productName}");
  });

  it("the brand patch sets CFBundleName to the product and only brands the display name", () => {
    expect(BRAND).not.toMatch(/setKey\(\s*"CFBundleName"\s*,\s*(BRAND|"YOY AI")\s*\)/);
    expect(BRAND).toMatch(/setKey\(\s*"CFBundleName"\s*,\s*productName\s*\)/);
    expect(BRAND).toMatch(/setKey\(\s*"CFBundleDisplayName"\s*,\s*BRAND\s*\)/);
  });

  it("both scripts carry the reason, so the next person cannot 'tidy' it back", () => {
    for (const [name, src] of [
      ["afterPack.js", AFTER_PACK],
      ["patch-electron-brand-macos.js", BRAND],
    ]) {
      expect(src, `${name} must document the helper-resolution reason`).toMatch(/helper app|Helper\.app/);
    }
  });
});
