const fs = require("fs");
const os = require("os");
const path = require("path");
const { DCIStore } = require("../../memory-dci-pure/store.js");
const { SessionSummarizer } = require("../../memory-dci-pure/summarizer.js");
const { DCIPureMemory } = require("../../memory-dci-pure/index.js");

describe("DCI memory E2E audit characterization", () => {
  let tempDir;

  beforeEach(() => {
    tempDir = fs.mkdtempSync(path.join(os.tmpdir(), "yoy-dci-audit-"));
  });

  afterEach(() => {
    fs.rmSync(tempDir, { recursive: true, force: true });
  });

  it("serializes concurrent writes with unique turn indexes", async () => {
    const store = new DCIStore(tempDir);
    await store.init();
    const indexes = [];
    store.setSemantic({
      isReady: () => true,
      embedAndStore: (_sid, _date, index) => indexes.push(index),
    });

    await Promise.all(
      Array.from({ length: 8 }, (_, i) =>
        store.saveConversation({
          sessionId: "audit-session",
          userMessage: `message ${i}`,
          aiMessage: `reply ${i}`,
        }),
      ),
    );

    const lines = fs
      .readFileSync(path.join(tempDir, "dci-corpus", "audit-session.jsonl"), "utf8")
      .split("\n")
      .filter(Boolean);
    expect(lines).toHaveLength(8);
    expect(indexes.sort((a, b) => a - b)).toEqual([0, 1, 2, 3, 4, 5, 6, 7]);
  });

  it("supports single-character multilingual exact fallback search", async () => {
    const store = new DCIStore(tempDir);
    await store.init();
    await store.saveConversation("multilingual", "我爸爸住在悉尼", "已記錄");
    const results = await store._nodeSearchAsync("爸爸", { maxResults: 5 });
    expect(results.length).toBe(1);
    expect(results[0].user).toContain("爸爸");
  });

  it("refreshes a topic card when the same session gains turns", async () => {
    const summarizer = new SessionSummarizer({ dataDir: tempDir, apiKey: "test-key" });
    let calls = 0;
    const originalFetch = global.fetch;
    global.fetch = async () => {
      calls += 1;
      return {
        ok: true,
        json: async () => ({
          choices: [
            {
              message: {
                content: JSON.stringify({
                  topic: `topic-${calls}`,
                  entities: [],
                  dates: [],
                  summary: `summary-${calls}`,
                  relatedTopics: [],
                  facts: [],
                }),
              },
            },
          ],
        }),
      };
    };
    try {
      const one = await summarizer.summarize("same-session", [{ user: "one", assistant: "a" }]);
      const two = await summarizer.summarize("same-session", [
        { user: "one", assistant: "a" },
        { user: "two", assistant: "b" },
      ]);
      expect(calls).toBe(2);
      expect(one._turnCount).toBe(1);
      expect(two._turnCount).toBe(2);
      expect(two.topic).toBe("topic-2");
    } finally {
      global.fetch = originalFetch;
    }
  });

  it("does not duplicate facts already present in canonical search output", async () => {
    const fakeFacts = [{ fact: "same fact" }];
    const memory = Object.create(DCIPureMemory.prototype);
    memory.search = async () => "📌 RELEVANT FACTS:\nsame fact\n\n[1] Session: s1";
    memory._factIndex = {
      search: () => fakeFacts,
      formatFacts: () => "same fact",
    };
    memory._store = {
      getRecent: async () => [{ session_id: "s1", date: "2026-09-20", turns: [{ user: "same fact" }] }],
    };
    memory._log = { warn: () => {} };

    const result = await memory.buildPromptMemoryPackage("same fact", { limit: 8 });
    expect(result.memoryContext.match(/same fact/g)).toHaveLength(1);
    expect(result.facts).toEqual(fakeFacts);
    expect(result.memoryContext).not.toContain("Recent Context (1 sessions)");
  });
});
