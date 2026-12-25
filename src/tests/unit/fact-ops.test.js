/**
 * fact-ops.test.js — Step 3 semantics: ADD/UPDATE/DELETE/NOOP
 * Covers: NOOP restatement, UPDATE single-valued supersede, ADD multi-valued
 * safety, DELETE explicit-retraction-only, kill switch, fail-open, purity.
 * Vitest globals (describe/it/expect) — per vitest.config.js globals:true.
 */
const {
  KILL_SWITCH_ENV,
  SINGLE_VALUED_PREDICATES,
  factOpsEnabled,
  classifyIncoming,
  _normalize,
  _isSingleValuedPredicate,
} = require("../../memory-dci-pure/fact-ops.js");

const EMAIL_FACT = { key: "f-001", subject: "Andy Tse", object: "email is user@example.com", category: "contact" };
const CITY_FACT = { key: "f-010", subject: "Andy Tse", object: "lives in Sydney", category: "home" };
const PROJECT_FACT = {
  key: "f-020",
  subject: "Andy Tse",
  object: "works on YOY AI assistant",
  category: "work_project",
};

describe("fact-ops: NOOP (identical restatement)", () => {
  it("same subject + same object (normalized) ⇒ NOOP with existingKey", () => {
    const r = classifyIncoming({ subject: "andy tse", object: "email is user@example.com" }, [EMAIL_FACT]);
    expect(r.op).toBe("NOOP");
    expect(r.existingKey).toBe("f-001");
    expect(r.reason).toMatch(/identical restatement/i);
  });

  it("normalization: case + whitespace + trailing period still NOOP", () => {
    const r = classifyIncoming({ subject: "  ANDY   TSE ", object: "Email is user@example.com. " }, [EMAIL_FACT]);
    expect(r.op).toBe("NOOP");
  });

  it("NOOP never mutates inputs (purity)", () => {
    const incoming = { subject: "Andy Tse", object: "email is user@example.com" };
    const before = JSON.stringify(EMAIL_FACT);
    classifyIncoming(incoming, [EMAIL_FACT]);
    expect(JSON.stringify(EMAIL_FACT)).toBe(before);
    expect(incoming).toEqual({ subject: "Andy Tse", object: "email is user@example.com" });
  });
});

describe("fact-ops: UPDATE (single-valued supersede)", () => {
  it("same subject + same predicate + singleValued ⇒ UPDATE with supersededKeys", () => {
    const r = classifyIncoming({ subject: "Andy Tse", object: "lives in Melbourne" }, [CITY_FACT], {
      singleValued: true,
    });
    expect(r.op).toBe("UPDATE");
    expect(r.supersededKeys).toEqual(["f-010"]);
    expect(r.reason).toMatch(/single-valued/);
  });

  it("same facts WITHOUT singleValued ⇒ ADD (never guess single-valued)", () => {
    const r = classifyIncoming({ subject: "Andy Tse", object: "lives in Melbourne" }, [CITY_FACT]);
    expect(r.op).toBe("ADD");
  });

  it("UPDATE predicate keying: leading-4-words approximation", () => {
    const oldFacts = [{ key: "k1", subject: "Andy", object: "current role is engineer" }];
    const r = classifyIncoming({ subject: "Andy", object: "current role is founder" }, oldFacts, {
      singleValued: true,
    });
    expect(r.op).toBe("UPDATE");
    expect(r.supersededKeys).toEqual(["k1"]);
  });
});

describe("fact-ops: ADD (multi-valued safety)", () => {
  it("differing multi-valued attribute ⇒ ADD, zero overwrite of old fact", () => {
    const r = classifyIncoming({ subject: "Andy Tse", object: "works on LoCoMo benchmark harness" }, [PROJECT_FACT]);
    expect(r.op).toBe("ADD");
    expect(r.supersededKeys).toBeUndefined();
  });

  it("completely new subject ⇒ ADD", () => {
    const r = classifyIncoming({ subject: "Ivan", object: "runs app-control testing" }, [EMAIL_FACT, CITY_FACT]);
    expect(r.op).toBe("ADD");
  });
});

