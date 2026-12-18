// w1110-a124 — pin: relay-slash-format-helpers.js EMPTY-catch sentinel-justify
// Lane: fix/relay-slash-format-silent-catch-w1110 (A124, 2026-11-10 14:57 tick)
//
// Context: audit-silent-catch.cjs flagged src/chatroom/relay-slash-format-helpers.js:109
// EMPTY (catch (_) { /* keep raw */ }). Read-before-modify proved the catch has a
// REAL fallback surface: unknown provider falls through to the capitalized raw
// name returned by the caller (`provider.charAt(0).toUpperCase() + ...`). The
// swallow is intentional/best-effort registry lookup, not a hidden error sink.
// Fix = comment-only sentinel expansion (auditor vocab: intentional, non-fatal,
// best-effort) — zero control-flow change. These tests pin that contract.

const fs = require("fs");
const path = require("path");
const { execSync } = require("child_process");

const FILE = path.resolve(__dirname, "../../chatroom/relay-slash-format-helpers.js");

describe("w1110-a124 relay-slash-format-helpers silent-catch pin", () => {
  // A124-0 file surface
  test("A124-0 file exists, ~269 lines, exports applySlashFormatHelpers", () => {
    expect(fs.existsSync(FILE)).toBe(true);
    const src = fs.readFileSync(FILE, "utf8");
    const lines = src.split("\n").length;
    expect(lines).toBeGreaterThanOrEqual(260);
    expect(lines).toBeLessThanOrEqual(280);
    expect(src).toMatch(/module\.exports\s*=\s*\{\s*applySlashFormatHelpers\s*\}/);
  });

  // A124-1 the sentinel-justified catch is present at the registry-lookup site
  test("A124-1 registry-lookup catch carries sentinel comment (intentional/non-fatal/best-effort)", () => {
    const src = fs.readFileSync(FILE, "utf8");
    const m = src.match(
      /getProviderInfo\(lower\);[\s\S]{0,200}?catch \(_\) \{\s*\/\*[\s\S]{0,400}?fall[\s\S]{0,200}? capitalized raw name[\s\S]{0,200}?\*\/\s*\}/,
    );
    expect(m).toBeTruthy();
    expect(m[0]).toMatch(/intentional/i);
    expect(m[0]).toMatch(/non-fatal/i);
    expect(m[0]).toMatch(/best-effort/i);
  });

  // A124-2 the fallback surface still exists after the catch (capitalize raw)
  test("A124-2 fallback return survives: capitalized raw provider name", () => {
    const src = fs.readFileSync(FILE, "utf8");
    expect(src).toMatch(/return provider\.charAt\(0\)\.toUpperCase\(\) \+ provider\.slice\(1\)/);
  });

  // A124-3 regression guard: the file stays off the EMPTY/SILENT census
  test("A124-3 audit-silent-catch reports zero findings for this file", () => {
    let out = "";
    expect(() => {
      out = execSync("node scripts/audit-silent-catch.cjs", {
        cwd: path.resolve(__dirname, "../../../"),
        encoding: "utf8",
        timeout: 120000,
        stdio: ["pipe", "pipe", "pipe"],
      });
    }).not.toThrow();
    const hits = out
      .split("\n")
      .filter((l) => /relay-slash-format-helpers\.js/.test(l) && /^\s*(EMPTY|SILENT)/.test(l));
    expect(hits).toEqual([]);
  });

  // A124-4 module still loads under Node and mixes the helper family onto proto
  test("A124-4 module loads; applySlashFormatHelpers installs _providerDisplay/_formatModelLabel/_recordServedRoute/_resolveCurrentKey", () => {
    const mod = require(FILE);
    expect(typeof mod.applySlashFormatHelpers).toBe("function");
    const proto = {};
    mod.applySlashFormatHelpers(proto);
    for (const k of ["_formatModelLabel", "_providerDisplay", "_recordServedRoute", "_resolveCurrentKey"]) {
      expect(typeof proto[k]).toBe("function");
    }
  });
});
