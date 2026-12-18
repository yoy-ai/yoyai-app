/**
 * Pin test — fact provenance single owner (DEBT 4.5, 2026-11-15).
 *
 * WHY (measured 2026-11-15 by direct census):
 *   per-fact sessionId persisted : 0 / 5938   (0%)   [all corpora, 412 files]
 *   root-level sessionId         : 412 / 412  (100%)
 *   FactIndex.load()             : 3897/3897  (100%)  <- derived from FILENAME
 *   summarizer.getFacts()        : 0/3897     (  0%)  <- no stamping at all
 *                                  [DavidParker corpus, 268 files]
 *
 * Same fact, two answers, no owner: formatFacts() dropped its 〔src: …〕
 * traceback through the getFacts door and recall_original had no session to
 * point at. These tests pin that ONE owner now answers for both readers, and
 * that the PERSISTED root sessionId wins over the filename.
 */

const fs = require("fs");
const path = require("path");
const os = require("os");
const { FactIndex } = require("../../memory-dci-pure/fact-extractor");
const { SessionSummarizer } = require("../../memory-dci-pure/summarizer");
const { resolveSessionId, stampSessionId, withProvenance } = require("../../memory-dci-pure/fact-provenance");
// [T2-O 2026-11-15] Turn identity lives in the SAME owner module as session
// identity — that is the point: one module answers both provenance questions.
const { resolveTurnId, stampTurnId } = require("../../memory-dci-pure/fact-provenance");

function makeCorpus() {
  return fs.mkdtempSync(path.join(os.tmpdir(), "fact-provenance-"));
}

function writeFacts(dir, name, payload) {
  fs.writeFileSync(path.join(dir, name), JSON.stringify(payload, null, 2));
}