describe("fact-ops: DELETE (explicit retraction only)", () => {
  it("by key ⇒ DELETE with removedKey", () => {
    const r = classifyIncoming(null, [EMAIL_FACT, CITY_FACT], { delete: "f-001" });
    expect(r.op).toBe("DELETE");
    expect(r.removedKey).toBe("f-001");
  });

  it("by fact object match ⇒ DELETE", () => {
    const r = classifyIncoming(null, [EMAIL_FACT], {
      delete: { subject: "Andy Tse", object: "email is user@example.com" },
    });
    expect(r.op).toBe("DELETE");
  });

  it("target not found ⇒ NOOP (fail-open, never destructive-guess)", () => {
    const r = classifyIncoming(null, [EMAIL_FACT], { delete: "does-not-exist" });
    expect(r.op).toBe("NOOP");
    expect(r.removedKey).toBeUndefined();
  });

  it("DELETE is never inferred from contradiction-looking input", () => {
    const r = classifyIncoming({ subject: "Andy Tse", object: "lives in Melbourne" }, [CITY_FACT], {
      singleValued: true,
    });
    expect(r.op).toBe("UPDATE"); // not DELETE — retraction must be explicit
  });
});

describe("fact-ops: kill switch + fail-open", () => {
  it("YOY_FACT_OPS=off ⇒ legacy passthrough ADD for everything", () => {
    process.env[KILL_SWITCH_ENV] = "off";
    expect(factOpsEnabled()).toBe(false);
    const r = classifyIncoming({ subject: "andy tse", object: "email is user@example.com" }, [EMAIL_FACT]);
    expect(r.op).toBe("ADD");
    expect(r.reason).toMatch(/kill-switch/i);
    delete process.env[KILL_SWITCH_ENV];
  });

  it("default (env unset) ⇒ enabled", () => {
    delete process.env[KILL_SWITCH_ENV];
    expect(factOpsEnabled()).toBe(true);
  });

  it("fail-open: null incoming, non-array existing, garbage ⇒ ADD, never throw", () => {
    expect(classifyIncoming(null, null).op).toBe("ADD");
    expect(classifyIncoming(undefined, "garbage").op).toBe("ADD");
    expect(classifyIncoming({ subject: "", object: "" }, [EMAIL_FACT]).op).toBe("ADD");
  });
});

describe("fact-ops: baseline alignment (real-corpus semantics)", () => {
  it("email 14x restatement pattern ⇒ all NOOP (not 14 duplicates)", () => {
    const corpus = Array.from({ length: 14 }, (_, i) => ({
      key: `f-${i}`,
      subject: "Andy Tse",
      object: "email is user@example.com",
    }));
    const r = classifyIncoming({ subject: "andy tse", object: "email is user@example.com" }, corpus);
    expect(r.op).toBe("NOOP");
  });

  it("work_project co-existence pattern (baseline false-positive class) ⇒ ADD not UPDATE", () => {
    const corpus = [
      { key: "p1", subject: "andy tse", object: "works on the YOY AI assistant" },
      { key: "p2", subject: "andy tse", object: "works on LoCoMo benchmark" },
    ];
    const r = classifyIncoming({ subject: "andy tse", object: "works on masked video project" }, corpus);
    expect(r.op).toBe("ADD");
  });

  it("_normalize is shared and stable", () => {
    expect(_normalize("  Hello   World. ")).toBe("hello world");
  });
});

describe("fact-ops: NOOP predicate identity (PRED-GUARD)", () => {
  // Real-corpus collision class (2026-11-08 scan, 79 files / 1113 facts):
  // 44 same-subject+object pairs with DIFFERENT predicates. Deduping them
  // silently drops distinct facts on the production ingest path.
  const INJURY_HAD = {
    key: "i-001",
    subject: "Melanie",
    predicate: "had",
    object: "an injury in September",
    category: "health",
  };

  it("same subject+object but DIFFERENT predicate ⇒ ADD (never silently dropped)", () => {
    const r = classifyIncoming(
      { subject: "Melanie", predicate: "still hurts from", object: "an injury in September", category: "health" },
      [INJURY_HAD],
    );
    expect(r.op).toBe("ADD");
  });

  it("same subject+object AND same predicate ⇒ NOOP (restatement dedup still works)", () => {
    const r = classifyIncoming(
      { subject: "melanie", predicate: "Had", object: "An injury in September.", category: "health" },
      [INJURY_HAD],
    );
    expect(r.op).toBe("NOOP");
    expect(r.existingKey).toBe("i-001");
    expect(r.reason).toMatch(/subject\+predicate\+object/i);
  });

  it("incoming WITHOUT predicate vs existing WITH predicate ⇒ legacy subject+object NOOP (cross-shape)", () => {
    const r = classifyIncoming({ subject: "Melanie", object: "an injury in September", category: "health" }, [
      INJURY_HAD,
    ]);
    expect(r.op).toBe("NOOP");
  });

  it("incoming WITH predicate vs existing WITHOUT predicate ⇒ legacy subject+object NOOP (cross-shape)", () => {
    const bare = { key: "b-001", subject: "Caroline", object: "attended the LGBT pride event", category: "event" };
    const r = classifyIncoming(
      { subject: "Caroline", predicate: "attended", object: "the LGBT pride event", category: "event" },
      [bare],
    );
    expect(r.op).toBe("NOOP");
  });
});

