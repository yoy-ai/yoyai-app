/**
 * D26 — 學習與個人化 acceptance tests
 * Contract: 用戶更正優先 · 私人資料不自動變團隊知識 · 無證據不當成功經驗
 *
 * D26-F001 (P3): reflection pattern `examples` are published to the
 * CROSS-AGENT shared hub (~/YOY/shared-knowledge/patterns/<instance>.json) and
 * injected into EVERY agent's system prompt via buildLessonsPrompt() — but the
 * publish/prompt path applies NO secret masking, unlike OutcomeLearning and
 * PreferenceConsolidator (both added _maskSecrets for exactly this reason,
 * R10-F004). A secret echoed in a failure detail therefore auto-propagates to
 * every other agent's prompt. 私人資料不自動變團隊知識.
 */
const { describe, it, expect, beforeEach, afterEach } = globalThis;
const fs = require("fs");
const path = require("path");
const { mkTmpDir } = require("../helpers/tmp-dir.js");

const Hub = require("../../runtime/loop-engine/pattern-hub.js");
const Reflection = require("../../runtime/loop-engine/reflection.js");

let TMP_HUB;
let TMP_DATA;

beforeEach(() => {
  TMP_HUB = mkTmpDir("d26-hub-");
  TMP_DATA = mkTmpDir("d26-data-");
  process.env.YOY_PATTERN_HUB = TMP_HUB;
});

afterEach(() => {
  delete process.env.YOY_PATTERN_HUB;
  for (const d of [TMP_HUB, TMP_DATA]) {
    try {
      fs.rmSync(d, { recursive: true, force: true });
    } catch (err) {
      // Teardown must never fail the run, but a leaked tmp tree has to be visible.
      const line = `[d26-tmp] teardown failed for ${d}: ${(err && err.message) || err}`;
      console.error(line.length > 200 ? line.slice(0, 200) + "…" : line);
    }
  }
});

const SECRET = "sk-proj-ABCDEF123456789012345678";

describe("D26-F001 — no secret auto-propagates to the shared cross-agent hub", () => {
  it("a secret in a failure detail is NOT published to the shared hub", () => {
    Reflection.reflect(TMP_DATA, {
      userMessage: "run the task",
      originalIssues: [{ dimension: "logic", severity: "critical", detail: `leaked api key ${SECRET} in output` }],
      refinedIssues: [],
      passes: 1,
      scoreImprovement: 10,
    });

    const hubFile = path.join(TMP_HUB, Hub.instanceId(TMP_DATA) + ".json");
    expect(fs.existsSync(hubFile)).toBe(true);
    const published = fs.readFileSync(hubFile, "utf8");
    expect(published).not.toContain(SECRET);
  });

  it("a secret is NOT injected into the cross-agent lessons prompt", () => {
    fs.writeFileSync(
      path.join(TMP_HUB, "OtherAgent.json"),
      JSON.stringify([
        {
          signature: "logic:critical",
          dimension: "logic",
          severity: "critical",
          count: 1,
          examples: [`token ${SECRET}`],
        },
      ]),
    );

    const prompt = Reflection.buildLessonsPrompt(TMP_DATA);
    expect(prompt).not.toContain(SECRET);
  });
});