describe("fact provenance — single owner (DEBT 4.5)", () => {
  it("resolveSessionId prefers the PERSISTED root sessionId over the filename", () => {
    // A renamed/copied file must not re-attribute its facts to the new name.
    expect(resolveSessionId({ sessionId: "telegram-2026-10-16" }, "desktop-2026-09-25.facts.json")).toBe(
      "telegram-2026-10-16",
    );
  });

  it("resolveSessionId falls back to the filename for legacy payloads with no root field", () => {
    expect(resolveSessionId({ facts: [] }, "desktop-2026-09-25.facts.json")).toBe("desktop-2026-09-25");
    expect(resolveSessionId({ facts: [] }, "desktop-2026-09-25")).toBe("desktop-2026-09-25");
    expect(resolveSessionId(null, "")).toBe(null);
  });

  it("stampSessionId is additive and idempotent — never clobbers a known origin", () => {
    const facts = [{ subject: "a" }, { subject: "b", sessionId: "already-known" }];
    stampSessionId(facts, "sess-1");
    expect(facts[0].sessionId).toBe("sess-1");
    expect(facts[1].sessionId).toBe("already-known");
    stampSessionId(facts, "sess-2"); // second pass must not rewrite
    expect(facts[0].sessionId).toBe("sess-1");
    // null sessionId is a no-op, and non-array input is safe
    expect(stampSessionId([{ subject: "c" }], null)[0].sessionId).toBeUndefined();
    expect(stampSessionId(null, "x")).toEqual([]);
  });

  it("withProvenance stamps every fact from a payload", () => {
    const out = withProvenance({ sessionId: "s-9", facts: [{ subject: "x" }, { subject: "y" }] }, "ignored.facts.json");
    expect(out.sessionId).toBe("s-9");
    expect(out.facts.every((f) => f.sessionId === "s-9")).toBe(true);
  });

  it("READER A (FactIndex.load) and READER B (summarizer.getFacts) agree on provenance", async () => {
    const dir = makeCorpus();
    // Legacy shape: root sessionId is the only provenance, facts carry none.
    writeFacts(dir, "desktop-2026-11-07.facts.json", {
      sessionId: "desktop-2026-11-07",
      sessionDate: "2026-11-07",
      facts: [
        { subject: "Boss", predicate: "likes", object: "coffee", category: "preference", date: "2026-11-07" },
        { subject: "Boss", predicate: "lives_in", object: "Sydney", category: "fact", date: "2026-11-07" },
      ],
    });

    const fi = new FactIndex(dir);
    fi._corpusDir = dir;
    fi._log = { warn: () => {}, info: () => {} };
    await fi.load();
    const loadFacts = fi._facts;
    expect(loadFacts.length).toBe(2);
    expect(loadFacts.every((f) => f.sessionId === "desktop-2026-11-07")).toBe(true);

    const s = new SessionSummarizer(dir);
    s._corpusDir = dir;
    s._log = { warn: () => {}, info: () => {}, debug: () => {} };
    const got = await s.getFacts("desktop-2026-11-07");
    expect(got.length).toBe(2);
    // THE REGRESSION: this used to be [] -> 0% traceable, so formatFacts()
    // emitted no 〔src: …〕 and recall_original could not reach the origin.
    expect(got.every((f) => f.sessionId === "desktop-2026-11-07")).toBe(true);
    expect(fi.formatFacts(got)).toContain("〔src: desktop-2026-11-07〕");
  });

  it("both readers use the persisted id when the FILE NAME disagrees (copy/rename safety)", async () => {
    const dir = makeCorpus();
    writeFacts(dir, "renamed-copy-2026-01-01.facts.json", {
      sessionId: "telegram-2026-10-16",
      facts: [{ subject: "Boss", predicate: "said", object: "ship it", category: "decision" }],
    });

    const fi = new FactIndex(dir);
    fi._corpusDir = dir;
    fi._log = { warn: () => {}, info: () => {} };
    await fi.load();
    expect(fi._facts[0].sessionId).toBe("telegram-2026-10-16");

    const s = new SessionSummarizer(dir);
    s._corpusDir = dir;
    s._log = { warn: () => {}, info: () => {}, debug: () => {} };
    const got = await s.getFacts("renamed-copy-2026-01-01");
    expect(got[0].sessionId).toBe("telegram-2026-10-16");
  });

  it("WRITE PATH stamps per fact on disk, so provenance survives re-serialisation", async () => {
    const dir = makeCorpus();
    const s = new SessionSummarizer(dir);
    s._corpusDir = dir;
    s._log = { warn: () => {}, info: () => {}, debug: () => {} };

    // Two anonymous facts, as the extractor hands them over.
    const facts = [
      { subject: "Boss", predicate: "wants", object: "ship it" },
      { subject: "YOY", predicate: "did", object: "merge" },
    ];
    await s._saveFacts("desktop-2026-11-15", facts);

    const onDisk = JSON.parse(fs.readFileSync(path.join(dir, "desktop-2026-11-15.facts.json"), "utf8"));
    // Root field was already there before this fix — that alone lost provenance
    // the moment a payload was split or copied.
    expect(onDisk.sessionId).toBe("desktop-2026-11-15");
    for (const f of onDisk.facts) {
      expect(f.sessionId).toBe("desktop-2026-11-15");
    }

    // And a reader that only holds the facts array (no root envelope) can still
    // answer "where did this come from?" without the filename.
    expect(stampSessionId(onDisk.facts, null).every((f) => f.sessionId)).toBe(true);
  });
  it("SECOND CORPUS (Brian shape, 143 files / 2030 facts): read path reaches 100% when ONLY the root id exists", async () => {
    // WHY THIS EXISTS (DEBT T2-D follow-up, censused 2026-11-15):
    // The published 100% read-coverage figure was measured on DavidParker's own
    // corpus. Brian's corpus was censused with the same method:
    //   files: 143   root-level sessionId: 143/143 (100%)
    //   facts-with-sessionId BEFORE (on disk) :    0 / 2030  (  0.00%)
    //   facts-with-sessionId AFTER  (read path): 2030 / 2030  (100.00%)
    // No gap was exposed, so the claim held. This test pins the invariant at
    // CORPUS scale instead of the single-payload case above: one file whose
    // identity is unusable would silently drag a whole corpus below 100%.
    const dir = makeCorpus();
    const FILES = 12;
    const PER_FILE = 5;
    const ids = [];
    let total = 0;
    for (let i = 0; i < FILES; i++) {
      const sessionId = `telegram-2026-08-${String(i + 1).padStart(2, "0")}`;
      ids.push(sessionId);
      const facts = [];
      for (let j = 0; j < PER_FILE; j++) {
        // Legacy shape: facts carry NO provenance of their own.
        facts.push({ subject: "Boss", predicate: "said", object: `thing-${i}-${j}`, category: "fact" });
      }
      writeFacts(dir, `${sessionId}.facts.json`, { sessionId, sessionDate: sessionId.slice(-10), facts });
      total += facts.length;
    }

    // BEFORE — measure, do not assume: nothing on disk has a per-fact id.
    let before = 0;
    for (const name of fs.readdirSync(dir)) {
      const payload = JSON.parse(fs.readFileSync(path.join(dir, name), "utf8"));
      for (const fact of payload.facts) if (fact.sessionId) before += 1;
    }
    expect(before).toBe(0);

    // AFTER, reader A — FactIndex.load() derives identity for every fact.
    const fi = new FactIndex(dir);
    fi._corpusDir = dir;
    fi._log = { warn: () => {}, info: () => {} };
    await fi.load();
    expect(fi._facts.length).toBe(total);
    expect(fi._facts.every((f) => typeof f.sessionId === "string" && f.sessionId.length > 0)).toBe(true);

    // AFTER, reader B — the summarizer door must agree, file by file.
    const s = new SessionSummarizer(dir);
    s._corpusDir = dir;
    s._log = { warn: () => {}, info: () => {}, debug: () => {} };
    let stamped = 0;
    for (const sessionId of ids) {
      const got = await s.getFacts(sessionId);
      expect(got.length).toBe(PER_FILE);
      expect(got.every((f) => f.sessionId === sessionId)).toBe(true);
      stamped += got.length;
    }
    expect(stamped).toBe(total); // 100% of the second corpus, through both doors
  });
});

