// vision-delegation-no-vision-main.test.js
//
// ROW (2026-12-16): a text-only main model (e.g. deepseek) received an attached
// image only as an "[Attached image: ...] extract-only" note — nobody ever read
// the image. Contract under test:
//   1. no images            -> ok:false, reason "no-images"
//   2. main model has vision-> ok:false, reason "main-model-has-vision" (no-op)
//   3. no vision key        -> ok:false, reason "no-vision-provider"
//   4. success              -> ok:true + text naming the vision model + description
//   5. vision call fails    -> ok:false, reason "vision-call-failed" (never fake)
//   6. the relay actually calls the delegation (wiring pin)
import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const SRC_DIR = path.resolve(path.dirname(new URL(import.meta.url).pathname), "../../../src");

function freshDelegation({ detectVision = false, providerInfo = null, describe = null } = {}) {
  const detPath = path.join(SRC_DIR, "ai/vision-detector.js");
  const vcPath = path.join(SRC_DIR, "tools/vision-client.js");
  const modPath = path.join(SRC_DIR, "chatroom/vision-delegation.js");
  for (const p of [detPath, vcPath, modPath]) delete require.cache[require.resolve(p)];

  const det = require(detPath);
  det.detect = () => detectVision;

  const vc = require(vcPath);
  vc.detectVisionProvider = () => providerInfo;
  class FakeVisionClient {
    constructor(o) {
      this.o = o;
    }
    isConfigured() {
      return !!this.o.apiKey;
    }
    async describeImage() {
      return describe ? describe() : { description: "A red square on white", error: null };
    }
  }
  vc.VisionClient = FakeVisionClient;

  return require(modPath);
}

const IMG = [{ type: "image", name: "shot.png", localPath: "/tmp/shot.png" }];
const KEY = [{ provider: "openai", key: "sk-test" }];
const PROVIDER_INFO = {
  provider: "openai",
  key: "sk-test",
  model: "gpt-6.2-sol",
  baseUrl: "https://api.openai.com/v1",
};

describe("vision-delegation", () => {
  it("no images -> no-images", async () => {
    const { delegateVisionDescription } = freshDelegation();
    const r = await delegateVisionDescription({
      provider: "deepseek",
      model: "deepseek-flash",
      attachments: [],
      apiKeys: KEY,
    });
    expect(r.ok).toBe(false);
    expect(r.reason).toBe("no-images");
  });

  it("main model has vision -> no-op", async () => {
    const { delegateVisionDescription } = freshDelegation({ detectVision: true, providerInfo: PROVIDER_INFO });
    const r = await delegateVisionDescription({
      provider: "openai",
      model: "gpt-6.2-sol",
      attachments: IMG,
      apiKeys: KEY,
    });
    expect(r.ok).toBe(false);
    expect(r.reason).toBe("main-model-has-vision");
  });

  it("no vision-capable key -> no-vision-provider", async () => {
    const { delegateVisionDescription } = freshDelegation({ providerInfo: null });
    const r = await delegateVisionDescription({
      provider: "deepseek",
      model: "deepseek-flash",
      attachments: IMG,
      apiKeys: [],
    });
    expect(r.ok).toBe(false);
    expect(r.reason).toBe("no-vision-provider");
  });

  it("delegates and returns the vision model's description as text", async () => {
    const { delegateVisionDescription } = freshDelegation({ providerInfo: PROVIDER_INFO });
    const r = await delegateVisionDescription({
      provider: "deepseek",
      model: "deepseek-flash",
      attachments: IMG,
      apiKeys: KEY,
      context: "what is in my screenshot?",
    });
    expect(r.ok).toBe(true);
    expect(r.count).toBe(1);
    expect(r.provider).toBe("openai");
    expect(r.model).toBe("gpt-6.2-sol");
    expect(r.text).toContain("Vision delegation");
    expect(r.text).toContain("openai/gpt-6.2-sol");
    expect(r.text).toContain("A red square on white");
    expect(r.text).toContain("shot.png");
  });

  it("vision call failure is reported honestly, never faked", async () => {
    const { delegateVisionDescription } = freshDelegation({
      providerInfo: PROVIDER_INFO,
      describe: () => ({ description: "", error: "HTTP 401" }),
    });
    const r = await delegateVisionDescription({
      provider: "deepseek",
      model: "deepseek-flash",
      attachments: IMG,
      apiKeys: KEY,
    });
    expect(r.ok).toBe(false);
    expect(r.reason).toBe("vision-call-failed");
  });

  it("the chat relay actually calls the delegation at both call sites", () => {
    const relay = fs.readFileSync(path.join(SRC_DIR, "chatroom/relay-ai-methods.js"), "utf8");
    expect(relay).toContain('require("./vision-delegation")');
    const calls = relay.split("_visionDelegationNote({").length - 1;
    // 1 definition + 2 call sites
    expect(calls).toBeGreaterThanOrEqual(3);
  });
});

// [w1224 2026-12-19] Boss design-intent audit: a provider that resolves but
// FAILS the call must not end the attempt — try the next provider in the
// apiKeys preference order (same order as routing).
it("[w1224] a failing vision provider falls through to the next provider", async () => {
  const detPath = path.join(SRC_DIR, "ai/vision-detector.js");
  const vcPath = path.join(SRC_DIR, "tools/vision-client.js");
  const modPath = path.join(SRC_DIR, "chatroom/vision-delegation.js");
  for (const p of [detPath, vcPath, modPath]) delete require.cache[require.resolve(p)];
  const det = require(detPath);
  det.detect = () => false;
  const vc = require(vcPath);
  vc.detectVisionProvider = (apiKeys, current) => {
    if (current === "deepseek")
      return {
        provider: "deepseek",
        key: "k-ds",
        model: "deepseek-v4.1-flash",
        baseUrl: "https://api.deepseek.com/v1",
      };
    if (current === "openai")
      return { provider: "openai", key: "k-oa", model: "gpt-6.2-sol", baseUrl: "https://api.openai.com/v1" };
    return null;
  };
  class FakeVisionClient {
    constructor(o) {
      this.o = o;
    }
    isConfigured() {
      return !!this.o.apiKey;
    }
    async describeImage() {
      return this.o.provider === "deepseek"
        ? { description: "", error: "boom" }
        : { description: "A red square on white", error: null };
    }
  }
  vc.VisionClient = FakeVisionClient;
  const { delegateVisionDescription } = require(modPath);
  const r = await delegateVisionDescription({
    provider: "deepseek",
    model: "deepseek-chat",
    attachments: IMG,
    apiKeys: [
      { provider: "deepseek", key: "k-ds" },
      { provider: "openai", key: "k-oa" },
    ],
  });
  expect(r.ok).toBe(true);
  expect(r.provider).toBe("openai");
});
