/**
 * DeepSeek user_id isolation — behaviour pins.
 *
 * WHY: DeepSeek's official Rate Limit & Isolation doc says user_id isolates KVCache per user on
 * your side. A fleet sharing one account therefore gets per-instance cache namespaces instead of
 * one shared, thrashing cache. Two properties must hold and are easy to break silently:
 *
 *   1. the id is stable per instance and safe on the wire (ASCII, no PII, bounded)
 *   2. user_id is sent ONLY to DeepSeek — an OpenAI-compatible endpoint that does not know the
 *      field may reject the whole body, which would look like a provider outage
 */
import { describe, it, expect, afterEach } from "vitest";
import { createRequire } from "module";

const require_ = createRequire(import.meta.url);

function fresh() {
  const path = require_.resolve("../../runtime/sdk/generative-service.js");
  delete require_.cache[path];
  return require_(path);
}

afterEach(() => {
  delete process.env.YOY_BUILD_CONFIG;
  delete process.env.YOY_AGENT_DATA_DIR;
});

describe("DeepSeek user_id isolation", () => {
  it("derives a stable id from the build config filename", () => {
    process.env.YOY_BUILD_CONFIG = "./build-configs/yoy-fay1.config.json";
    expect(fresh().instanceUserId()).toBe("yoy-fay1");
  });

  it("falls back to the data directory when no build config is set", () => {
    process.env.YOY_AGENT_DATA_DIR = "/Users/someone/YOY/DavidParker";
    expect(fresh().instanceUserId()).toBe("davidparker");
  });

  it("sanitises spaces and capitals rather than sending them", () => {
    process.env.YOY_AGENT_DATA_DIR = "/Users/x/YOY/Karen Kim";
    expect(fresh().instanceUserId()).toBe("karen-kim");
  });

  it("never exceeds 64 chars and stays ASCII", () => {
    process.env.YOY_AGENT_DATA_DIR = "/tmp/" + "a".repeat(200);
    const id = fresh().instanceUserId();
    expect(id.length).toBeLessThanOrEqual(64);
    expect(/^[a-z0-9_-]+$/.test(id)).toBe(true);
  });

  it("returns a usable default rather than an empty string", () => {
    expect(fresh().instanceUserId()).toBe("yoy-default");
  });

  it("sends user_id only to DeepSeek", () => {
    const src = require_("fs").readFileSync(require_.resolve("../../runtime/sdk/generative-service.js"), "utf8");
    // the guard must name the provider explicitly — a blanket send risks body rejection elsewhere
    expect(src).toContain('if (this._provider === "deepseek")');
    expect(src).toContain("body.user_id = uid");
  });
});
