import { describe, it, expect } from "vitest";
import fs from "fs";
import path from "path";

// Feed chain invariant (2026-09-16):
// The retired mr173andy/Public launch repo must never come back into the chain.
// Allowed cloud sources: official yoy-ai/registry + CN mirror + bundled file.

const ROOT = path.resolve(__dirname, "../..");
const read = (rel) => fs.readFileSync(path.join(ROOT, rel), "utf8");

const CLIENT = "runtime/registry/RegistryClient.js";
const UPDATER = "ai/registry-auto-updater.js";

describe("registry feed chain", () => {
  it("never references the retired mr173andy/Public mirror", () => {
    for (const rel of [CLIENT, UPDATER]) {
      expect(read(rel)).not.toContain("raw.githubusercontent.com/mr173andy");
    }
  });

  it("has no orphan fallback-URL constants left behind", () => {
    for (const rel of [CLIENT, UPDATER]) {
      const src = read(rel);
      expect(src).not.toContain("REGISTRY_SOURCE_FALLBACK_URL");
      expect(src).not.toContain("CLOUD_REGISTRY_FALLBACK_URL");
      expect(src).not.toContain("YOY_REGISTRY_FALLBACK_URL");
    }
  });

  it("RegistryClient chain = official -> CN mirror only", () => {
    expect(read(CLIENT)).toContain("const chain = [REGISTRY_SOURCE_URL, REGISTRY_CHINA_MIRROR_URL]");
  });

  it("updater chain = official -> CN mirror only", () => {
    expect(read(UPDATER)).toContain("const CLOUD_CHAIN = [CLOUD_REGISTRY_URL, CLOUD_REGISTRY_CN_URL]");
  });

  it("primary source is the feed we control (yoy-ai is not writable and froze at 5.9.6)", () => {
    // [2026-12-05] yoy-ai/registry reports permissions.push=false for our token and stopped at 5.9.6 on
    // 2026-11-07 while the app shipped 5.9.16. The feed is now a Cloudflare Pages project we can publish to.
    for (const rel of [CLIENT, UPDATER]) {
      expect(read(rel)).toContain("https://yoy-registry.pages.dev/ai-model-registry.json");
    }
  });
});
