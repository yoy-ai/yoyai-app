"use strict";
/**
 * w1219-bis — the document footer must name the model that answered the turn.
 *
 * Before this fix `_modelLabel` probed `ctx.loadConfig()` for a model field that the
 * executor never exposes, so every generated document shipped
 * "AI model (see conversation)" — a provenance stamp with no provenance.
 *
 * Contract pinned here:
 *   1. setLastModelUsed(x) → getLastModelUsed() returns x (bounded to 120 chars)
 *   2. makeDocDisclaimer() picks the recorded model over cfg probes
 *   3. cfg probes still work when nothing was recorded (back-compat)
 *   4. an over-long / non-string label is sanitised, never thrown
 *
 * vitest syntax (NOT node:test) — node:test files are auto-excluded by
 * vitest.node-test-excludes.js and would silently never run.
 */

import { describe, it, expect, beforeEach } from "vitest";
import path from "node:path";
import { fileURLToPath } from "node:url";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const __dirname = path.dirname(fileURLToPath(import.meta.url));
const WT = path.resolve(__dirname, "..", "..", "..");
const ts = require(path.join(WT, "src/runtime/sdk/tool-state.js"));
const { makeDocDisclaimer } = require(path.join(WT, "src/tool-handlers/doc-disclaimer.js"));

describe("w1219-bis doc footer model label", () => {
  beforeEach(() => {
    ts.setLastModelUsed("");
  });

  it("recorder round-trips a model label", () => {
    ts.setLastModelUsed("glm-5.4");
    expect(ts.getLastModelUsed()).toBe("glm-5.4");
  });

  it("recorder sanitises non-string and bounds length", () => {
    ts.setLastModelUsed(12345);
    expect(ts.getLastModelUsed()).toBe("");
    ts.setLastModelUsed("x".repeat(500));
    expect(ts.getLastModelUsed().length).toBe(120);
  });

  it("disclaimer names the recorded model, not the placeholder", () => {
    ts.setLastModelUsed("deepseek-v4.1-flash");
    const d = makeDocDisclaimer({});
    expect(d.model).toBe("deepseek-v4.1-flash");
    expect(d.docx).toMatch(/deepseek-v4\.1-flash/);
    expect(d.docx).not.toMatch(/\(see conversation\)/);
  });

  it("falls back to cfg probes when nothing recorded", () => {
    const ctx = { loadConfig: () => ({ model: "cfg-probe-model" }) };
    const d = makeDocDisclaimer(ctx);
    expect(d.model).toBe("cfg-probe-model");
  });

  it("recorded model wins over cfg probes", () => {
    ts.setLastModelUsed("recorded-model");
    const ctx = { loadConfig: () => ({ model: "stale-cfg-model" }) };
    const d = makeDocDisclaimer(ctx);
    expect(d.model).toBe("recorded-model");
  });

  it("with no model anywhere the placeholder is honest, not fabricated", () => {
    const d = makeDocDisclaimer({});
    expect(d.model).toBe("");
    expect(d.docx).toMatch(/\(see conversation\)/);
  });

  it("recorder is exported from tool-state", () => {
    expect(typeof ts.setLastModelUsed).toBe("function");
    expect(typeof ts.getLastModelUsed).toBe("function");
  });
});
