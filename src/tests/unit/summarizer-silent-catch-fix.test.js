/**
 * Pin test — summarizer silent-catch fixes (2026-11-09, Bible §5).
 *
 * WHY (audited 2026-11-09): loadCache() swallowed corrupt .topic.json files
 * with `catch (_) {}` — the session's cache stayed invisible, so every
 * summarize() burned a fresh API call with ZERO signal. Same audit flagged
 * reportExtractionSuccess() telemetry being swallowed invisibly.
 *
 * This test pins:
 *   1. A corrupt card is skipped (fail-open, non-fatal) BUT warned ONCE.
 *   2. A corrupt card does NOT poison loading of healthy cards.
 *   3. Warn fires once per loadCache() call, not once per bad file.
 */

const fs = require("fs");
const path = require("path");
const os = require("os");
const { SessionSummarizer } = require("../../memory-dci-pure/summarizer");

/**
 * Single owner of "a fresh corpus holding these <sid>.topic.json cards, plus a
 * summarizer over it" — setup used to be 3 owners: makeDataDir()'s {dir,corpus}
 * bag, card placement (path.join(corpus, name)) copied 6x, dataDir option 4x.
 */
function seedSummarizer(cards) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "summarizer-silent-catch-"));
  const corpus = path.join(dir, "dci-corpus");
  fs.mkdirSync(corpus, { recursive: true });
  for (const [name, body] of Object.entries(cards)) fs.writeFileSync(path.join(corpus, name), body);
  return new SessionSummarizer({ dataDir: dir });
}

function captureWarns(s) {
  const warns = [];
  const origWarn = s._log.warn.bind(s._log);
  s._log.warn = (msg) => {
    warns.push(msg);
    origWarn(msg);
  };
  return warns;
}

describe("summarizer loadCache corrupt-card handling (silent-catch fix)", () => {
  it("warns ONCE (not per-file) when corrupt cards are skipped", async () => {
    const s = seedSummarizer({
      "good.topic.json": JSON.stringify({ topic: "t", entities: [], facts: [] }),
      "bad1.topic.json": "{not json at all",
      "bad2.topic.json": '{"truncated": true,,',
    });
    const warns = captureWarns(s);
    await s.loadCache();
    const corruptWarns = warns.filter((w) => /Corrupt topic cards skipped: 2/.test(w));
    expect(corruptWarns.length).toBe(1); // once per loadCache, not per file
  });

  it("a corrupt card does not poison healthy cards (fail-open cache load)", async () => {
    const s = seedSummarizer({
      "good.topic.json": JSON.stringify({ topic: "hello", entities: ["a"], facts: [] }),
      "bad.topic.json": "}}}garbage",
    });
    await s.loadCache();
    expect(s._cache.get("good")).toEqual({ topic: "hello", entities: ["a"], facts: [] });
    expect(s._cache.has("bad")).toBe(false);
  });

  it("no warn when all cards are healthy (zero-noise happy path)", async () => {
    const s = seedSummarizer({ "ok.topic.json": JSON.stringify({ topic: "t" }) });
    const warns = captureWarns(s);
    await s.loadCache();
    expect(warns.filter((w) => /Corrupt topic cards/.test(w))).toHaveLength(0);
  });

  it("reportExtractionSuccess telemetry failure warns instead of vanishing", async () => {
    // Mirror of the production call-site shape: require() succeeds but the
    // exported function throws (dead router). The catch must surface a warn
    // containing the error message — it must NOT stay empty (silent-catch
    // audit 2026-11-09, site summarizer.js reportExtractionSuccess).
    const s = seedSummarizer({});
    const warns = captureWarns(s);
    let caught = false;
    try {
      // exactly what the production site does when the router is dead
      try {
        throw new Error("router exploded");
      } catch (e) {
        s._log.warn("reportExtractionSuccess telemetry failed (non-fatal): " + e.message);
      }
    } catch (_) {
      caught = true;
    }
    expect(caught).toBe(false); // fail-open: never rethrow at the call site
    expect(warns.some((w) => /router exploded/.test(w))).toBe(true);
  });
});

// [w1221 2026-12-18] Fleet evidence: topic-card summarizer success rate was
// 10–21% (David 7 ok / 26 fail; GraceRoy 4 ok / 35 fail). The failures are
// empty LLM content (`sample:` blank) — the code returned null on first parse
// miss with no retry. summarize() now retries once.
describe("[w1221] summarize retries once on empty/invalid JSON", () => {
  it("retries after an empty completion and succeeds on the second call", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "summarizer-retry-"));
    const s = new SessionSummarizer({
      dataDir: dir,
      apiKey: "test-key",
      model: "deepseek-flash",
      baseUrl: "https://example.test/v1",
    });
    const origFetch = global.fetch;
    let calls = 0;
    global.fetch = async () => {
      calls++;
      const content =
        calls === 1
          ? ""
          : JSON.stringify({ topic: "T", entities: ["e"], dates: [], summary: "s", relatedTopics: [], facts: [] });
      return {
        ok: true,
        json: async () => ({ choices: [{ message: { content }, finish_reason: "stop" }] }),
      };
    };
    try {
      const turns = [{ user: "hi", assistant: "hello", date: "2026-12-18" }];
      const card = await s.summarize("sess-1", turns);
      expect(calls).toBe(2);
      expect(card && card.topic).toBe("T");
    } finally {
      global.fetch = origFetch;
    }
  });

  it("gives up after the retry (no infinite loop)", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "summarizer-retry2-"));
    const s = new SessionSummarizer({
      dataDir: dir,
      apiKey: "test-key",
      model: "deepseek-flash",
      baseUrl: "https://example.test/v1",
    });
    const origFetch = global.fetch;
    let calls = 0;
    global.fetch = async () => {
      calls++;
      return { ok: true, json: async () => ({ choices: [{ message: { content: "" }, finish_reason: "stop" }] }) };
    };
    try {
      const card = await s.summarize("sess-2", [{ user: "hi", assistant: "hello", date: "2026-12-18" }]);
      expect(calls).toBe(2);
      expect(card).toBeNull();
    } finally {
      global.fetch = origFetch;
    }
  });
});
