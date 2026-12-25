import { describe, it, expect } from "vitest";
import updater from "../../ai/registry-auto-updater.js";

// [2026-12-24] Stale pruning: SCHEMA v1 makes the cloud feed authoritative, so a model
// or provider Alfred removes from the feed must also leave every installed app.
const model = (label) => ({ label, categories: ["chat"], chatRole: "primary", costIn: 1, costOut: 2 });
const provider = (models) => ({ name: "P", baseUrl: "https://example.com/", auth: "bearer", models });
const reg = (providers) => ({ _meta: { version: "t" }, providers });

describe("registry merge — stale entries are pruned (cloud is authoritative)", () => {
  it("drops a model the cloud feed no longer lists and counts it", () => {
    const local = reg({ p: provider({ a: model("A"), retired: model("R") }) });
    const cloud = reg({ p: provider({ a: model("A") }) });

    const out = updater.mergeRegistries(local, cloud);

    expect(Object.keys(out.result.providers.p.models)).toEqual(["a"]);
    expect(out.removedModels).toBe(1);
  });

  it("drops a provider the cloud feed no longer lists and counts it", () => {
    const local = reg({
      p: provider({ a: model("A") }),
      gone: provider({ x: model("X") }),
    });
    const cloud = reg({ p: provider({ a: model("A") }) });

    const out = updater.mergeRegistries(local, cloud);

    expect(Object.keys(out.result.providers)).toEqual(["p"]);
    expect(out.removedProviders).toBe(1);
    expect(out.removedModels).toBe(0);
  });

  it("still adds new cloud models and keeps existing ones", () => {
    const local = reg({ p: provider({ a: model("A") }) });
    const cloud = reg({ p: provider({ a: model("A"), b: model("B") }) });

    const out = updater.mergeRegistries(local, cloud);

    expect(Object.keys(out.result.providers.p.models).sort()).toEqual(["a", "b"]);
    expect(out.addedModels).toBe(1);
    expect(out.removedModels).toBe(0);
  });
});
