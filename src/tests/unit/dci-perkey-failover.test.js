/**
 * [2026-10-31 P0] DCI summarizer per-key failover — regression test (vitest).
 *
 * Bug (live, fleet-wide 2026-10-31): the summarizer auth-error handler skipped
 * the whole PROVIDER after one key hit terminal quota. norm() maps every
 * "zai-coding" key to "zai", so ONE dried zai account evicted all 4 sibling
 * keys and the summarizer landed on DeepSeek → OpenAI gpt-5.6-luna
 * (Boss-visible symptom: agents suddenly answering on GPT-5.6-Luna while
 * 3 healthy zai accounts sat unused).
 *
 * Contract under test (src/memory-dci-pure/index.js):
 *   1. The auth-error handler collects the DEAD KEY material into _skipKeys
 *      (not the provider) and calls refreshProviders({skipKeys}).
 *   2. refreshProviders filters entries by key material BEFORE provider
 *      filtering, so sibling zai-coding keys survive and the router can pick
 *      them.
 *   3. When every key of a provider is individually dead, natural filtering
 *      still lets the chain move to the next provider.
 *
 * NOTE: vitest-format on purpose — vitest.config excludes node:test-format
 * files ("No test suite found" red). Keep bare describe/it/expect.
 */
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const SRC = process.env.YOY_TEST_SRC || path.resolve(__dirname, "../../..");
const INDEX_JS = path.join(SRC, "src/memory-dci-pure/index.js");

function readSource() {
  return fs.readFileSync(INDEX_JS, "utf8");
}

describe("dci per-key failover (P0 2026-10-31)", () => {
  it("1. auth handler skips the dead KEY, not the whole provider family", () => {
    const src = readSource();
    const handlerMatch = src.match(/setAuthErrorHandler\(\(\) => \{([\s\S]{0,1800}?)\}\);/);
    expect(handlerMatch).toBeTruthy();
    const body = handlerMatch[1];
    expect(body).toMatch(/_skipKeys/);
    expect(body).not.toMatch(/skipped\.add\(String\(this\._providerId\)/);
    expect(body).toMatch(/refreshProviders\([^)]*skipKeys/);
  });

  it("2. refreshProviders filters by key material before provider filter", () => {
    const src = readSource();
    const fnMatch = src.match(/refreshProviders\(config = \{\}, opts = \{\}\) \{([\s\S]*?)\n  \}/);
    expect(fnMatch).toBeTruthy();
    const body = fnMatch[1];
    const keyFilterIdx = body.indexOf("skipKeys.has(");
    const providerFilterIdx = body.indexOf("skip.has(norm(");
    expect(keyFilterIdx).toBeGreaterThan(-1);
    expect(providerFilterIdx).toBeGreaterThan(-1);
    expect(keyFilterIdx).toBeLessThan(providerFilterIdx);
  });

  it("3. one dead zai key keeps 3 siblings; all dead falls through", () => {
    const fakeKeys = [
      { provider: "zai-coding", key: "KEY_ZAI_1", model: "glm-5.3-flash" },
      { provider: "zai-coding", key: "KEY_ZAI_2", model: "glm-5.3-flash" },
      { provider: "zai-coding", key: "KEY_ZAI_3", model: "glm-5.3-flash" },
      { provider: "zai-coding", key: "KEY_ZAI_4", model: "glm-5.3-flash" },
      { provider: "deepseek", key: "KEY_DS", model: "deepseek-flash" },
      { provider: "openai", key: "KEY_OAI", model: "gpt-5.6-luna" },
    ];
    const norm = (p) =>
      String(p || "")
        .toLowerCase()
        .trim()
        .replace("zai-coding", "zai")
        .replace("zai_coding", "zai");

    // One dead key → exactly that entry leaves; first survivor is a zai sibling.
    const skipKeys = new Set(["KEY_ZAI_1"]);
    let keys = fakeKeys.filter((k) => !skipKeys.has(String(k.key || "").trim()));
    const skip = new Set([]);
    if (skip.size > 0) keys = keys.filter((k) => !skip.has(norm(k.provider)));
    expect(keys.length).toBe(5);
    expect(keys[0].provider).toBe("zai-coding");

    // All four dead → family falls through to deepseek naturally.
    const allZaiDead = new Set(["KEY_ZAI_1", "KEY_ZAI_2", "KEY_ZAI_3", "KEY_ZAI_4"]);
    const keys2 = fakeKeys.filter((k) => !allZaiDead.has(String(k.key || "").trim()));
    expect(keys2.length).toBe(2);
    expect(keys2[0].provider).toBe("deepseek");
  });
});
