/**
 * Fay's P0 registry corrections, applied to the capability routing table (T2-BH R2).
 *
 * Her audit (35 providers, official docs) found two problems in the video generation list that
 * would mislead a user before any call is ever made:
 *
 *   · `hailuo` is a DEAD provider id — the registry calls it `minimax`. A dead id in the chain
 *     means "video generation" silently stops at that link and reports nothing configured.
 *   · `openai` was listed for video generation, but its documentation has no video section at all
 *     (Sora entries are hidden and unverified). Keeping it in the chain is what allowed a plain
 *     OpenAI chat key to make the Video card look available.
 *
 * `google` stays in the auto chain because Veo exists — but detection must additionally require a
 * NON-HIDDEN video_generation model, which is why the guard for manual-only capabilities exists.
 */
import { describe, it, expect } from "vitest";
import fs from "fs";
import path from "path";

const DATA = fs.readFileSync(path.resolve(__dirname, "../../renderer/js/capabilities-skills-data.js"), "utf8");

function listFor(blockName, cap) {
  const block = new RegExp(`const ${blockName} = \\{([\\s\\S]*?)\\n\\};`).exec(DATA);
  if (!block) return [];
  const m = new RegExp(`${cap}:\\s*\\[([^\\]]*)\\]`).exec(block[1]);
  return m
    ? m[1]
        .split(",")
        .map((s) => s.trim().replace(/^["']|["']$/g, ""))
        .filter(Boolean)
    : [];
}

describe("video generation provider lists — Fay's T2-BH corrections", () => {
  it("does not list the dead provider id `hailuo` (the registry calls it minimax)", () => {
    expect(listFor("SK_AUTO_PRIORITY", "videogen")).not.toContain("hailuo");
    expect(listFor("SK_PRODUCT_ONLY", "videogen")).not.toContain("hailuo");
  });

  it("uses `minimax`, the id the registry actually has", () => {
    expect(listFor("SK_AUTO_PRIORITY", "videogen")).toContain("minimax");
    expect(listFor("SK_PRODUCT_ONLY", "videogen")).toContain("minimax");
  });

  it("drops openai from video generation — its docs have no video section", () => {
    expect(listFor("SK_AUTO_PRIORITY", "videogen")).not.toContain("openai");
  });

  it("keeps purpose-built video providers so a real key can still be detected", () => {
    const productOnly = listFor("SK_PRODUCT_ONLY", "videogen");
    expect(productOnly).toContain("fal");
    expect(productOnly).toContain("runway");
    expect(productOnly).toContain("kling");
  });
});
