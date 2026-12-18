/**
 * Regression tests for findRelated() relevance gate (2026-09-26).
 *
 * BEFORE: findRelated() pushed ANY session sharing >=1 entity, then sliced to 5.
 * A ubiquitous entity ("Boss", "YOY AI") matched nearly every session, so the
 * RELATED SESSIONS block pushed stale, unrelated noise to the LLM.
 *
 * AFTER: the shared rankRecords() pipeline (IDF -> coverage gate -> recency
 * decay -> floor + MMR) gates the push. These tests lock that behaviour.
 */
const os = require("os");
const path = require("path");
const fs = require("fs");
const { SessionSummarizer } = require("../../memory-dci-pure/summarizer.js");
const { rmTmpDir } = require("../helpers/tmp-dir.js");

// [P6-FINDRELATED-RELEVANCE-GATE] os.tmpdir() instead of the POSIX literal
// "/tmp/dci-test-dummy". On Windows "/tmp/..." is drive-relative, so the
// summarizer's _corpusDir resolved to C:\tmp\... outside the test sandbox and
// would leak real files the moment a case stops injecting _cache.
const DATA_DIR = fs.mkdtempSync(path.join(os.tmpdir(), "dci-test-"));
afterAll(() => {
  rmTmpDir(DATA_DIR);
});

function mkSummarizer(cards) {
  const s = new SessionSummarizer({ dataDir: DATA_DIR });
  // Inject the cache directly — bypass disk loadCache().
  s._cache = new Map(Object.entries(cards));
  s._loaded = true;
  return s;
}

describe("findRelated — relevance gate", () => {
  it("drops sessions that share only a UBIQUITOUS entity", async () => {
    const cards = {
      cur: {
        topic: "Vaucluse marble splashback install",
        entities: ["Boss", "YOY AI", "Vaucluse Residence", "Pure Marble"],
        summary: "marble splashback",
      },
    };
    // 9 old sessions share only the ubiquitous "Boss"/"YOY AI" entities.
    for (let i = 0; i < 9; i++) {
      cards["old" + i] = {
        topic: "some unrelated status update " + i,
        entities: ["Boss", "YOY AI"],
        summary: "status",
        dates: ["2026-06-01"],
      };
    }
    const s = mkSummarizer(cards);
    const out = await s.findRelated("cur", []);
    // No old session mentions a rare term -> gate kills them all.
    expect(out.map((r) => r.sessionId)).toEqual([]);
  });

  it("keeps + ranks a session sharing a RARE entity", async () => {
    const cards = {
      cur: {
        topic: "Vaucluse marble splashback install",
        entities: ["Boss", "YOY AI", "Vaucluse Residence", "Pure Marble"],
        summary: "marble splashback",
      },
    };
    for (let i = 0; i < 9; i++) {
      cards["old" + i] = {
        topic: "some unrelated status update " + i,
        entities: ["Boss", "YOY AI"],
        summary: "status",
        dates: ["2026-06-01"],
      };
    }
    cards.hit = {
      topic: "Vaucluse marble benchtop measured",
      entities: ["Boss", "Vaucluse Residence", "Pure Marble"],
      summary: "marble",
      dates: ["2026-09-20"],
    };
    const s = mkSummarizer(cards);
    const out = await s.findRelated("cur", []);
    expect(out.length).toBeGreaterThanOrEqual(1);
    expect(out[0].sessionId).toBe("hit");
    expect(out[0].sharedEntities).toContain("Vaucluse Residence");
  });

  it("excludes the current session and any excludeIds", async () => {
    const cards = {
      cur: { topic: "marble splashback", entities: ["Boss", "YOY AI", "Vaucluse Residence"], summary: "marble" },
      hit: {
        topic: "Vaucluse marble benchtop",
        entities: ["Vaucluse Residence"],
        summary: "marble",
        dates: ["2026-09-20"],
      },
      banned: {
        topic: "Vaucluse marble again",
        entities: ["Vaucluse Residence"],
        summary: "marble",
        dates: ["2026-09-21"],
      },
    };
    // 9 noise sessions so "Vaucluse Residence" stays NON-ubiquitous (3/12 = 25%).
    for (let i = 0; i < 9; i++) {
      cards["noise" + i] = {
        topic: "unrelated " + i,
        entities: ["Boss", "YOY AI"],
        summary: "status",
        dates: ["2026-06-01"],
      };
    }
    const s = mkSummarizer(cards);
    const out = await s.findRelated("cur", ["banned"]);
    const ids = out.map((r) => r.sessionId);
    expect(ids).not.toContain("cur");
    expect(ids).not.toContain("banned");
    expect(ids).toContain("hit");
  });
});
