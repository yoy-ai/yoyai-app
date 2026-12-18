// capability-injection.test.js
// ─────────────────────────────────────────────────────────────────────────────
// GUARDS THE INJECTION PATH (manifest → system prompt).
//
// capability-manifest.test.js protects the manifest DATA. This file protects the
// RENDER + COMPOSE path: it instantiates the real InstructionEngine and asserts
// that buildCapabilities() emits BOTH layers, and that compose() carries that
// content through the provider-specific formatters for every major provider.
//
// Why it matters: the manifest is worthless if the renderer silently drops a
// layer, or if a provider formatter strips the capability content — the exact
// regression that would blind a model running against encrypted (unreadable)
// source.
// ─────────────────────────────────────────────────────────────────────────────

import { describe, it, expect } from "vitest";
import { createRequire } from "node:module";
import fs from "node:fs";
import path from "node:path";

const require = createRequire(import.meta.url);
const ROOT = process.cwd();
const MANIFEST_PATH = path.join(ROOT, "src/runtime/capabilities/manifest.json");
const ENGINE_PATH = path.join(ROOT, "src/runtime/instruction-engine.js");

const manifest = JSON.parse(fs.readFileSync(MANIFEST_PATH, "utf8"));
const InstructionEngine = require(ENGINE_PATH);

function buildSection() {
  const engine = new InstructionEngine({ personality: {}, security: { lockedMode: true } }, {});
  return engine.buildCapabilities();
}

describe("Capability injection — buildCapabilities() render", () => {
  it("returns a non-null section with the expected title", () => {
    const section = buildSection();
    expect(section, "buildCapabilities() returned null — injection path broken").toBeTruthy();
    expect(section.title).toBe("YOY Capability Systems");
    expect(typeof section.content).toBe("string");
    expect(section.content.length).toBeGreaterThan(100);
  });

  it("renders the 'What you can DO' (domains) layer", () => {
    const { content } = buildSection();
    expect(content).toContain("What you can DO");
    for (const d of manifest.domains) {
      expect(content, `domain "${d.id}" (${d.name}) not rendered into the prompt`).toContain(d.name);
    }
  });

  it("renders every runtime system (systems layer)", () => {
    const { content } = buildSection();
    for (const s of manifest.systems) {
      expect(content, `system "${s.id}" (${s.name}) not rendered into the prompt`).toContain(s.name);
    }
  });

  it("keeps the anti-hallucination + AME-confirmation guidance", () => {
    const content = buildSection().content;
    expect(content.toLowerCase()).toContain("confirm"); // AME: confirm before run
    expect(content).toMatch(/never say a capability does not exist/i);
  });

  it("stays within a sane prompt budget (< 3000 tokens ~ 12000 chars)", () => {
    const { content } = buildSection();
    // Rough guard only — the capability section must not balloon the prompt.
    expect(content.length).toBeLessThan(12000);
  });
});

describe("Capability injection — cross-provider composition (compose)", () => {
  // One model per provider family so formatSection() runs each real code path.
  const MODELS = [
    "claude-3-5-sonnet", // anthropic  -> <xml> tags
    "gpt-4o", // openai     -> ## headings
    "gemini-2.5-pro", // google
    "glm-5.3", // zhipu
    "deepseek-chat", // deepseek
    "qwen-max", // meta
  ];

  it("carries the capability content into the composed prompt for every provider", () => {
    for (const model of MODELS) {
      const engine = new InstructionEngine({ personality: {}, security: { lockedMode: true } }, {});
      const prompt = engine.compose({ model });
      expect(prompt, `compose() returned empty prompt for ${model}`).toBeTruthy();
      // The CONTENT survives provider formatting even when the title is re-tagged.
      expect(prompt, `domains layer missing from composed prompt for ${model}`).toContain(
        "What you can DO",
      );
      expect(prompt, `first domain name missing for ${model}`).toContain(manifest.domains[0].name);
      expect(prompt, `first system name missing for ${model}`).toContain(manifest.systems[0].name);
    }
  });
});
