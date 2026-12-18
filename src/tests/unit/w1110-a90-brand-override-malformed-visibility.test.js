/**
 * w1110-a90-brand-override-malformed-visibility.test.js — W1110 A90 pin.
 *
 * Pins the fix in src/brand/brand-config.js loadLocalOverride():
 * a malformed brand-override.json must WARN (operator visibility) and
 * still fall back to {} — brand resolution never crashes, never silent.
 *
 * A90-1  no override file      → loads clean, no warn, global default
 * A90-2  malformed override    → console.warn with marker + reason, {} fallback
 * A90-3  valid override        → region override honoured
 * A90-4  anti-regression regex → the warn stays inside the catch (no silent revert)
 */
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const brandDir = path.join(__dirname, "..", "..", "brand");
const modulePath = path.join(brandDir, "brand-config.js");
const overridePath = path.join(brandDir, "brand-override.json");

function freshRequire() {
  delete require.cache[require.resolve(modulePath)];
  return require(modulePath);
}

describe("brand-config — malformed override visibility (W1110 A90)", () => {
  let warnSpy;

  beforeEach(() => {
    if (fs.existsSync(overridePath)) fs.rmSync(overridePath);
    warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
  });

  afterEach(() => {
    if (fs.existsSync(overridePath)) fs.rmSync(overridePath);
    warnSpy.mockRestore();
    delete require.cache[require.resolve(modulePath)];
  });

  it("A90-1: no override file → clean load, no warn, global default", () => {
    const bc = freshRequire();
    expect(warnSpy).not.toHaveBeenCalled();
    expect(bc.getBrand().region).toBe("global");
    expect(bc.getBrand().name).toBe("YOY");
  });

  it("A90-2: malformed override → warns with marker+reason, falls back to {}", () => {
    fs.writeFileSync(overridePath, "{ this is not valid json !!!", "utf8");
    const bc = freshRequire();
    expect(warnSpy).toHaveBeenCalledTimes(1);
    const msg = String(warnSpy.mock.calls[0][0]);
    expect(msg).toContain("brand-override.json");
    expect(msg).toMatch(/malformed|invalid|ignoring/i);
    expect(msg.length).toBeGreaterThan("brand-override.json".length); // carries a reason
    // Non-fatal: module still usable, safe defaults intact
    expect(bc.getBrand().region).toBe("global");
    expect(bc.getBrand().domain).toBe("yoy.ai");
  });

  it("A90-3: valid override → region override honoured, no warn", () => {
    fs.writeFileSync(overridePath, JSON.stringify({ region: "china" }), "utf8");
    const bc = freshRequire();
    expect(warnSpy).not.toHaveBeenCalled();
    expect(bc.getBrand().region).toBe("china");
    expect(bc.getBrand().domain).toBe("nindeai.cn");
  });

  it("A90-4: anti-regression — warn survives inside the catch (no silent revert)", () => {
    const src = fs.readFileSync(modulePath, "utf8");
    const catchIdx = src.indexOf("catch (e) {");
    expect(catchIdx).toBeGreaterThan(-1);
    const afterCatch = src.slice(catchIdx, catchIdx + 500);
    expect(afterCatch).toMatch(/console\.warn/);
    // The old silent form must not come back
    expect(src).not.toMatch(/catch \(_e\) \{\s*\/\* ignore malformed/);
  });
});
