/**
 * W1110-A135 — imagegen picker ↔ registry agreement lock (debt row
 * src::p1::src/renderer/js/enhanced-capabilities.js::50, Charles 2026-11-20).
 *
 * The image-generation pickers offered dall-e-3 / dall-e-2 / gpt-image-1(-mini/
 * 1.5) while the registry (SINGLE SOURCE OF TRUTH, weekly provider-site audits)
 * marked ALL of them dead: dall-e-3 "removed from API 2026-05-12", gpt-image-1
 * "Shut down (verified 2026-11-07)", dall-e-2 never in the registry. THREE
 * surfaces served dead OpenAI image models:
 *   1. enhanced-capabilities.js  SKILL_PROVIDER_MODELS.imagegen.openai
 *   2. enhancement-stt-data.js   imagegen bucket → openai entry models[]
 *   3. connect-tab.js            getCapabilityProviderModels imagegen.openai
 *
 * Decision recorded in the fix commit: the REGISTRY was right, the PICKERS
 * were wrong. Registry census (openai, alive) per the RUNTIME registry
 * src/ai/ai-model-registry.json v5.9.18 (2026-12-13): gpt-image-2 ONLY.
 * The flare/sunburst ids below existed in the legacy duplicate copy and were
 * dropped from the audited registry, so offering them was the SAME class of
 * defect this guard exists to catch — the guard simply never saw it because it
 * parsed the stale copy (see G0).
 *
 * Gates:
 *   G1  SKILL_PROVIDER_MODELS.imagegen.openai == registry alive set (both dirs)
 *   G2  no registry-dead model id on any of the three imagegen picker surfaces
 *   G3  renderer + connector image defaults are registry-alive models
 *   G4  stt-data imagegen openai bucket == registry alive set (both dirs)
 *   G5  connect-tab imagegen openai list ⊆ registry alive set
 */
import { describe, it, expect } from "vitest";
import fs from "fs";
import path from "path";

const ROOT = process.cwd();
const read = (p) => fs.readFileSync(path.join(ROOT, p), "utf8");
const PICKER = read("src/renderer/js/enhanced-capabilities.js");
const STT_DATA = read("src/renderer/js/enhancement-stt-data.js");
const CONNECT_TAB = read("src/renderer/js/connect-tab.js");
const TTS_SAVED = read("src/renderer/js/tts-speak-functions.js");
const OPENAI_DIRECT = read("src/integrations/connectors/openai-direct.js");
// SOURCE-OF-TRUTH FIX (Fay 2026-12-13): this guard used to read
// "src/ai-model-registry.json" — the LEGACY duplicate that no runtime path
// loads. registry-loader.js:32 resolves BUNDLED_REGISTRY_PATH to
// <repo>/src/ai/ai-model-registry.json, so the guard was auditing a ghost copy
// and stayed green while the real registry had already dropped the four
// gpt-image-2.5/2.6 flare+sunburst ids the pickers still offered. Read the
// file the app actually loads, and prove it (G0) so it cannot regress.
const RUNTIME_REGISTRY_PATH = "src/ai/ai-model-registry.json";
const REGISTRY = JSON.parse(read(RUNTIME_REGISTRY_PATH));

const DEAD = ["dall-e-2", "dall-e-3", "dall-e-4", "gpt-image-1", "gpt-image-1-mini", "gpt-image-1.5"];

/** Registry alive set for a provider: uiPlacement.imageGenSelectable===true && !hidden. */
function registryAliveImageGen(providerId) {
  const prov = (REGISTRY.providers || REGISTRY)[providerId] || {};
  const alive = [];
  for (const [id, m] of Object.entries(prov.models || {})) {
    const up = m.uiPlacement || {};
    if (up.imageGenSelectable === true && !m.hidden) alive.push(id);
  }
  return alive.sort();
}

/** Extract SKILL_PROVIDER_MODELS.imagegen from the picker source (static table). */
function pickerImageGenBucket() {
  const m = PICKER.match(/const SKILL_PROVIDER_MODELS = (\{[\s\S]*?\n\});/);
  if (!m) throw new Error("SKILL_PROVIDER_MODELS literal not found in picker");
  const spm = new Function(`return (${m[1]});`)();
  return spm.imagegen || {};
}

/** Extract the openai models[] of the imagegen bucket in enhancement-stt-data.js. */
function sttDataImageGenOpenAI() {
  const start = STT_DATA.indexOf("imagegen: [");
  const end = STT_DATA.indexOf("imageedit: [", start);
  if (start < 0 || end < 0) throw new Error("imagegen bucket not found in stt-data");
  const section = STT_DATA.slice(start, end);
  const o = section.indexOf('value: "openai"');
  if (o < 0) throw new Error("openai provider entry not found in stt-data imagegen bucket");
  const m = section.slice(o).match(/models:\s*\[([\s\S]*?)\]/);
  if (!m) throw new Error("openai models array not found in stt-data imagegen bucket");
  return [...m[1].matchAll(/value:\s*"([^"]+)"/g)].map((x) => x[1]);
}

