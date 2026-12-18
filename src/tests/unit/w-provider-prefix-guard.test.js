"use strict";
/**
 * [W-PREFIX-GUARD 2026-10-24] Grace incident regression test.
 * apiKeys[].model written as the provider-QUALIFIED name
 * ("zai-coding/glm-5.3-flash") reached the z.ai API verbatim →
 * "Unknown Model, please check the model code" → every turn cascade-failed
 * to deepseek even though the keys were perfectly healthy.
 *
 * Guard: selectModel strips `<provider>/` and self-heals the entry.
 */
const path = require("path");
const providers = require(path.resolve(__dirname, "../../runtime/sdk/providers.js"));

function mkConfig(model) {
  return {
    apiKeys: [{ provider: "zai-coding", key: "32hexfake.secretfake", model }],
    routing: { task1: "auto" },
  };
}

test("PG1: prefixed model is stripped → API receives bare glm-5.3-flash", () => {
  const cfg = mkConfig("zai-coding/glm-5.3-flash");
  const sel = providers.selectModel(cfg, "hello");
  expect(sel).toBeTruthy();
  expect(sel.modelName || sel.label || "").not.toMatch(/^zai-coding\//);
  // the in-memory entry is self-healed so cascade retries use the bare id too
  expect(cfg.apiKeys[0].model).toBe("glm-5.3-flash");
});

test("PG2: bare model passes through untouched (Brian/David live format)", () => {
  const cfg = mkConfig("glm-5.3-flash");
  const before = cfg.apiKeys[0].model;
  providers.selectModel(cfg, "hello");
  expect(cfg.apiKeys[0].model).toBe(before);
});

test("PG3: prefix of a DIFFERENT provider is not stripped (zai/ prefix stays honest)", () => {
  const cfg = mkConfig("zai/glm-5.3"); // wrong-provider prefix — leave to normalizeApiModel
  providers.selectModel(cfg, "hello");
  // not stripped by the guard (only own-provider prefixes are)
  expect(cfg.apiKeys[0].model).toBe("zai/glm-5.3");
});
