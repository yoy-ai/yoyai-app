/**
 * fact-ops-wireup.test.js — Step 3 WIRE-UP: fact-ops semantics inside the real
 * production ingest path (FactIndex.addFacts), not just the pure classifier.
 *
 * Contract under test (Boss directive 2026-11-08: "接線 production"):
 *   1. NOOP restatement ⇒ deduped, NOT indexed twice (baseline death cause A:
 *      entity-profile accumulation).
 *   2. Repeatable categories (event/travel/history/schedule/milestone) are a
 *      TIMELINE — same object on a new date must still be indexed (mirrors R07
 *      EXEMPT set; collapsing these would delete real history from recall).
 *   3. Intra-batch duplicates collapse too.
 *   4. UPDATE only fires when the caller declares singleValued:true — the
 *      default stays multi-valued-safe (147 raw "contradictions" were mostly
 *      co-existing values).
 *   5. UPDATE marks the displaced record with R07 flags + bi-temporal invalid_at.
 *   6. Provenance only moves UP the trust ladder (assistant → user).
 *   7. YOY_FACT_OPS=off ⇒ legacy passthrough, byte-identical indexing.
 *   8. FAIL-OPEN: garbage input never throws, never blocks a write.
 *   9. Re-summarising the same session still replaces its own facts.
 *
 * Vitest globals (describe/it/expect) — per vitest.config.js globals:true.
 */
const { FactIndex } = require("../../memory-dci-pure/fact-extractor.js");

const NOOP_LOG = { info() {}, debug() {}, warn() {}, error() {} };

function mkIndex() {
  const idx = Object.create(FactIndex.prototype);
  idx._facts = [];
  idx._byEntity = new Map();
  idx._byCategory = new Map();
  idx._bySession = new Map();
  idx._loaded = true;
  idx._idf = null;
  idx._log = NOOP_LOG;
  return idx;
}

function withEnv(name, value, fn) {
  const prev = process.env[name];
  if (value === undefined) delete process.env[name];
  else process.env[name] = value;
  try {
    return fn();
  } finally {
    if (prev === undefined) delete process.env[name];
    else process.env[name] = prev;
  }
}

const EMAIL = () => ({
  subject: "Andy Tse",
  predicate: "email is",
  object: "user@example.com",
  category: "contact",
  date: "2026-11-01",
});
const CITY_SYD = () => ({
  subject: "Andy Tse",
  predicate: "lives in",
  object: "lives in Sydney",
  category: "personal",
  date: "2026-01-10",
});
const CITY_MEL = () => ({
  subject: "Andy Tse",
  predicate: "lives in",
  object: "lives in Melbourne",
  category: "personal",
  date: "2026-09-01",
});

describe("wire-up: NOOP dedupe on the production ingest path", () => {
  it("identical restatement across sessions is indexed ONCE", () => {
    const idx = mkIndex();
    const s1 = idx.addFacts("sess-a", [EMAIL()], "2026-11-01");
    const s2 = idx.addFacts("sess-b", [EMAIL()], "2026-11-02");
    expect(s1.indexed).toBe(1);
    expect(s2.deduped).toBe(1);
    expect(s2.indexed).toBe(0);
    expect(idx._facts.length).toBe(1);
  });

  it("normalization (case / whitespace / trailing period) still dedupes", () => {
    const idx = mkIndex();
    idx.addFacts("sess-a", [EMAIL()], "2026-11-01");
    const st = idx.addFacts(
      "sess-b",
      [{ subject: "  ANDY   TSE ", object: "  user@example.com.  ", category: "contact" }],
      "2026-11-02",
    );
    expect(st.deduped).toBe(1);
    expect(idx._facts.length).toBe(1);
  });

  it("duplicate inside ONE batch collapses to a single record", () => {
    const idx = mkIndex();
    const st = idx.addFacts("sess-a", [EMAIL(), EMAIL(), EMAIL()], "2026-11-01");
    expect(st.indexed).toBe(1);
    expect(st.deduped).toBe(2);
    expect(idx._facts.length).toBe(1);
  });

  it("different object for the SAME subject: multi-valued predicate ⇒ ADD, curated single-valued predicate ⇒ supersede [SV-LIST]", () => {
    // [SV-LIST 2026-11-08] Flipped deliberately, as mandated by
    // fact-ops-singlevalued-gate.test.js: "lives in" is now a curated
    // single-valued predicate, so the Sydney→Melbourne restatement is an
    // automatic UPDATE at ingest — no caller opt-in needed. A non-curated
    // predicate (e.g. "works on") keeps the multi-valued default (ADD).
    const idx = mkIndex();
    idx.addFacts("sess-a", [CITY_SYD()], "2026-01-10");
    const st = idx.addFacts("sess-b", [CITY_MEL()], "2026-09-01");
    expect(st.deduped).toBe(0);
    expect(idx._facts.length).toBe(2);
    // the displaced city record IS superseded — automatically (Lane 1)
    expect(st.superseded).toBe(1);
    const old = idx._facts.find((f) => /Sydney/.test(f.object));
    expect(old.superseded).toBe(true);
    // but a multi-valued predicate still side-by-sides
    const idx2 = mkIndex();
    idx2.addFacts(
      "sess-a",
      [
        {
          subject: "Andy Tse",
          predicate: "works on",
          object: "YOY AI assistant",
          category: "work_project",
          date: "2026-01-10",
        },
      ],
      "2026-01-10",
    );
    const st2 = idx2.addFacts(
      "sess-b",
      [
        {
          subject: "Andy Tse",
          predicate: "works on",
          object: "masked video project",
          category: "work_project",
          date: "2026-09-01",
        },
      ],
      "2026-09-01",
    );
    expect(st2.superseded).toBe(0);
    expect(idx2._facts.filter((f) => f.superseded === true)).toHaveLength(0);
  });
});

