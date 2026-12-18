import { describe, it, expect } from "vitest";
import fs from "fs";
import path from "path";
import schema from "../../ai/registry-schema.js";

const REGISTRY = path.join(__dirname, "..", "..", "ai", "ai-model-registry.json");

describe("registry schema (locked v1)", () => {
  it("exposes a frozen vocabulary", () => {
    expect(schema.SCHEMA_VERSION).toBe(1);
    expect(schema.CATEGORIES).toContain("chat");
    expect(schema.CATEGORIES).toContain("image_generation");
    expect(schema.CATEGORIES).toContain("tts");
    expect(schema.CATEGORIES).not.toContain("image"); // alias must be normalised
    expect(schema.CATEGORIES).not.toContain("audio-gen"); // alias must be normalised
    expect(schema.COST_TIERS).toEqual(["$", "$$", "$$$", "$$$$", "$$$$$"]);
  });

  it("derives emoji deterministically", () => {
    expect(schema.deriveEmoji({ categories: ["image_generation"], chatRole: "not-chat" })).toBe(
      schema.EMOJI_BY_CATEGORY.image_generation,
    );
    expect(schema.deriveEmoji({ categories: ["video_generation"], chatRole: "not-chat" })).toBe(
      schema.EMOJI_BY_CATEGORY.video_generation,
    );
    expect(schema.deriveEmoji({ categories: ["tts"], chatRole: "not-chat" })).toBe(schema.EMOJI_BY_CATEGORY.tts);
    expect(schema.deriveEmoji({ categories: ["specialized"], chatRole: "specialized" })).toBe("\uD83D\uDCE6");
    const reasoning = schema.deriveEmoji({
      categories: ["chat"],
      chatRole: "primary",
      costTier: "$$$$",
      capabilities: { reasoning: true },
    });
    expect(reasoning).toBe("\uD83E\uDDE0");
    const cheap = schema.deriveEmoji({
      categories: ["chat"],
      chatRole: "primary",
      costTier: "$",
      capabilities: { reasoning: false },
    });
    expect(cheap).toBe("\u26A1");
  });

  it("normalises aliases, legacy fields and derives missing surface flags", () => {
    const m = schema.normalizeModel("x", {
      label: "X",
      categories: ["image"],
      chatRole: "specialized",
      _hiddenReason: "old",
      released: "2026-01-01",
      visible: false,
      capabilities: { toolUse: true, imageGen: true },
      riskFlags: ["watch-rate-limits", "specialized"],
    });
    expect(m.categories).toEqual(["image_generation"]);
    expect(m.hiddenReason).toBe("old");
    expect(m.releaseDate).toBe("2026-01-01");
    expect(m.hidden).toBe(true);
    expect(m.visible).toBeUndefined();
    expect(m.capabilities.toolCalling).toBe(true);
    expect(m.capabilities.imageGeneration).toBe(true);
    expect(m.riskFlags).toEqual(["rate-limited"]);
    expect(m.uiPlacement.mainApiSelectable).toBe(false);
    expect(typeof m.emoji).toBe("string");
    expect(m.emoji.length).toBeGreaterThan(0);
  });

  it("formats prices by unit", () => {
    expect(schema.formatPrice({ costUnit: "per_1m_tokens", costIn: 3, costOut: 15 })).toBe("$3 in / $15 out");
    expect(schema.formatPrice({ costUnit: "per_image", costIn: 0.04 })).toBe("$0.04/image");
    expect(schema.formatPrice({ costUnit: "free" })).toBe("Free");
    expect(schema.formatPrice({ costUnit: "unknown" })).toBe("n/a");
  });

  it("rejects structurally invalid registries", () => {
    const base = {
      _meta: { version: "1", schemaVersion: 1 },
      providers: {
        p: {
          name: "P",
          baseUrl: "https://x/",
          auth: "bearer",
          website: "https://x/",
          docsUrl: "https://x/",
          pricingUrl: "https://x/",
          models: {},
        },
      },
    };
    expect(
      schema
        .validateRegistry(base)
        .errors.some((e) => e.path === "_meta.schemaVersion" || e.path.indexOf("models") !== -1),
    ).toBe(true);

    const badCat = JSON.parse(JSON.stringify(base));
    badCat.providers.p.models.m = {
      label: "M",
      categories: ["image"],
      chatRole: "primary",
      uiPlacement: { mainApiSelectable: false },
      hidden: true,
    };
    expect(schema.validateRegistry(badCat).valid).toBe(false);

    const badMain = JSON.parse(JSON.stringify(base));
    badMain.providers.p.models.m = {
      label: "M",
      categories: ["image_generation"],
      chatRole: "not-chat",
      uiPlacement: { mainApiSelectable: true },
    };
    expect(schema.validateRegistry(badMain).errors.some((e) => e.path.indexOf("mainApiSelectable") !== -1)).toBe(true);

    const badAuth = JSON.parse(JSON.stringify(base));
    badAuth.providers.p.auth = "magic";
    expect(schema.validateRegistry(badAuth).errors.some((e) => e.path.indexOf("auth") !== -1)).toBe(true);
  });

  it("the shipped registry satisfies the locked schema", () => {
    const reg = JSON.parse(fs.readFileSync(REGISTRY, "utf8"));
    const res = schema.validateRegistry(reg);
    const first = res.errors
      .slice(0, 5)
      .map((e) => e.path + " :: " + e.msg)
      .join(" | ");
    expect(res.errors.length, "schema errors: " + first).toBe(0);
    expect(res.stats.models).toBeGreaterThan(250);
    expect(res.stats.missingEmoji).toBe(0);
  });

  it("every visible model carries an emoji and a pricing provenance", () => {
    const reg = JSON.parse(fs.readFileSync(REGISTRY, "utf8"));
    const offenders = [];
    for (const [pid, prov] of Object.entries(reg.providers || {})) {
      for (const [mid, m] of Object.entries(prov.models || {})) {
        if (m.hidden === true) continue;
        if (!m.emoji) offenders.push(pid + "/" + mid + " emoji");
        if (!m.costUnit) offenders.push(pid + "/" + mid + " costUnit");
      }
    }
    expect(offenders.slice(0, 5).join(", ")).toBe("");
  });

  it("keeps every visible DeepSeek model in the provider official model list", () => {
    const reg = JSON.parse(fs.readFileSync(REGISTRY, "utf8"));
    const officialDeepSeekIds = new Set(["deepseek-flash", "deepseek-v4-pro"]);
    const visibleDeepSeekIds = Object.entries(reg.providers.deepseek.models)
      .filter(([, model]) => model.hidden !== true)
      .map(([id]) => id);
    expect(visibleDeepSeekIds.sort()).toEqual([...officialDeepSeekIds].sort());
  });
});
