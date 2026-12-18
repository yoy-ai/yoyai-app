import { describe, it, expect } from "vitest";
const fs = require("fs");
const path = require("path");

/**
 * [2026-11-19] QA-verified-on-fresh-install fixes:
 * Q1 — pasting an id.secret key (z.ai / z.ai-coding / Zhipu all share the shape)
 *      force-switched the provider dropdown and hijacked explicit choices to the
 *      wrong endpoint (open.bigmodel.cn) — dead key + "token invalid" spam.
 * Q2 — zhipu/zai-cn badge had no ping case: _pingGeneric "assume OK" rendered a
 *      fake "Quota unknown · 1ms" forever (same class as the #789 fake-green).
 */

const PING = path.join(__dirname, "../../runtime/sdk/api-health-monitor-ping-family.js");
const KEYS = path.join(__dirname, "../../renderer/js/api-keys.js");
const pingSrc = fs.readFileSync(PING, "utf8");
const keysSrc = fs.readFileSync(KEYS, "utf8");

describe("w1119-zai-provider-hijack", () => {
  it("Q1 G1: detect no longer force-switches — empty-dropdown guard + ambiguous-shape hint present", () => {
    expect(keysSrc).toContain('const isAmbiguousZhipuShape = hit.provider === "zhipu";');
    expect(keysSrc).toContain("const dropdownEmpty = !sel || !sel.value;");
    // the old force-switch shape must be gone
    expect(keysSrc).not.toMatch(/if \(sel && sel\.value !== hit\.provider\) \{\s*sel\.value = hit\.provider;/);
  });

  it("Q1 G2: ambiguous zhipu shape explains the three endpoints instead of choosing one", () => {
    expect(keysSrc).toContain("Z.AI (Coding Plan), Z.AI (Balance), or Zhipu BigModel");
  });

  it("Q2 G3: zhipu + zai-cn route to a REAL probe on the BigModel endpoint (no _pingGeneric fallthrough)", () => {
    const m = pingSrc.match(/case "zhipu":\s*\n\s*case "zai-cn": \{[\s\S]*?open\.bigmodel\.cn[\s\S]*?\/models/);
    expect(m, "zhipu/zai-cn case must probe open.bigmodel.cn/api/paas/v4/models").toBeTruthy();
  });

  it("Q2 G4: zai/zai-coding real probe intact (regression guard)", () => {
    expect(pingSrc).toContain("async function _pingZAI");
    expect(pingSrc).toContain("api.z.ai/api/coding/paas/v4/");
  });
});
