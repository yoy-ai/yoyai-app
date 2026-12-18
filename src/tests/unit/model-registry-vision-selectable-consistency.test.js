import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";

// The registry must not declare a model as able to CHAT about vision (visionChat)
// and able to RECEIVE images (imageIn) while also declaring that it must not be
// offered in the vision picker (uiPlacement.visionSelectable = false).
//
// Why this matters: model-capability-registry.js getVisionModels() filters on
// uiPlacement.visionSelectable, and enhanced-capabilities.js gates the vision
// capability on placement.visionSelectable === true. A model that has
// visionChat+imageIn but visionSelectable=false is therefore silently dropped
// from the vision picker even though the registry itself says it supports vision.
//
// Rule: capabilities.imageIn === true && capabilities.visionChat === true
//        ==> uiPlacement.visionSelectable === true

const ROOT = path.resolve(__dirname, "../../..");
// Authoritative file: model-capability-registry.js loads
// path.join(__dirname, "ai-model-registry.json") => src/ai/ai-model-registry.json
const REGISTRY_FILES = [
  path.join(ROOT, "src/ai/ai-model-registry.json"),
  path.join(ROOT, "src/ai-model-registry.json"),
];

function offenders(file) {
  const json = JSON.parse(fs.readFileSync(file, "utf8"));
  const out = [];
  for (const [provider, pv] of Object.entries(json.providers || {})) {
    for (const [id, model] of Object.entries(pv.models || {})) {
      const cap = model.capabilities || {};
      const ui = model.uiPlacement || {};
      if (cap.imageIn === true && cap.visionChat === true && ui.visionSelectable !== true) {
        out.push(`${provider}/${id} (visionChat=true, imageIn=true, visionSelectable=${ui.visionSelectable})`);
      }
    }
  }
  return out;
}

// A7 — the visionChat invariant WITHOUT the imageIn precondition.
//
// The A6 rule above requires capabilities.imageIn === true, so a model that
// declares visionChat=true but simply omits the imageIn field is invisible to it.
// scripts/validate-registry.js does have the broader rule, but only emits a WARN,
// so it never blocks a merge.
//
// Why this matters at runtime: src/runtime/sdk/model-supports-vision.js does
//
//     if (lookupId && hasCapability(lookupId, "visionChat")) return true;
//
// so ANY model carrying visionChat:true is reported as vision-capable and the app
// will offer / attempt image input on it. A text-only model that falsely carries
// visionChat:true therefore produces a runtime that claims image support it does
// not have — the user attaches an image and the provider request fails.
//
// Rule: capabilities.visionChat === true ==> uiPlacement.visionSelectable === true
function visionChatOffenders(file) {
  const json = JSON.parse(fs.readFileSync(file, "utf8"));
  const out = [];
  for (const [provider, pv] of Object.entries(json.providers || {})) {
    for (const [id, model] of Object.entries(pv.models || {})) {
      const cap = model.capabilities || {};
      const ui = model.uiPlacement || {};
      if (cap.visionChat === true && ui.visionSelectable !== true) {
        out.push(
          `${provider}/${id} (visionChat=true, imageIn=${cap.imageIn}, visionSelectable=${ui.visionSelectable})`,
        );
      }
    }
  }
  return out;
}

describe("model registry: vision capability must agree with visionSelectable", () => {
  for (const file of REGISTRY_FILES) {
    it(`${path.basename(path.dirname(file))}/${path.basename(file)}: visionChat+imageIn models are selectable for vision`, () => {
      const bad = offenders(file);
      expect(
        bad,
        `${bad.length} model(s) declare vision chat + image input but are hidden from the vision picker:\n` +
          bad.join("\n"),
      ).toEqual([]);
    });
  }
});

describe("model registry: visionChat must never exceed what the model can actually do", () => {
  for (const file of REGISTRY_FILES) {
    it(`${path.basename(path.dirname(file))}/${path.basename(file)}: no model claims visionChat while hidden from the vision picker`, () => {
      const bad = visionChatOffenders(file);
      expect(
        bad,
        `${bad.length} model(s) declare capabilities.visionChat=true but uiPlacement.visionSelectable!==true. ` +
          `model-supports-vision.js returns true for any visionChat model, so these are reported as ` +
          `vision-capable at runtime:\n` +
          bad.join("\n"),
      ).toEqual([]);
    });
  }
});
