/**
 * Two launch-wiring defects from Alex's window branch, verified LIVE on main before porting
 * (2026-12-02 01:30 Charles):
 *
 *  A. `feedback-router.js:91` calls `getPath("feedbackRouter", dataDir)`, but PATHS had no such key
 *     and `getPath` throws on an unknown key — so the genuine-internal-failure consent flow never
 *     initialised. This is the reader/key-table disagreement class, and text greps miss it because
 *     both halves look correct on their own.
 *
 *  B. `src/tools/desktop-safety.js` exports `{ DesktopSafetyManager }` while `tool-executor.js`
 *     required the module object and called `new` on it → "not a constructor", swallowed as a
 *     degraded subsystem, so ESC kill switch / mouse-fight detection / speed limiter were silently
 *     absent in every session.
 *
 * Both tests are BEHAVIOURAL where a behaviour can be exercised, so they fail for the right reason
 * and cannot be satisfied by adding a comment.
 */
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "..");
const read = (rel) => readFileSync(join(ROOT, "src", rel), "utf8");

describe("A. every getPath() key the code asks for is declared in PATHS", () => {
  it("feedbackRouter resolves instead of throwing [paths] Unknown key", async () => {
    const paths = await import(join(ROOT, "src/runtime/paths.js"));
    const P = paths.default || paths;
    const getPath = P.getPath || paths.getPath;
    expect(typeof getPath).toBe("function");
    expect(() => getPath("feedbackRouter", "/tmp/yoy-test")).not.toThrow();
    expect(getPath("feedbackRouter", "/tmp/yoy-test")).toBe("/tmp/yoy-test/system/feedback-router.json");
  });

  it("the reader and the key table cannot drift apart again (static cross-check)", () => {
    // Collect every getPath("literal") across the account/main sources and require each to exist.
    const pathsSrc = read("runtime/paths.js");
    const declared = new Set([...pathsSrc.matchAll(/^\s{2}([A-Za-z0-9_-]+):\s*\(/gm)].map((m) => m[1]));
    const asked = new Set(
      [...read("account/feedback-router.js").matchAll(/getPath\(\s*["']([A-Za-z0-9_-]+)["']/g)].map((m) => m[1]),
    );
    expect(asked.size).toBeGreaterThan(0);
    for (const key of asked) expect(declared.has(key), `getPath("${key}") has no PATHS entry`).toBe(true);
  });
});

describe("B. DesktopSafetyManager is imported in the shape it is exported", () => {
  it("the require site destructures the exported key", () => {
    const safety = read("tools/desktop-safety.js");
    const executor = read("tool-executor.js");
    // what the module actually exports
    const exportMatch = safety.match(/module\.exports\s*=\s*\{([^}]*)\}/);
    expect(exportMatch, "desktop-safety must export a named object").toBeTruthy();
    const exportedKeys = exportMatch[1]
      .split(",")
      .map((s) => s.split(":")[0].trim())
      .filter(Boolean);
    expect(exportedKeys).toContain("DesktopSafetyManager");
    // the import must take that key, not the module wrapper
    expect(executor).toContain('require("./tools/desktop-safety").DesktopSafetyManager');
    // the old line ended right after the call parens — that exact shape must be gone
    expect(executor).not.toMatch(/DesktopSafetyManager\s*=\s*require\(\s*["']\.\/tools\/desktop-safety["']\s*\)\s*;/);
  });

  it("the exported value really is constructible (the failure was 'not a constructor')", async () => {
    const mod = await import(join(ROOT, "src/tools/desktop-safety.js"));
    const C = (mod.default && mod.default.DesktopSafetyManager) || mod.DesktopSafetyManager;
    expect(typeof C).toBe("function");
    expect(() => new C({ mainWindow: null })).not.toThrow();
  });
});
