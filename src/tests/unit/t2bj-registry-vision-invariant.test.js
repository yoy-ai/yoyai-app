import { describe, it, expect } from "vitest";
import { normalizeModel, normalizeRegistry } from "../../ai/registry-schema.js";

// T2-BJ: the live cloud feed (yoy-ai/registry v5.9.6, fetched 2026-11-16) ships
// deepseek-v4-pro.uiPlacement.visionSelectable=true while the SAME entry declares
// capabilities.visionChat=false — a selectable no-vision model. These tests pin
// the normalizer's self-repair so the lie cannot survive a weekly sync.
describe("registry vision badge invariant (T2-BJ)", () => {
  it("flips explicit visionSelectable=true when visionChat is explicitly false", () => {
    const m = normalizeModel("deepseek-v4-pro", {
      label: "DeepSeek V4 Pro",
      categories: ["chat"],
      uiPlacement: { mainApiSelectable: true, visionSelectable: true },
      capabilities: { textIn: true, visionChat: false },
    });
    expect(m.uiPlacement.visionSelectable).toBe(false);
  });

  it("keeps visionSelectable=true for an honest vision model", () => {
    const m = normalizeModel("gpt-ok", {
      label: "Honest Vision",
      categories: ["chat"],
      uiPlacement: { mainApiSelectable: true, visionSelectable: true },
      capabilities: { textIn: true, visionChat: true },
    });
    expect(m.uiPlacement.visionSelectable).toBe(true);
  });

  it("does not flip when capability data is merely absent (no over-reach)", () => {
    const m = normalizeModel("no-data", {
      label: "No Capability Data",
      categories: ["chat"],
      uiPlacement: { mainApiSelectable: true, visionSelectable: true },
      capabilities: {},
    });
    expect(m.uiPlacement.visionSelectable).toBe(true);
  });

  it("heals the lie through the full normalizeRegistry weekly-sync path", () => {
    const reg = {
      _meta: { version: "t" },
      providers: {
        deepseek: {
          name: "DeepSeek",
          models: {
            "deepseek-v4-pro": {
              label: "DeepSeek V4 Pro",
              categories: ["chat"],
              uiPlacement: { mainApiSelectable: true, visionSelectable: true },
              capabilities: { textIn: true, visionChat: false },
            },
          },
        },
      },
    };
    const out = normalizeRegistry(reg);
    expect(out.providers.deepseek.models["deepseek-v4-pro"].uiPlacement.visionSelectable).toBe(false);
  });
});