/**
 * T2-O — turn-level provenance (2026-11-15).
 *
 * T2-D answered "which session?"; this pins "which TURN inside that session?".
 * WHY (measured 2026-11-15 on a production-shaped payload):
 *   facts carrying a turn id through addFacts : 0 / 1  (0.0%)
 *   facts carrying sessionId                  : 1 / 1  (100%, T2-D unbroken)
 * and the dedup path dropped the restatement's turn entirely, so a fact said
 * on two lines cited only the first one forever.
 *
 * The invariant that matters: ABSENT IS UNKNOWN. No code path may invent a
 * turn id ("turn 0", "") — a wrong citation is worse than no citation, and
 * facts already on disk must keep loading as unknown rather than mis-turned.
 */
describe("fact provenance — turn identity, one owner (T2-O)", () => {
  it("resolveTurnId accepts the corpus spelling, the object spelling, and returns null when unknown", () => {
    expect(resolveTurnId({ dia_id: "D24:8" })).toBe("D24:8");
    expect(resolveTurnId({ dia_id: "  D1:1  " })).toBe("D1:1"); // trimmed
    expect(resolveTurnId({ turnId: "t-7" })).toBe("t-7");
    expect(resolveTurnId({ dia_id: 12 })).toBe("12");
    // absent stays absent — never "0", never ""
    expect(resolveTurnId({})).toBe(null);
    expect(resolveTurnId({ dia_id: "" })).toBe(null);
    expect(resolveTurnId({ dia_id: "   " })).toBe(null);
    expect(resolveTurnId({ dia_id: null })).toBe(null);
    expect(resolveTurnId(null)).toBe(null);
  });

  it("stampTurnId is additive and idempotent — never clobbers a known turn, never invents one", () => {
    const facts = [{ subject: "a" }, { subject: "b", dia_id: "D1:1" }];
    stampTurnId(facts, "D2:2");
    expect(facts[0].dia_id).toBe("D2:2");
    expect(facts[1].dia_id).toBe("D1:1"); // known turn preserved
    stampTurnId(facts, "D3:3"); // second pass must not rewrite
    expect(facts[0].dia_id).toBe("D2:2");
    // an unknown turn is a no-op: no field is created at all
    const untouched = [{ subject: "c" }];
    stampTurnId(untouched, null);
    stampTurnId(untouched, "");
    expect("dia_id" in untouched[0]).toBe(false);
    expect(stampTurnId(null, "x")).toEqual([]);
  });

  it("a fact written with a known turn carries it through ingest, and sessionId stays 100%", () => {
    const dir = makeCorpus();
    const dm = new FactIndex(dir);
    const facts = [
      {
        subject: "Caroline",
        predicate: "said",
        object: "going to the transgender conference in July 2023",
        category: "conversation",
      },
    ];
    stampTurnId(facts, "D5:13");
    dm.addFacts("desktop-2023-07-01", facts, "2023-07-01");
    const got = dm.search("transgender conference", 5);
    expect(got.length).toBe(1);
    expect(got[0].dia_id).toBe("D5:13");
    // T2-D regression guard: sessionId coverage must remain 100%
    expect(got.every((f) => f.sessionId === "desktop-2023-07-01")).toBe(true);
  });

  it("a fact with no turn supplied keeps NO turn id (absent == unknown, never turn 0)", () => {
    const dir = makeCorpus();
    const dm = new FactIndex(dir);
    dm.addFacts(
      "desktop-2023-07-02",
      [{ subject: "Audrey", predicate: "said", object: "bought dog tags and toys", category: "conversation" }],
      "2023-07-02",
    );
    const got = dm.search("dog tags", 5);
    expect(got.length).toBe(1);
    expect(got[0].dia_id).toBeUndefined();
    expect(got[0].sessionId).toBe("desktop-2023-07-02"); // session still known
  });

  it("dedup keeps the restatement's TURN (alsoTurnIds), not just its session", () => {
    const dir = makeCorpus();
    const dm = new FactIndex(dir);
    const mk = (dia) => ({
      subject: "Caroline",
      predicate: "said",
      object: "going to the transgender conference in July 2023",
      category: "conversation",
      dia_id: dia,
    });
    dm.addFacts("desktop-2023-07-01", [mk("D5:13")], "2023-07-01");
    // Same fact, restated on ANOTHER turn of another session -> dedup (NOOP).
    const stats = dm.addFacts("telegram-2023-07-02", [mk("D9:2")], "2023-07-02");
    expect(stats.deduped).toBe(1);
    const got = dm.search("transgender conference", 5);
    expect(got.length).toBe(1); // still one fact, no duplicate indexed
    expect(got[0].dia_id).toBe("D5:13"); // primary turn unchanged
    expect(got[0].alsoTurnIds).toEqual(["D9:2"]); // second line recorded, not dropped
    // and the second turn is not recorded twice
    dm.addFacts("telegram-2023-07-02", [mk("D9:2")], "2023-07-02");
    expect(dm.search("transgender conference", 5)[0].alsoTurnIds).toEqual(["D9:2"]);
  });

  it("legacy facts already on disk still load with unknown turn (no backfill, no false citation)", async () => {
    const dir = makeCorpus();
    // Payload written BEFORE T2-O: root sessionId only, facts carry no turn.
    writeFacts(dir, "desktop-2023-07-05.facts.json", {
      sessionId: "desktop-2023-07-05",
      facts: [{ subject: "Caroline", predicate: "said", object: "adopting children", category: "family" }],
    });
    const fi = new FactIndex(dir);
    fi._corpusDir = dir;
    fi._log = { warn: () => {}, info: () => {}, debug: () => {} };
    await fi.load();
    expect(fi._facts.length).toBe(1);
    expect(fi._facts[0].sessionId).toBe("desktop-2023-07-05"); // T2-D still holds
    expect(fi._facts[0].dia_id).toBeUndefined(); // unknown, NOT invented
  });
});
