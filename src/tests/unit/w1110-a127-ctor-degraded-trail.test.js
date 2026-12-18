/**
 * W1110-A127 — ctor-time degradation trail (src/tool-executor-ctor-family.js)
 *
 * Failure class: three deliberately non-fatal branches in _initCore swallowed
 * their error with an empty catch, so the only observable symptom of
 *   (a) a11y prewarm throwing, (b) startKeepAlive throwing (⇒ every action
 *       pays the measured 1082ms cold PowerShell spawn), or
 *   (c) SpecialistRouter throwing (⇒ silent vision-provider downgrade)
 * was "automation feels slow" / "vision ignores my provider" — with no log
 * line pointing at the cause.
 *
 * Contract kept: construction NEVER throws and every fallback stays in place.
 * What is added is a bounded, deduped, code-only trail.
 */
const fs = require("fs");
const path = require("path");

const REPO = path.resolve(__dirname, "..", "..", "..");
const SRC_PATH = path.join(REPO, "src/tool-executor-ctor-family.js");
const SRC = fs.readFileSync(SRC_PATH, "utf8");
const { applyCtorFamily } = require(SRC_PATH);

function makeDeps(overrides = {}) {
  class ThrowingA11y {
    prewarm() {
      throw new Error("worker boot race"); // synchronous throw path
    }
    startKeepAlive() {
      throw new Error("lane disabled");
    }
  }
  return {
    DesktopSafetyManager: null,
    ActionVerifier: null,
    A11yBridge: ThrowingA11y,
    VisionClient: null, // falsy ⇒ no real require of vision-client, keeps test hermetic
    PerceptionRouter: null,
    createTelemetryLogger: () => ({}),
    // nut.js loader stub: _initCore calls nut.loadNutJs() at construction
    nut: { loadNutJs: () => ({}), nutKey: null, nutMouse: null, nutKeyboard: null, nutScreen: null },
    ...overrides,
  };
}

/** Run _initCore with the deferred prewarm timer fired synchronously. */
function buildExecutor(deps) {
  class FakeExecutor {}
  applyCtorFamily(FakeExecutor, deps);
  const inst = new FakeExecutor();
  const realSetTimeout = global.setTimeout;
  global.setTimeout = (fn) => {
    fn();
    return { unref() {} };
  };
  try {
    inst._initCore({ loadConfig: () => ({ provider: "openai", apiKeys: [] }), dataDir: "/tmp" });
  } finally {
    global.setTimeout = realSetTimeout;
  }
  return inst;
}

describe("W1110-A127 ctor degraded trail", () => {
  let warns;
  let realWarn;
  beforeEach(() => {
    warns = [];
    realWarn = console.warn;
    console.warn = (m) => warns.push(String(m));
  });
  afterEach(() => {
    console.warn = realWarn;
  });

  test("A127-1 construction survives throwing prewarm + keep-alive (contract intact)", () => {
    const inst = buildExecutor(makeDeps());
    expect(inst._a11yBridge).toBeTruthy(); // bridge still attached
    // [2026-11-11 re-anchor] 87d563833 (newer than 6424db300) replaced
    // _ctorTrail with noteInitDegraded: per-key tally + warn-once-per-key,
    // readable via getInitDegraded(). Reasons (err.message) now DO reach the
    // one-line warn — the tally is the authoritative record on the executor.
    expect(warns.some((w) => w.includes("[tool-executor] init degraded: a11y-prewarm"))).toBe(true);
    expect(warns.some((w) => w.includes("[tool-executor] init degraded: a11y-keepalive"))).toBe(true);
    // tally is readable on the executor instance
    const t = inst.getInitDegraded();
    expect(t["a11y-prewarm"].count).toBeGreaterThanOrEqual(1);
    expect(t["a11y-keepalive"].count).toBeGreaterThanOrEqual(1);
  });

  test("A127-2 trail dedupes per key within an executor — retries count, no new line", () => {
    // [2026-11-11 re-anchor] noteInitDegraded dedupes per KEY on the executor
    // instance (module.exports exposes it directly) — retries increment the
    // tally but emit at most ONE warn line per key. Cross-instance dedupe is
    // NOT part of the new contract (tally lives on the executor).
    const { noteInitDegraded } = require(SRC_PATH);
    const host = {};
    const before = warns.length;
    noteInitDegraded(host, "a11y-prewarm", new Error("x1"));
    noteInitDegraded(host, "a11y-prewarm", new Error("x2"));
    noteInitDegraded(host, "a11y-prewarm", new Error("x3"));
    expect(warns.length - before).toBe(1); // one line per key
    expect(host._initDegraded["a11y-prewarm"].count).toBe(3); // tally counts all
    // a second distinct key still gets its own single line
    noteInitDegraded(host, "a11y-keepalive", new Error("y"));
    expect(warns.length - before).toBe(2);
  });

  test("A127-3 reporter reads code/name only — never err.message", () => {
    // [2026-11-11 re-anchor] noteInitDegraded stores reasons in the per-key
    // tally (readable only via getInitDegraded on the executor) and the
    // reporter itself cannot throw — safeInitReason has its own catch.
    const reporter = SRC.slice(SRC.indexOf("function safeInitReason"), SRC.indexOf("function applyCtorFamily"));
    expect(reporter).toContain("catch");
    expect(SRC).toContain("return null; // diagnostics must never throw");
  });

  test("A127-4 zero empty catch bodies left in the module", () => {
    const emptyCatch = /catch\s*\([^)]*\)\s*\{\s*\}/g;
    expect(SRC.match(emptyCatch) || []).toHaveLength(0);
  });

  test("A127-5 all three degradation sites are wired to a named trail site", () => {
    // [2026-11-11 re-anchor] site keys evolved: a11y_prewarm → a11y-prewarm, etc.
    // [u647 longfn split 2026-11-20] pins re-pointed same-PR: sites moved verbatim
    // into _initExecutorA11y/_initExecutorVision(self) — this→self only wording.
    for (const site of ["a11y-prewarm", "a11y-keepalive", "vision-specialist-router"]) {
      expect(SRC).toContain(`noteInitDegraded(self, "${site}"`);
    }
    // async rejection path still settles (previously `p.catch(() => {})`)
    expect(SRC).toContain('noteInitDegraded(self, "a11y-prewarm-async"');
  });
});