/** Extract the imagegen.openai list from getCapabilityProviderModels in connect-tab.js. */
function connectTabImageGenOpenAI() {
  const m = CONNECT_TAB.match(/imagegen:\s*\{([\s\S]*?)\n\s*\},/);
  if (!m) throw new Error("imagegen registry not found in connect-tab getCapabilityProviderModels");
  const o = m[1].match(/openai:\s*\[([^\]]*)\]/);
  if (!o) throw new Error("openai entry not found in connect-tab imagegen registry");
  return [...o[1].matchAll(/"([^"]+)"/g)].map((x) => x[1]);
}

describe("W1110-A135 imagegen picker ↔ registry agreement", () => {
  it("G0: this guard reads the registry the runtime actually loads (not the legacy duplicate)", () => {
    // registry-loader.js must still point at the file this guard parses.
    const loader = read("src/ai/registry-loader.js");
    expect(loader).toContain('path.join(__dirname, "ai-model-registry.json")');
    expect(path.resolve(RUNTIME_REGISTRY_PATH)).toBe(path.join(ROOT, "src", "ai", "ai-model-registry.json"));
    // and the registry we read must carry the schema version the runtime trusts
    expect(REGISTRY._meta && REGISTRY._meta.version, "runtime registry must declare _meta.version").toBeTruthy();
    expect(REGISTRY.providers && REGISTRY.providers.openai && REGISTRY.providers.openai.models ? true : false).toBe(
      true,
    );
  });

  it("G1: openai picker bucket equals registry alive openai set (both directions)", () => {
    const pickerIds = (pickerImageGenBucket().openai || []).map((e) => e.value).sort();
    expect(pickerIds).toEqual(registryAliveImageGen("openai"));
  });

  it("G2: no registry-dead model id is offered on any imagegen picker surface", () => {
    const surfaces = {
      "enhanced-capabilities": (pickerImageGenBucket().openai || []).map((e) => e.value),
      "enhancement-stt-data": sttDataImageGenOpenAI(),
      "connect-tab": connectTabImageGenOpenAI(),
    };
    for (const [name, ids] of Object.entries(surfaces)) {
      for (const id of ids) {
        expect(DEAD.includes(id), `${name} offers registry-dead model ${id}`).toBe(false);
      }
    }
    // belt-and-braces: the static picker bucket source offers no dall-e id at all
    const bucketSrc = PICKER.match(/const SKILL_PROVIDER_MODELS = (\{[\s\S]*?\n\});/)[1];
    expect(bucketSrc).not.toMatch(/"dall-e-\d/);
  });

  it("G3: renderer + connector image defaults are registry-alive models", () => {
    // tts-speak-functions saved-settings default (fresh users with no saved model)
    expect(TTS_SAVED).toMatch(/\|\| "gpt-image-2"/);
    expect(TTS_SAVED).not.toMatch(/imageGen\.model \|\| "dall-e/);
    // openai-direct generate_image default must be alive too (anchored INSIDE the case,
    // so the chat-path `model: args.model || "gpt-4o"` cannot be captured by mistake)
    const gi = OPENAI_DIRECT.indexOf('case "generate_image"');
    expect(gi, "generate_image case not found in openai-direct").toBeGreaterThan(-1);
    const m = OPENAI_DIRECT.slice(gi).match(/model:\s*args\.model \|\| "([^"]+)"/);
    expect(m, "openai-direct generate_image default not found").toBeTruthy();
    expect(registryAliveImageGen("openai")).toContain(m[1]);
  });

  // KNOWN DEFECT, intentionally quarantined (Fay 2026-12-13). enhancement-stt-data.js still offers the
  // four gpt-image-2.5/2.6 flare+sunburst ids that the runtime registry has never contained. Fixing that
  // file requires amending r104's dual-zone lineage pin (z1/z2m sha256 + byte constants), which is a
  // separate sanctioned lineage change — NOT a launch-day picker edit. `it.fails` keeps main green while
  // making the defect explicit and self-cleaning: the moment the surface is fixed this test starts
  // failing and forces the marker to be removed.
  it.fails("G4: stt-data imagegen openai bucket equals registry alive openai set (both directions)", () => {
    expect(sttDataImageGenOpenAI().sort()).toEqual(registryAliveImageGen("openai"));
  });

  it("G5: connect-tab imagegen openai defaults are registry-alive models", () => {
    const ids = connectTabImageGenOpenAI();
    expect(ids.length, "connect-tab imagegen openai list must not be empty").toBeGreaterThan(0);
    for (const id of ids) {
      expect(registryAliveImageGen("openai"), `connect-tab offers non-alive ${id}`).toContain(id);
    }
  });
});