describe("wire-up: repeatable categories are a timeline, not duplicates", () => {
  it("event/travel/history/schedule/milestone restatements are ALL kept", () => {
    const idx = mkIndex();
    for (const cat of ["event", "travel", "history", "schedule", "milestone"]) {
      const facts = [
        { subject: "Andy", predicate: "visited", object: "Japan", category: cat, date: "2026-03-01" },
        { subject: "Andy", predicate: "visited", object: "Japan", category: cat, date: "2026-08-01" },
      ];
      const st = idx.addFacts(`sess-${cat}`, facts, "2026-08-01");
      expect(st.deduped).toBe(0);
      expect(st.indexed).toBe(2);
    }
    expect(idx._facts.length).toBe(10);
  });
});

describe("wire-up: dedupe keeps session attribution honest", () => {
  it("a session whose facts were ALL restatements still sees them via getSessionFacts()", () => {
    const idx = mkIndex();
    idx.addFacts("sess-a", [EMAIL()], "2026-11-01");
    idx.addFacts("sess-b", [EMAIL()], "2026-11-02");
    expect(idx._facts.length).toBe(1);
    expect(idx.getSessionFacts("sess-a").length).toBe(1);
    expect(idx.getSessionFacts("sess-b").length).toBe(1);
    expect(idx._facts[0].alsoSessionIds).toContain("sess-b");
  });
});

describe("wire-up: UPDATE requires an explicit singleValued contract", () => {
  it("singleValued:true supersedes the displaced fact with R07 flags + invalid_at", () => {
    const idx = mkIndex();
    idx.addFacts("sess-a", [CITY_SYD()], "2026-01-10");
    const st = idx.addFacts("sess-b", [CITY_MEL()], "2026-09-01", { singleValued: true });
    expect(st.superseded).toBe(1);
    expect(idx._facts.length).toBe(2);
    const old = idx._facts.find((f) => /Sydney/.test(f.object));
    expect(old.superseded).toBe(true);
    expect(old.supersededWith).toMatch(/Melbourne/);
    expect(old.invalid_at).toBeTruthy();
    const cur = idx._facts.find((f) => /Melbourne/.test(f.object));
    expect(cur.superseded).toBeUndefined();
  });

  it("no declaration ⇒ multi-valued predicates stay live; curated predicates auto-supersede [SV-LIST]", () => {
    // [SV-LIST 2026-11-08] Deliberate flip: "lives in" is curated single-valued,
    // so even WITHOUT the singleValued opt-in the correction supersedes at
    // ingest (Lane 1). The singleValued opt-in (Lane 2) remains for
    // predicate-less shapes — both lanes covered by the family above/below.
    const idx = mkIndex();
    idx.addFacts("sess-a", [CITY_SYD()], "2026-01-10");
    const st = idx.addFacts("sess-b", [CITY_MEL()], "2026-09-01");
    expect(st.superseded).toBe(1);
    expect(idx._facts.filter((f) => f.superseded === true).length).toBe(1);
  });

  it("YOY_TEMPORAL_VALIDITY=off still flags superseded but skips stamping", () => {
    withEnv("YOY_TEMPORAL_VALIDITY", "off", () => {
      const idx = mkIndex();
      idx.addFacts("sess-a", [CITY_SYD()], "2026-01-10");
      idx.addFacts("sess-b", [CITY_MEL()], "2026-09-01", { singleValued: true });
      const old = idx._facts.find((f) => /Sydney/.test(f.object));
      expect(old.superseded).toBe(true);
      expect(old.invalid_at).toBeUndefined();
    });
  });
});

