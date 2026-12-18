// guard-drift: behaviour-contract ai-model-registry.json — reads the registry to assert SCHEMA/cache BEHAVIOUR; no byte, hash, size or geometry assertion (guard-drift re-anchor for #5148).
import { describe, it, expect } from "vitest";
import fs from "fs";
import path from "path";
import schema from "../../ai/registry-schema.js";

// D41 — Registry 自動更新鏈
// Finding D41-F001 (P2): the locked schema v1 PUBLISH GATE has no rule preventing a
// model carrying a TERMINAL risk flag (non-existent / deprecated) from shipping as a
// VISIBLE, user-selectable model. SCHEMA.md §9 mandates "retirement => hidden:true",
// and RISK_FLAGS explicitly includes 'non-existent', yet validateRegistry() only checks
// that riskFlags is an array of known values. So a weekly cloud push can introduce a
// visible-but-DEAD model into every user's dropdown and the gate still prints PASS.
// OBSERVED on the shipped registry (HEAD a509f1dd): 4 visible models carry 'deprecated'
// with hidden !== true (openai/tts-1, openai/whisper-1, openai/sora-2, openai/sora-2-pro).

const mkModel = (o = {}) =>
  Object.assign(
    {
      label: "M",
      family: "m",
      categories: ["chat"],
      chatRole: "primary",
      uiPlacement: {
        mainApiSelectable: true,
        imageGenSelectable: false,
        videoGenSelectable: false,
        musicGenSelectable: false,
        ttsSelectable: false,
        sttSelectable: false,
        visionSelectable: false,
      },
      emoji: "\u26A1",
      costTier: "$$",
      costIn: 1,
      costOut: 2,
      costUnit: "per_1m_tokens",
      contextWindow: 200000,
      maxOutput: 8000,
      capabilities: { textIn: true },
      strengths: ["reasoning"],
      advice: { summary: "s", recommendedFor: ["x"], avoidFor: [], userHint: "y" },
      riskFlags: [],
      lastVerified: "2026-09-16",
      source: "https://example.com/",
    },
    o,
  );

const reg = (models) => ({
  _meta: { version: "t", schemaVersion: 1 },
  providers: {
    p: {
      name: "P",
      baseUrl: "https://example.com/",
      auth: "bearer",
      website: "https://example.com/",
      docsUrl: "https://example.com/",
      pricingUrl: "https://example.com/",
      models,
    },
  },
});

describe("D41 — terminal risk flags must never be user-selectable (schema v1 gate hardening)", () => {
  it("F001: normalizeModel auto-hides a model flagged non-existent (never existed => not selectable)", () => {
    const n = schema.normalizeModel("dead", mkModel({ riskFlags: ["non-existent"] }));
    expect(n.hidden).toBe(true);
    expect(n.uiPlacement.mainApiSelectable).toBe(false);
  });

  it("F001: normalizeModel auto-hides a model flagged deprecated (retired => not selectable)", () => {
    const n = schema.normalizeModel("old", mkModel({ riskFlags: ["deprecated"] }));
    expect(n.hidden).toBe(true);
  });

  it("F001: the publish gate REJECTS a registry exposing a non-existent model as visible", () => {
    const res = schema.validateRegistry(reg({ dead: mkModel({ riskFlags: ["non-existent"] }) }));
    expect(res.valid).toBe(false);
    expect(res.errors.some((e) => e.path.indexOf("hidden") !== -1 || /terminal|hidden/i.test(e.msg))).toBe(true);
  });

  it("F001: the publish gate REJECTS a registry exposing a deprecated model as visible", () => {
    const res = schema.validateRegistry(reg({ old: mkModel({ riskFlags: ["deprecated"] }) }));
    expect(res.valid).toBe(false);
  });

  it("F001: a still-operating model with only a non-terminal flag (retiring) stays selectable", () => {
    const res = schema.validateRegistry(reg({ soon: mkModel({ riskFlags: ["retiring"] }) }));
    expect(res.valid, JSON.stringify(res.errors.slice(0, 3))).toBe(true);
  });

  it("F001: the shipped registry exposes NO visible model carrying a terminal flag", () => {
    const raw = JSON.parse(fs.readFileSync(path.join(__dirname, "../../ai/ai-model-registry.json"), "utf8"));
    const bad = [];
    for (const [pid, p] of Object.entries(raw.providers || {})) {
      for (const [mid, m] of Object.entries(p.models || {})) {
        const t = (m.riskFlags || []).filter((f) => f === "non-existent" || f === "deprecated");
        if (t.length && m.hidden !== true) bad.push(pid + "/" + mid + " [" + t.join(",") + "]");
      }
    }
    expect(bad, "visible terminal-flagged models: " + bad.join(", ")).toEqual([]);
  });
});
