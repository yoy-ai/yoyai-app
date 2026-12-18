/**
 * GLM-5.4 registry correction pin (2026-12-06).
 *
 * The glm-5.4 entry was added on 2026-12-01 by cloning the glm-5.3 entry. Three
 * groups of stale 5.3 values survived the clone and were re-copied by #4910:
 *   - capabilities.visionChat=false / imageIn=false (official: Video / Image / Text / File input)
 *   - apiName="glm-5.3"  -> normalizeApiModel() silently sent 5.3 on the wire for a 5.4 selection
 *   - releaseDate / preview flag
 *
 * This pin fails the moment any of those come back, for every provider that carries the model.
 */
const fs = require("fs");
const path = require("path");
const { deriveEmoji } = require(path.join(__dirname, "..", "..", "ai", "registry-schema.js"));

const REGISTRY = path.join(__dirname, "..", "..", "ai", "ai-model-registry.json");
const registry = JSON.parse(fs.readFileSync(REGISTRY, "utf8"));
const OFFICIAL_DOC = "https://docs.z.ai/guides/llm/glm-5.4";

function glm54(providerId) {
  const p = registry.providers[providerId];
  return p && p.models ? p.models["glm-5.4"] : undefined;
}

function describeEntry(name, m) {
  const caps = (m && m.capabilities) || {};
  const ui = (m && m.uiPlacement) || {};
  return (
    `${name} :: emoji=${m && m.emoji} categories=${JSON.stringify((m && m.categories) || [])} ` +
    `visionChat=${caps.visionChat} imageIn=${caps.imageIn} videoIn=${caps.videoIn} ` +
    `visionSelectable=${ui.visionSelectable} apiName=${m && "apiName" in m ? m.apiName : "(absent)"} ` +
    `riskFlags=${JSON.stringify((m && m.riskFlags) || [])} releaseDate=${m && m.releaseDate}`
  );
}

function describeAll() {
  return ["zai", "zai-coding"].map((id) => describeEntry(id, glm54(id))).join("\n");
}

describe("GLM-5.4 registry entry — vision + wire id (docs.z.ai/guides/llm/glm-5.4)", () => {
  for (const id of ["zai", "zai-coding"]) {
    it(`${id}.glm-5.4 exists and is a selectable main-chat model`, () => {
      const m = glm54(id);
      expect(m, `${id} has no glm-5.4 entry`).toBeTruthy();
      // Sibling entries omit the key entirely (not hidden); only an explicit true hides a model.
      expect(m.hidden, describeEntry(id, m)).not.toBe(true);
      expect(m.uiPlacement.mainApiSelectable).toBe(true);
      expect(m.chatRole).toBe("primary");
    });

    it(`${id}.glm-5.4 declares the official input modalities (image / video)`, () => {
      const m = glm54(id);
      expect(m.capabilities.visionChat, describeEntry(id, m)).toBe(true);
      expect(m.capabilities.imageIn).toBe(true);
      expect(m.capabilities.videoIn).toBe(true);
      expect(m.capabilities.textIn).toBe(true);
      expect(m.capabilities.toolCalling).toBe(true);
    });

    it(`${id}.glm-5.4 is selectable in the Capabilities tab vision dropdown`, () => {
      const m = glm54(id);
      expect(m.uiPlacement.visionSelectable, describeEntry(id, m)).toBe(true);
      expect(Array.isArray(m.categories)).toBe(true);
      expect(m.categories).toContain("chat");
      expect(m.categories).toContain("vision");
    });

    it(`${id}.glm-5.4 emoji is the derived eye, not the cloned lightning bolt`, () => {
      const m = glm54(id);
      expect(m.emoji, describeEntry(id, m)).toBe("\u{1F441}");
      expect(m.emoji).toBe(deriveEmoji(m));
    });

    it(`${id}.glm-5.4 sends its own id on the wire — no apiName alias to glm-5.3`, () => {
      const m = glm54(id);
      // normalizeApiModel() returns entry.apiName whenever it is a non-empty string.
      // A stale "glm-5.3" here silently downgrades every 5.4 selection (failover, auto-select, internal routing).
      expect(m.apiName === undefined || m.apiName === "glm-5.4", describeEntry(id, m)).toBe(true);
    });

    it(`${id}.glm-5.4 is GA — no preview flag, release date is GLM-5.4's own`, () => {
      const m = glm54(id);
      expect(Array.isArray(m.riskFlags), describeEntry(id, m)).toBe(true);
      expect(m.riskFlags).not.toContain("preview");
      expect(m.releaseDate, describeEntry(id, m)).toBe("2026-11-23");
      expect(m.source, describeEntry(id, m)).toContain("docs.z.ai");
    });
  }

  it("zai and zai-coding carry the same capabilities for GLM-5.4", () => {
    const a = glm54("zai");
    const b = glm54("zai-coding");
    expect(a.capabilities, describeAll()).toEqual(b.capabilities);
    expect(a.emoji, describeAll()).toBe(b.emoji);
    expect(a.categories, describeAll()).toEqual(b.categories);
  });

  it("shipped registry _meta.version and tail version are in sync", () => {
    // The tail block was left behind at v5.9.15 while _meta had moved on to 5.9.17.
    expect(registry.version, "_meta=" + registry._meta.version + " tail=" + registry.version).toBe(
      "v" + registry._meta.version,
    );
  });
});