describe("fact-ops: SV-LIST (curated single-valued predicate allow-list, Lane 1)", () => {
  // [SV-LIST 2026-11-08] Lane-1 UPDATE: an incoming fact whose predicate is
  // single-valued BY MEANING supersedes same-subject+same-predicate records
  // automatically. This is the deliberate implementation of the flip mandated
  // by fact-ops-singlevalued-gate.test.js (token-prefix heuristic → curated
  // allow-list). Evidence base: real corpus 255 files / 3707 facts / 957
  // distinct predicates; every listed predicate has zero genuine multi-valued
  // groups there.

  it("curated predicate + same subject + different object ⇒ UPDATE without any caller opt-in", () => {
    const corpus = [{ key: "sv-1", subject: "Andy Tse", predicate: "lives in", object: "Sydney" }];
    const r = classifyIncoming({ subject: "andy tse", predicate: "lives in", object: "Melbourne" }, corpus);
    expect(r.op).toBe("UPDATE");
    expect(r.supersededKeys).toEqual(["sv-1"]);
    expect(r.reason).toMatch(/curated allow-list/);
  });

  it("non-curated predicate + same shape ⇒ ADD (multi-valued default untouched)", () => {
    // "works on" is deliberately NOT in the list — corpus has 3 co-existing
    // work_project values for one subject; prefix-style heuristics caused
    // the 6,396 false-positive supersessions documented on 2026-11-08.
    const corpus = [{ key: "w-1", subject: "Andy Tse", predicate: "works on", object: "YOY AI assistant" }];
    const r = classifyIncoming({ subject: "Andy Tse", predicate: "works on", object: "masked video project" }, corpus);
    expect(r.op).toBe("ADD");
    expect(r.supersededKeys).toBeUndefined();
  });

  it("activity/event predicates stay excluded even though corpus shows them single", () => {
    // corpus: "fixed" 6 groups / 6 multi, "found" 6/6, "identified" 10/5 —
    // event-log semantics; curating them would delete real history.
    for (const p of ["fixed", "found", "identified", "completed", "includes", "is checking", "is verifying"]) {
      expect(_isSingleValuedPredicate(_normalize(p))).toBe(false);
    }
  });

  it("every curated entry passes the semantic bar (state, not event)", () => {
    expect(SINGLE_VALUED_PREDICATES.length).toBeGreaterThanOrEqual(9);
    for (const p of SINGLE_VALUED_PREDICATES) {
      expect(_normalize(p)).toBe(p); // normalized form
      expect(_isSingleValuedPredicate(p)).toBe(true);
    }
  });

  it("predicate embedded in object only (no predicate field) ⇒ Lane 1 does NOT fire", () => {
    // strict shape requirement: allow-list matching needs the real predicate
    // field on BOTH sides; predicate-less shapes keep Lane 2 / ADD semantics
    const corpus = [{ key: "lp-1", subject: "Andy Tse", object: "lives in Sydney" }];
    const r = classifyIncoming({ subject: "Andy Tse", object: "lives in Melbourne" }, corpus);
    expect(r.op).toBe("ADD");
  });

  it("same subject, different curated predicate ⇒ ADD (no cross-predicate supersede)", () => {
    const corpus = [{ key: "pp-1", subject: "YOY relay", predicate: "is located at", object: "localhost:9260" }];
    const r = classifyIncoming({ subject: "YOY relay", predicate: "runs on port", object: "9260" }, corpus);
    expect(r.op).toBe("ADD");
  });

  it("kill switch still gates Lane 1 (rollback path)", () => {
    process.env[KILL_SWITCH_ENV] = "off";
    const corpus = [{ key: "ks-1", subject: "Andy Tse", predicate: "lives in", object: "Sydney" }];
    const r = classifyIncoming({ subject: "Andy Tse", predicate: "lives in", object: "Melbourne" }, corpus);
    expect(r.op).toBe("ADD");
    delete process.env[KILL_SWITCH_ENV];
  });

  it("fail-open: garbage input with a curated predicate still never throws", () => {
    const r = classifyIncoming(null, null);
    expect(r.op).toBe("ADD");
    expect(r.reason).toMatch(/fail-open/);
  });
});
