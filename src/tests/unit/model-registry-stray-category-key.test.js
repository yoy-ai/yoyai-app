/**
 * model-registry-stray-category-key.test.js
 *
 * Fay — 2026-12-13
 *
 * DEFECT (measured on origin/main 7c5464178):
 *   The registry's own dominant schema for a model entry is `categories: string[]`
 *   (377/378 entries). Exactly one entry — `qwen/qwen4-max` — additionally carries a
 *   stray singular `category: "chat"` key that no consumer reads and that the schema
 *   never defines.
 *
 * WHY IT MATTERS:
 *   A stray, redundant key on a single entry is drift. Drift of this shape is how the
 *   earlier alias/parity defects were born: some consumer (or a future normaliser /
 *   `{...spread}` merge) reads the singular form, gets a string where it expects an
 *   array, and the model silently drops out of category filtering — a user-visible
 *   hole in the model picker on launch day. The vocabulary must be exactly one shape.
 *
 * This test locks it: every model entry must expose a non-empty `categories` ARRAY and
 * must NOT carry a singular `category` key. It fails on origin/main and passes once the
 * stray key is removed from both registry copies.
 */
import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";

const REPO = path.resolve(__dirname, "../../..");
const REGISTRIES = ["src/ai-model-registry.json", "src/ai/ai-model-registry.json"];

function entries(rel) {
  const abs = path.join(REPO, rel);
  const reg = JSON.parse(fs.readFileSync(abs, "utf8"));
  const out = [];
  for (const [provider, pv] of Object.entries(reg.providers || {})) {
    for (const [id, entry] of Object.entries(pv.models || {})) {
      out.push({ registry: rel, provider, id, entry });
    }
  }
  return out;
}

describe("model registry — single category vocabulary", () => {
  for (const rel of REGISTRIES) {
    describe(rel, () => {
      it("registry file exists and parses", () => {
        const abs = path.join(REPO, rel);
        expect(fs.existsSync(abs), `${rel} must exist`).toBe(true);
        expect(() => JSON.parse(fs.readFileSync(abs, "utf8"))).not.toThrow();
      });

      it("every model entry has a non-empty `categories` array", () => {
        const bad = entries(rel)
          .filter(({ entry }) => !Array.isArray(entry.categories) || entry.categories.length === 0)
          .map(({ provider, id, entry }) => `${provider}/${id} (categories=${JSON.stringify(entry.categories)})`);
        expect(bad, `entries missing a non-empty categories array:\n${bad.join("\n")}`).toEqual([]);
      });

      it("no model entry carries a stray singular `category` key", () => {
        const offenders = entries(rel)
          .filter(({ entry }) => Object.prototype.hasOwnProperty.call(entry, "category"))
          .map(({ provider, id, entry }) => `${provider}/${id} -> category=${JSON.stringify(entry.category)}`);
        expect(
          offenders,
          `stray singular "category" key(s) found (registry vocabulary is "categories": string[]):\n${offenders.join("\n")}`,
        ).toEqual([]);
      });
    });
  }

  it("the two registry copies agree on category shape for every shared model", () => {
    const [a, b] = REGISTRIES.map(entries);
    const keyOf = (e) => `${e.provider}/${e.id}`;
    const mapB = new Map(b.map((e) => [keyOf(e), e.entry]));
    const diffs = [];
    for (const e of a) {
      const other = mapB.get(keyOf(e));
      if (!other) continue;
      const norm = (x) => JSON.stringify(Array.isArray(x) ? x : (x ?? null));
      if (norm(e.entry.categories) !== norm(other.categories)) {
        diffs.push(`${keyOf(e)}: ${norm(e.entry.categories)} vs ${norm(other.categories)}`);
      }
    }
    expect(diffs, `category drift between registry copies:\n${diffs.join("\n")}`).toEqual([]);
  });
});
