import { describe, it, expect } from "vitest";
import fs from "fs";
import path from "path";
import updater from "../../ai/registry-auto-updater.js";
import schema from "../../ai/registry-schema.js";

const mkModel = (o) =>
  Object.assign(
    {
      label: "M",
      family: "m",
      categories: ["chat"],
      chatRole: "primary",
      uiPlacement: {
        mainApiSelectable: true,
        imageGenSelectable: false,
        videoGenSelectable: false,
        musicGenSelectable: false,
        ttsSelectable: false,
        sttSelectable: false,
        visionSelectable: false,
      },
      costTier: "$$",
      costIn: 1,
      costOut: 2,
      costUnit: "per_1m_tokens",
      contextWindow: 200000,
      maxOutput: 8000,
      capabilities: { textIn: true },
      strengths: ["reasoning"],
      advice: { summary: "s", recommendedFor: ["x"], avoidFor: [], userHint: "y" },
      riskFlags: [],
      lastVerified: "2026-09-16",
      source: "https://example.com/",
    },
    o,
  );

const base = () => ({
  _meta: { version: "test", schemaVersion: 1 },
  providers: {
    p: {
      name: "P",
      baseUrl: "https://example.com/",
      auth: "bearer",
      website: "https://example.com/",
      docsUrl: "https://example.com/",
      pricingUrl: "https://example.com/",
      models: { a: mkModel({}) },
    },
  },
});

// The real pipeline is: merge -> normalizeRegistry -> validateRegistry (the gate).
const gate = (reg) => schema.validateRegistry(schema.normalizeRegistry(reg));

describe("registry auto-updater (schema v1 gate)", () => {
  it("cloud metadata wins, local-only models survive the merge, gate passes", () => {
    const local = base();
    const cloud = base();
    cloud.providers.p.models.a.costIn = 9;
    cloud.providers.p.models.a.emoji = "\uD83E\uDDE0";
    cloud.providers.p.models.b = mkModel({ label: "B" });

    const merged = updater.mergeRegistries(local, cloud).result;

    expect(merged.providers.p.models.a.costIn).toBe(9); // pricing updated from cloud
    expect(merged.providers.p.models.a.emoji).toBe("\uD83E\uDDE0"); // new field adopted (old code dropped it)
    expect(merged.providers.p.models.b).toBeTruthy(); // new cloud model added
    expect(merged._meta.registryVersion).toBeDefined();

    const res = gate(merged); // merge -> normalize -> validate
    expect(res.valid, JSON.stringify(res.errors.slice(0, 3))).toBe(true);
  });

  it("a schema-invalid registry is rejected (gate blocks the publish)", () => {
    const bad = base();
    bad.providers.p.models.a.categories = ["not-a-category"];
    const res = schema.validateRegistry(bad);
    expect(res.valid).toBe(false);
    expect(res.errors.some((e) => e.path.indexOf("categories") !== -1)).toBe(true);
  });

  it("normalising a legacy-shaped registry makes it schema-legal", () => {
    const legacy = base();
    const m = legacy.providers.p.models.a;
    m.categories = ["image"];
    m.visible = false;
    m._hiddenReason = "old";
    delete m.costUnit;
    delete m.emoji;
    // A generation category must declare its capability explicitly (fail-closed gate).
    // This fixture still exercises category/hidden/costUnit normalisation.
    m.capabilities = { textIn: true, imageGeneration: true };

    const fixed = schema.normalizeRegistry(legacy);
    const res = schema.validateRegistry(fixed);

    expect(fixed.providers.p.models.a.categories).toEqual(["image_generation"]);
    expect(fixed.providers.p.models.a.hidden).toBe(true);
    expect(fixed.providers.p.models.a.hiddenReason).toBe("old");
    expect(res.valid, JSON.stringify(res.errors.slice(0, 3))).toBe(true);
  });

  it("a legacy generation category with an UNDECLARED capability is rejected (fail closed)", () => {
    const legacy = base();
    const m = legacy.providers.p.models.a;
    m.categories = ["image"]; // normalises to image_generation

    const res = schema.validateRegistry(schema.normalizeRegistry(legacy));

    expect(res.valid).toBe(false);
    expect(
      res.errors.some((e) => e.path.indexOf("capabilities.imageGeneration") !== -1),
      JSON.stringify(res.errors.slice(0, 3)),
    ).toBe(true);
  });

  it("specialist verification passes on the shipped registry", () => {
    const reg = JSON.parse(fs.readFileSync(path.join(__dirname, "..", "..", "ai", "ai-model-registry.json"), "utf8"));
    const rep = updater.verifySpecialistModels(reg);
    expect(rep.healthy, JSON.stringify(rep.missingCategories)).toBe(true);
  });
});
