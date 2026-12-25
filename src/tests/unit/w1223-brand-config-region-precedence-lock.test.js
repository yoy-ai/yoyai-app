/**
 * w1223-brand-config-region-precedence-lock.test.js — behaviour lock.
 *
 * Locks the CURRENT behaviour of src/brand/brand-config.js (0 production changes):
 *   - brand identity field pins for both markets (global = YOY, china = 您的AI)
 *   - resolveRegion() precedence ladder:
 *       override file > YOY_REGION env > opts.region > locale heuristic > global default
 *   - locale heuristic exact set (zh-cn / zh / zh-hans / zh_sg / zh-sg → china)
 *   - getBrand() returns a merged copy (never mutates BRANDS)
 *   - identityLine() — the brand-aware system-prompt identity line
 *
 * Why: the brand decides the LLM's self-identity line and (for china) the
 * provider-routing hints. Before this file only 1 test existed — the
 * malformed-override visibility pin — so the whole precedence ladder was unlocked.
 */
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import path from "path";
import { fileURLToPath } from "url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const modulePath = path.join(__dirname, "..", "..", "brand", "brand-config.js");

let savedRegion;
let bc;

beforeEach(() => {
  savedRegion = process.env.YOY_REGION;
  delete process.env.YOY_REGION;
  delete require.cache[require.resolve(modulePath)];
  bc = require(modulePath);
});

afterEach(() => {
  if (savedRegion === undefined) delete process.env.YOY_REGION;
  else process.env.YOY_REGION = savedRegion;
  delete require.cache[require.resolve(modulePath)];
});

describe("brand-config — brand identity pins", () => {
  it("global brand identity fields", () => {
    const b = bc.BRANDS.global;
    expect(b.id).toBe("yoy");
    expect(b.name).toBe("YOY");
    expect(b.fullName).toBe("YOY AI");
    expect(b.product).toBe("YOY AI AGENT");
    expect(b.domain).toBe("yoy.ai");
    expect(b.url).toBe("https://yoy.ai");
  });

  it("china brand identity fields + compliance posture + provider hints", () => {
    const b = bc.BRANDS.china;
    expect(b.id).toBe("nindeai");
    expect(b.name).toBe("您的AI");
    expect(b.productEn).toBe("NindeAI Agent");
    expect(b.domain).toBe("nindeai.cn");
    expect(b.providerHints.default).toBe("zai");
    expect(b.providerHints.fallbacks).toEqual(["qwen", "openai"]);
    expect(b.compliance).toBeTruthy();
  });
});

describe("brand-config — resolveRegion precedence ladder", () => {
  it("default (no env, no opts) → global", () => {
    expect(bc.resolveRegion()).toBe("global");
    expect(bc.resolveRegion({})).toBe("global");
  });

  it("opts.region china → china; anything else → global", () => {
    expect(bc.resolveRegion({ region: "china" })).toBe("china");
    expect(bc.resolveRegion({ region: "global" })).toBe("global");
    expect(bc.resolveRegion({ region: "cn" })).toBe("global"); // only exact "china"
  });

  it("YOY_REGION env wins over opts.region", () => {
    process.env.YOY_REGION = "china";
    expect(bc.resolveRegion({ region: "global" })).toBe("china");
    process.env.YOY_REGION = "global";
    expect(bc.resolveRegion({ region: "china" })).toBe("global");
  });

  it("YOY_REGION unknown value is ignored (falls through)", () => {
    process.env.YOY_REGION = "mars";
    expect(bc.resolveRegion({ region: "china" })).toBe("china");
    delete process.env.YOY_REGION;
    expect(bc.resolveRegion()).toBe("global");
  });

  it("locale heuristic → china for the exact zh set", () => {
    for (const l of ["zh-cn", "zh", "zh-hans", "zh_sg", "zh-sg"]) {
      expect(bc.resolveRegion({ locale: l }), `locale=${l}`).toBe("china");
    }
  });

  it("locale heuristic is case-insensitive", () => {
    expect(bc.resolveRegion({ locale: "ZH-CN" })).toBe("china");
  });

  it("locale outside the set stays global (zh-tw is NOT china today)", () => {
    for (const l of ["en", "zh-tw", "ja", "en-au"]) {
      expect(bc.resolveRegion({ locale: l }), `locale=${l}`).toBe("global");
    }
  });

  it("opts.region wins over locale", () => {
    expect(bc.resolveRegion({ region: "global", locale: "zh-cn" })).toBe("global");
  });
});

describe("brand-config — getBrand()", () => {
  it("global default → region tagged + YOY identity", () => {
    const b = bc.getBrand();
    expect(b.region).toBe("global");
    expect(b.name).toBe("YOY");
  });

  it("china → region tagged + 您的AI identity", () => {
    const b = bc.getBrand({ region: "china" });
    expect(b.region).toBe("china");
    expect(b.name).toBe("您的AI");
    expect(b.domain).toBe("nindeai.cn");
  });

  it("returns a merged copy — BRANDS is never mutated with a region key", () => {
    const b = bc.getBrand({ region: "china" });
    expect(b).not.toBe(bc.BRANDS.china);
    expect(bc.BRANDS.china.region).toBeUndefined();
    expect(bc.BRANDS.global.region).toBeUndefined();
    b.name = "MUTATED";
    expect(bc.BRANDS.china.name).toBe("您的AI");
  });
});

describe("brand-config — identityLine() system-prompt line", () => {
  it("global → English identity line", () => {
    expect(bc.identityLine()).toBe("You are YOY AI, a personal desktop AI Agent.");
  });

  it("china → Chinese identity line with productEn", () => {
    expect(bc.identityLine({ region: "china" })).toBe("你是「您的AI」（NindeAI Agent），用户的个人桌面 AI 智能助手。");
  });
});