describe("wire-up: provenance trust ladder", () => {
  it("a user restatement upgrades an assistant-sourced fact (never downgrades)", () => {
    const idx = mkIndex();
    const ai = EMAIL();
    ai.provenance = "assistant";
    idx.addFacts("sess-a", [ai], "2026-11-01");
    idx.addFacts("sess-b", [EMAIL()], "2026-11-02"); // provenance defaults to user
    expect(idx._facts.length).toBe(1);
    expect(idx._facts[0].provenance).toBe("user");
    expect(idx._facts[0].lastSeen).toBe("2026-11-02");
  });
});

describe("wire-up: kill switch + fail-open", () => {
  it("YOY_FACT_OPS=off restores exact legacy behaviour (duplicates kept)", () => {
    withEnv("YOY_FACT_OPS", "off", () => {
      const idx = mkIndex();
      idx.addFacts("sess-a", [EMAIL()], "2026-11-01");
      const st = idx.addFacts("sess-b", [EMAIL()], "2026-11-02");
      expect(st.deduped).toBe(0);
      expect(st.indexed).toBe(1);
      expect(idx._facts.length).toBe(2);
    });
  });

  it("garbage input never throws and never blocks a write", () => {
    const idx = mkIndex();
    expect(() => idx.addFacts("sess-a", [null, undefined, "nope", 42, {}], "2026-11-01")).not.toThrow();
    const st = idx.addFacts("sess-b", [EMAIL()], "2026-11-02");
    expect(st.indexed).toBe(1);
  });

  it("non-array facts argument degrades to a no-op", () => {
    const idx = mkIndex();
    expect(() => idx.addFacts("sess-a", null, "2026-11-01")).not.toThrow();
    expect(idx._facts.length).toBe(0);
  });

  it("addFacts still returns a stats object with all counters", () => {
    const idx = mkIndex();
    const st = idx.addFacts("sess-a", [EMAIL()], "2026-11-01");
    expect(st).toMatchObject({ indexed: 1, deduped: 0, superseded: 0, failedOpen: 0 });
  });
});

describe("wire-up: session re-summarisation still replaces its own facts", () => {
  it("same sessionId re-ingest does not dedupe against its own removed facts", () => {
    const idx = mkIndex();
    idx.addFacts("sess-a", [EMAIL(), CITY_SYD()], "2026-11-01");
    const st = idx.addFacts("sess-a", [EMAIL()], "2026-11-01");
    expect(st.deduped).toBe(0);
    expect(st.indexed).toBe(1);
    expect(idx._facts.length).toBe(1);
  });

  it("cross-session duplicate of a REPLACED fact is still deduped", () => {
    const idx = mkIndex();
    idx.addFacts("sess-a", [EMAIL()], "2026-11-01");
    idx.addFacts("sess-a", [EMAIL()], "2026-11-01");
    const st = idx.addFacts("sess-b", [EMAIL()], "2026-11-02");
    expect(st.deduped).toBe(1);
    expect(idx._facts.length).toBe(1);
  });
});

