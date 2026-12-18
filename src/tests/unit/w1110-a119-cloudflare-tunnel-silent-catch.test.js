// W1110-A119 pin test — src/webhooks/cloudflare-tunnel.js silent-catch sentinels
// Lane: fix/cloudflare-tunnel-silent-catch-w1110
// Guards: (1) both probe catch sites carry on-vocab intent comments (auditor de-list),
//         (2) no empty catch regresses into the file,
//         (3) module surface unchanged (CommonJS CloudflareTunnel class).
import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";

const FILE = path.join(__dirname, "../../webhooks/cloudflare-tunnel.js");
const src = fs.readFileSync(FILE, "utf8");
const lines = src.split("\n");

describe("W1110-A119 webhooks/cloudflare-tunnel.js silent-catch pins", () => {
  // [2026-11-25 W67-stopTunnel-guard] +11 lines: stop() now returns {ok, reason}
  // instead of discarding child_process.kill()'s boolean. Surface pin widened only.
  it("A119-0 file surface: ~330 lines, exports CloudflareTunnel class (CommonJS)", () => {
    expect(lines.length).toBeGreaterThan(310);
    expect(lines.length).toBeLessThan(345);
    expect(src).toContain("module.exports = { CloudflareTunnel };");
  });

  it("A119-1 findBinary path-probe catch carries best-effort sentinel", () => {
    const window = lines.slice(68, 82).join("\n");
    expect(window).toContain("existsSync");
    expect(window).toContain("best-effort: path probe");
    expect(window).toContain("continue to next candidate location");
  });

  it("A119-2 PATH-lookup catch carries expected sentinel + download fallback documented", () => {
    const window = lines.slice(82, 96).join("\n");
    expect(window).toContain("execSync");
    expect(window).toContain("expected: cloudflared not in PATH");
    expect(window).toContain("caller falls back to download()");
  });

  it("A119-3 caller contract: null binary triggers download() fallback (both call sites)", () => {
    // window re-pinned 2026-11-17: guard-owner dedup (-11 lines) shifted the
    // named call site from L235 to L224; quick site L156 unmoved. Assertion text unchanged.
    const s235 = lines.slice(218, 228).join("\n");
    const s156 = lines.slice(152, 162).join("\n");
    expect(s156).toMatch(/findBinary\(\);\s*\n\s*if \(!this\.binaryPath\) \{\s*\n\s*await this\.download\(\)/);
    expect(s235).toMatch(/findBinary\(\);\s*\n\s*if \(!this\.binaryPath\) await this\.download\(\)/);
  });

  it("A119-4 regression guard: zero empty catch bodies in the whole file", () => {
    const empties = src.match(/\} catch\s*(\(_?\w*\))?\s*\{\s*\}/g) || [];
    expect(empties, `empty catches found: ${empties.join(" | ")}`).toHaveLength(0);
  });

  it("A119-5 module loads and exposes CloudflareTunnel constructor", () => {
    const req = createRequire(import.meta.url);
    const mod = req(FILE);
    expect(typeof mod.CloudflareTunnel).toBe("function");
    const t = new mod.CloudflareTunnel({ port: 1234 });
    expect(t.port).toBe(1234);
    expect(t.binaryPath).toBeNull();
  });
});
