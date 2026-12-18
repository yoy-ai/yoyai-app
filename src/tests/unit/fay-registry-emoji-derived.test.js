import { describe, it, expect } from "vitest";
import fs from "fs";
import path from "path";
import crypto from "crypto";
import schema from "../../ai/registry-schema.js";

const ROOT = path.join(__dirname, "..", "..");
const REGISTRY = path.join(ROOT, "ai", "ai-model-registry.json");
const REGISTRY_MIRROR = path.join(ROOT, "ai-model-registry.json");

const registry = JSON.parse(fs.readFileSync(REGISTRY, "utf8"));

// [A-registry emoji-derived 2026-12-13] Root cause this pins:
// EMOJI_BY_CATEGORY declares a glyph for every category (including
// web_search), but EMOJI_PRIORITY silently dropped web_search — so the
// declared web_search glyph was UNREACHABLE, deriveEmoji() could never
// return a magnifier for a search model, and the only way to give a search
// model a meaningful glyph was to hand-pick one. The validator then flags
// every hand-picked glyph forever ("emoji must be derived").
//
// Contract enforced here: the glyph table is the single owner. Every key it
// declares must be producible by deriveEmoji(), and every visible model's
// stored emoji must equal what deriveEmoji() returns. Otherwise the two
// sources of truth drift and the warnings become permanent background noise.

function eachVisibleModel() {
  const out = [];
  for (const [pid, p] of Object.entries(registry.providers || {})) {
    for (const [mid, m] of Object.entries(p.models || {})) {
      if (m.hidden === true) continue;
      out.push({ id: pid + "." + mid, m });
    }
  }
  return out;
}

describe("registry emoji is fully derived (single owner)", () => {
  it("every glyph the table declares is reachable through deriveEmoji", () => {
    // A declared-but-unreachable glyph is dead config: it advertises a
    // meaning the function can never produce, which pushes authors into
    // hand-picking and leaves a permanent validator warning behind.
    const unreachable = [];
    for (const category of Object.keys(schema.EMOJI_BY_CATEGORY)) {
      const glyph = schema.deriveEmoji({ categories: [category], capabilities: {} });
      if (glyph !== schema.EMOJI_BY_CATEGORY[category]) {
        unreachable.push(
          category + ': declares "' + schema.EMOJI_BY_CATEGORY[category] + '" but derives "' + glyph + '"',
        );
      }
    }
    expect(unreachable).toEqual([]);
  });

  it("every visible model stores the emoji deriveEmoji() produces", () => {
    const drift = [];
    for (const { id, m } of eachVisibleModel()) {
      if (!m.emoji) continue; // missing-emoji is a separate fatal error
      const derived = schema.deriveEmoji(m);
      if (m.emoji !== derived) {
        drift.push(id + ': "' + m.emoji + '" != derived "' + derived + '"');
      }
    }
    expect(drift).toEqual([]);
  });

  it("derivation is deterministic (same input twice, same glyph)", () => {
    for (const { id, m } of eachVisibleModel()) {
      expect({ id, emoji: schema.deriveEmoji(m) }).toEqual({
        id,
        emoji: schema.deriveEmoji(m),
      });
    }
  });

  it("the two registry copies stay byte-identical", () => {
    const sha = (p) => crypto.createHash("sha256").update(fs.readFileSync(p)).digest("hex");
    expect(sha(REGISTRY_MIRROR)).toBe(sha(REGISTRY));
  });
});