describe("wire-up: NOOP bookkeeping resolves the RIGHT record (PRED-GUARD-2)", () => {
  // Two facts may now coexist with identical subject+object but different
  // predicates (PRED-GUARD). The NOOP handle must therefore carry the
  // predicate, otherwise _resolveFactByHandle() returns whichever record was
  // indexed first and provenance/lastSeen land on the wrong fact.
  const INJ_HAD = () => ({
    subject: "melanie",
    predicate: "had",
    object: "an injury in september",
    category: "health",
    date: "2022-09-01",
  });
  const INJ_HURTS = () => ({
    subject: "melanie",
    predicate: "still hurts from",
    object: "an injury in september",
    category: "health",
    date: "2022-10-01",
  });

  for (const order of ["had-first", "hurts-first"]) {
    it(`resolves the matching fact regardless of insertion order (${order})`, () => {
      const idx = mkIndex();
      const batch = order === "had-first" ? [INJ_HAD(), INJ_HURTS()] : [INJ_HURTS(), INJ_HAD()];
      idx.addFacts("sess-a", batch, "2022-10-01");
      expect(idx._facts.length).toBe(2);

      const existing = idx._facts.map((f) => ({ ...f }));
      const incoming = { ...INJ_HAD(), provenance: "user" };
      const verdict = require("../../memory-dci-pure/fact-ops.js").classifyIncoming(incoming, existing);
      expect(verdict.op).toBe("NOOP");
      expect(verdict.existingKey).toContain("|had|");

      const target = idx._resolveFactByHandle(verdict.existingKey);
      expect(target).not.toBeNull();
      expect(target.predicate).toBe("had");
      expect(target.provenance).toBe("user");
    });
  }

  it("legacy 2-segment anon handles still resolve (backward compatibility)", () => {
    const idx = mkIndex();
    idx.addFacts(
      "sess-a",
      [{ subject: "nate", object: "a dog named max", category: "pets", date: "2022-05-15" }],
      "2022-05-15",
    );
    const target = idx._resolveFactByHandle("anon:nate|a dog named max");
    expect(target).not.toBeNull();
    expect(target.subject).toBe("nate");
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// A/B HOLDOUT CANARY PIN — 2026-11-08 real-corpus verdict, compressed into a
// deterministic fixture (heartbeats 15:16/16:21; harness:
// ~/YOY/Eric/workspace/projects/ab-replay.js).
//
// Corpus replay facts (production addFacts path, 255 files / 3,707 facts):
//   Arm A (YOY_FACT_OPS=off): 3,707 indexed, 48 cross-session exact duplicates
//     accumulated — baseline death cause A reproduced live.
//   Arm B (default ON): deduped = 48 (ALL intercepted), failedOpen = 0,
//     superseded = 0 (no singleValued callers), triple coverage 100.00%
//     (arm B triple-set ⊇ arm A, zero loss — verified with an INDEPENDENT
//     normalizer that shares no code with fact-ops).
//
// The fixture below reproduces every ingredient of that verdict at fixture
// scale: cross-session restatement (incl. case/whitespace/punctuation drift),
// a repeatable-category timeline (must NOT collapse), a PRED-GUARD sibling
// pair (same subject+object, different predicate — must NOT collapse), and
// distinct facts. If any future change breaks the production verdict, one of
// these assertions goes red BEFORE the corpus drifts again.
// ─────────────────────────────────────────────────────────────────────────────

// Independent normalization — deliberately written separately from fact-ops
// _normalize so a bug there cannot hide behind shared code (same property as
// the canary harness).
const pinNorm = (s) =>
  String(s == null ? "" : s)
    .toLowerCase()
    .replace(/\s+/g, " ")
    .trim()
    .replace(/[.,;:!?]+$/, "")
    .trim();
const pinTripleKey = (f) => `${pinNorm(f.subject)}|${pinNorm(f.predicate)}|${pinNorm(f.object)}`;

// Three chronological sessions, corpus-shaped.
// 9 raw facts, 6 unique triple KEYS: email restated x3 (drift + exact), and the
// two Japan timeline entries share a key because the independent triple-key
// (subject|predicate|object) deliberately excludes date — timeline shape is
// therefore asserted at RECORD level below, not key level.
const PIN_SESSIONS = [
  {
    sessionId: "sess-2026-01-15",
    date: "2026-01-15",
    facts: [
      {
        subject: "Andy Tse",
        predicate: "email is",
        object: "user@example.com",
        category: "contact",
        date: "2026-01-15",
      },
      { subject: "Andy Tse", predicate: "visited", object: "Japan", category: "travel", date: "2026-03-01" },
      { subject: "Andy Tse", predicate: "visited", object: "Japan", category: "travel", date: "2026-08-01" },
      {
        subject: "melanie",
        predicate: "had",
        object: "an injury in september",
        category: "health",
        date: "2025-09-01",
      },
    ],
  },
  {
    sessionId: "sess-2026-02-20",
    date: "2026-02-20",
    facts: [
      // same contact fact with case/whitespace/trailing-period drift → restatement
      {
        subject: "  ANDY TSE ",
        predicate: "email is",
        object: "  user@example.com.  ",
        category: "contact",
        date: "2026-02-20",
      },
      {
        subject: "Andy Tse",
        predicate: "lives in",
        object: "lives in Sydney",
        category: "personal",
        date: "2026-02-20",
      },
      // PRED-GUARD sibling: identical subject+object to melanie/had, different
      // predicate — must coexist, never collapse.
      {
        subject: "melanie",
        predicate: "still hurts from",
        object: "an injury in september",
        category: "health",
        date: "2026-02-20",
      },
    ],
  },
  {
    sessionId: "sess-2026-03-30",
    date: "2026-03-30",
    facts: [
      // exact restatement of the first session's contact fact
      {
        subject: "Andy Tse",
        predicate: "email is",
        object: "user@example.com",
        category: "contact",
        date: "2026-03-30",
      },
      {
        subject: "Andy Tse",
        predicate: "works as",
        object: "works as a builder",
        category: "work",
        date: "2026-03-30",
      },
    ],
  },
];

function pinReplay(envValue) {
  return withEnv("YOY_FACT_OPS", envValue, () => {
    const idx = mkIndex();
    const agg = { indexed: 0, deduped: 0, superseded: 0, failedOpen: 0 };
    for (const s of PIN_SESSIONS) {
      const clone = s.facts.map((f) => ({ ...f }));
      const st = idx.addFacts(s.sessionId, clone, s.date);
      agg.indexed += st.indexed || 0;
      agg.deduped += st.deduped || 0;
      agg.superseded += st.superseded || 0;
      agg.failedOpen += st.failedOpen || 0;
    }
    const triples = new Set(idx._facts.map(pinTripleKey));
    return { idx, agg, triples: [...triples] };
  });
}

describe("wire-up: A/B holdout canary pin — cross-session restatement dedup (2026-11-08 corpus verdict)", () => {
  it("arm A (legacy, YOY_FACT_OPS=off) accumulates the cross-session duplicates — death cause A", () => {
    const A = pinReplay("off");
    expect(A.agg.indexed).toBe(9);
    expect(A.agg.deduped).toBe(0);
    expect(A.idx._facts.length).toBe(9);
    expect(A.triples.length).toBe(6); // 9 records − 2 email dups − 1 same-key Japan pair
  });

  it("arm B (default ON) intercepts every restatement, zero fail-open, zero supersession", () => {
    const B = pinReplay(undefined);
    expect(B.agg.indexed).toBe(7);
    expect(B.agg.deduped).toBe(2); // both email restatements
    expect(B.agg.superseded).toBe(0); // no singleValued caller in production
    expect(B.agg.failedOpen).toBe(0);
    expect(B.idx._facts.length).toBe(7);
  });

  it("no fact vanishes: arm B triple-set ⊇ arm A triple-set (independent normalizer)", () => {
    const A = pinReplay("off");
    const B = pinReplay(undefined);
    const lost = A.triples.filter((k) => !B.triples.includes(k));
    expect(lost).toEqual([]);
    // dedup savings are exactly the duplicates arm A accumulated
    expect(A.idx._facts.length - B.idx._facts.length).toBe(2);
  });

  it("timeline + PRED-GUARD siblings survive the dedup pass (corpus shape preserved)", () => {
    const B = pinReplay(undefined);
    // repeatable-category timeline: BOTH dated Japan records survive (record level —
    // the independent triple-key cannot distinguish dated repeats by design)
    const japan = B.idx._facts.filter((f) => pinNorm(f.object) === "japan");
    expect(japan).toHaveLength(2);
    expect(new Set(japan.map((f) => f.date)).size).toBe(2); // two distinct timeline dates
    // PRED-GUARD siblings coexist (key level — predicates differ)
    const keys = B.triples;
    expect(keys.filter((k) => k.startsWith("melanie|"))).toHaveLength(2);
    expect(keys.some((k) => k.includes("|had|"))).toBe(true);
    expect(keys.some((k) => k.includes("|still hurts from|"))).toBe(true);
  });
});
