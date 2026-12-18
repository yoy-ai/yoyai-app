/**
 * W1109 AME — emotional-tick silent-catch → bounded degradation trail (pin test).
 *
 * src/runtime/sdk/emotional-tick.js had eight bare empty-catch sites. Every
 * one of them guards a fire-and-forget persistence step (relationship.json,
 * emotional-state.md, milestone bridge, AI event detector). Swallowing them
 * meant: YOY silently stops remembering you, and the log says nothing at all —
 * the failure is indistinguishable from "nothing to remember".
 *
 * This pins BOTH halves of the contract:
 *   1. observability — one bounded, identity-only line per degraded site;
 *   2. behaviour — the tick must remain fire-and-forget: never throw into
 *      agent.run(), keep the same fallbacks (owner name → "Boss"), keep
 *      calling the same functions in the same order.
 */
const path = require("path");
const fs = require("fs");

const SRC = path.join(__dirname, "..", "..");
const FILE = path.join(SRC, "runtime", "sdk", "emotional-tick.js");
const rel = "src/runtime/sdk/emotional-tick.js";

const CODES = [
  "identity_owner_name",
  "rel_session_tick",
  "rel_optout_intent",
  "emotional_process",
  "milestones_primary",
  "detect_events_guard",
  "milestones_ai_merge",
  "tick_outer",
];

const DEP_PATHS = {
  emo: path.join(SRC, "runtime", "sdk", "memory", "emotional-engine.js"),
  rel: path.join(SRC, "runtime", "sdk", "memory", "relationship-engine.js"),
  gen: path.join(SRC, "runtime", "sdk", "generative-service.js"),
  idc: path.join(SRC, "memory", "identity-core.js"),
};

function installStubs(stubs) {
  for (const [key, exports] of Object.entries(stubs)) {
    require.cache[DEP_PATHS[key]] = {
      id: DEP_PATHS[key],
      filename: DEP_PATHS[key],
      loaded: true,
      exports,
    };
  }
}

function clearAll() {
  for (const p of Object.values(DEP_PATHS)) delete require.cache[p];
  delete require.cache[require.resolve(FILE)];
}

function loadTick() {
  return require(FILE);
}

const flush = () => new Promise((r) => setImmediate(r));

const happyEmo = () => ({
  processMessage: vi.fn(() => ({ events: [], rhythm: 1 })),
  detectEvents: vi.fn(() => []),
  detectEventsAI: vi.fn(() => Promise.resolve([])),
});

const happyRel = () => ({
  load: vi.fn(() => ({ sessionCount: 5, lastSeen: new Date().toISOString() })),
  onSessionStart: vi.fn(),
  checkOptOutIntent: vi.fn(),
  recordMilestonesFromEvents: vi.fn(),
});

describe("W1109 emotional-tick degradation trail", () => {
  let warn;
  beforeEach(() => {
    warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  });
  afterEach(() => {
    if (warn && warn.mockRestore) warn.mockRestore();
    clearAll();
  });

  // ── Static: the ratchet cannot drift back ────────────────────────────────
  test("S1: no bare catch remains in the executable source", () => {
    // Strip comments first — prose that describes the old empty-catch shape
    // must never be mistaken for executable code by this check.
    const raw = fs.readFileSync(FILE, "utf8");
    const code = raw.replace(/\/\*[\s\S]*?\*\//g, "").replace(/^\s*\/\/.*$/gm, "");
    expect(code).not.toMatch(/catch\s*\([^)]*\)\s*\{\s*\}/);
    // [beat 2026-11-14T07:36] The milestone bridge now has ONE owner: both
    // passes are coded via _recordMilestones(site, ...), which funnels into
    // logError(site, e). Either form is still a real bounded-trail call with a
    // literal site code; a bare raw.includes(codeName) would be weaker, since
    // prose mentioning the code would satisfy it.
    for (const codeName of CODES) {
      const owned =
        raw.includes(`logError("${codeName}"`) || raw.includes(`_recordMilestones("${codeName}"`);
      expect(owned).toBe(true);
    }
  });

  test("S2: bounded — dedupe Set + hard cap + self-protecting counter", () => {
    const src = fs.readFileSync(FILE, "utf8");
    expect(src).toContain("const EMOTION_TRAIL_CAP = 9;");
    expect(src).toContain("_emotionTrailSeen.has(site) || _emotionTrailSeen.size >= EMOTION_TRAIL_CAP");
    expect(src).toMatch(/_emotionTrailFailures \+= 1;/);
  });

  test("S3: trail reports identity only — never err.message / stack", () => {
    const src = fs.readFileSync(FILE, "utf8");
    // identity extraction lives in its own guard so a hostile getter cannot throw
    const atCode = src.indexOf("function _emotionTrailCode(err) {");
    expect(atCode).toBeGreaterThan(0);
    const codeBody = src.slice(atCode, src.indexOf("\n}\n", atCode));
    expect(codeBody).toContain("err.code || err.name");

    const at = src.indexOf("function logError(site, err) {");
    expect(at).toBeGreaterThan(0);
    const body = src.slice(at, src.indexOf("\n}\n", at));
    expect(body).not.toMatch(/err\.message/);
    expect(body).not.toMatch(/\.stack/);
    // and the whole production file must never print a message payload
    expect(src).not.toMatch(/\[emotional-tick\][^\n]*\$\{[^}]*message/);
  });

  test("S4: no sentinel-comment evasion (audit must stay honest)", () => {
    const src = fs.readFileSync(FILE, "utf8");
    for (const code of CODES) expect(src).not.toContain(`/* ${code} */`);
    expect(src).toContain("module.exports = { runEmotionalTick, logError }");
  });

  // ── Runtime: unchanged happy path ────────────────────────────────────────
  test("B1: happy path stays silent and passes post-tick sessionCount", async () => {
    const emo = happyEmo();
    const rel = happyRel();
    installStubs({ emo, rel, gen: {}, idc: {} });
    const { runEmotionalTick } = loadTick();

    runEmotionalTick({ text: "hi", userDataPath: "/tmp/x" });
    await flush();

    expect(warn).not.toHaveBeenCalled();
    expect(emo.processMessage).toHaveBeenCalledWith("hi", 5);
    expect(rel.checkOptOutIntent).toHaveBeenCalledWith("hi");
  });

  // ── Runtime: every degraded site is observable, none of them throw ───────
  test("B2: relationship load throw → one trail line, tick never throws", async () => {
    const err = Object.assign(new Error("SECRET /Users/boss/private/path"), { code: "EACCES" });
    const rel = happyRel();
    rel.load = vi.fn(() => {
      throw err;
    });
    installStubs({ emo: happyEmo(), rel, gen: {}, idc: {} });
    const { runEmotionalTick } = loadTick();

    expect(() => runEmotionalTick({ text: "t", userDataPath: "/tmp/x" })).not.toThrow();
    await flush();

    const lines = warn.mock.calls.map((c) => String(c[0]));
    const trail = lines.filter((l) => l.includes("[emotional-tick] degraded:"));
    expect(trail.length).toBeGreaterThan(0);
    expect(trail.join("\n")).toContain("rel_session_tick");
    expect(trail.join("\n")).toContain("EACCES");
    expect(trail.join("\n")).not.toContain("SECRET");
  });

  test("B3: processMessage throw → trail line, no throw, no milestone bridge", async () => {
    const emo = happyEmo();
    emo.processMessage = vi.fn(() => {
      throw Object.assign(new Error("boom"), { name: "TypeError" });
    });
    const rel = happyRel();
    installStubs({ emo, rel, gen: {}, idc: {} });
    const { runEmotionalTick } = loadTick();

    runEmotionalTick({ text: "t", userDataPath: "/tmp/x" });
    await flush();

    const trail = warn.mock.calls.map((c) => String(c[0])).filter((l) => l.includes("[emotional-tick]"));
    expect(trail.join("\n")).toContain("emotional_process");
    expect(rel.recordMilestonesFromEvents).not.toHaveBeenCalled();
  });

  test("B4: dedupe — same site failing twice warns exactly once", async () => {
    const rel = happyRel();
    rel.checkOptOutIntent = vi.fn(() => {
      throw new Error("nope");
    });
    installStubs({ emo: happyEmo(), rel, gen: {}, idc: {} });
    const { runEmotionalTick } = loadTick();

    runEmotionalTick({ text: "one", userDataPath: "/tmp/x" });
    await flush();
    runEmotionalTick({ text: "two", userDataPath: "/tmp/x" });
    await flush();

    const hits = warn.mock.calls.map((c) => String(c[0])).filter((l) => l.includes("rel_optout_intent"));
    expect(hits.length).toBe(1);
  });

  test("B5: identity-core throw → owner name falls back to 'Boss' (behaviour kept)", async () => {
    const rel = happyRel();
    rel.load = vi.fn(() => ({ sessionCount: 2 })); // no lastSeen → gap → session tick runs
    const IdentityCore = function () {
      return {
        load: () => {
          throw new Error("id broken");
        },
      };
    };
    installStubs({ emo: happyEmo(), rel, gen: {}, idc: { IdentityCore } });
    const { runEmotionalTick } = loadTick();

    runEmotionalTick({ text: "t", userDataPath: "/tmp/x" });
    await flush();

    expect(rel.onSessionStart).toHaveBeenCalledWith("Boss");
    const trail = warn.mock.calls.map((c) => String(c[0])).join("\n");
    expect(trail).toContain("identity_owner_name");
  });

  test("B6: milestone bridge failures on both passes are separately coded", async () => {
    const emo = happyEmo();
    emo.detectEvents = vi.fn(() => []); // force AI fallback
    emo.detectEventsAI = vi.fn(() => Promise.resolve([{ type: "warmth" }]));
    const rel = happyRel();
    rel.recordMilestonesFromEvents = vi.fn(() => {
      throw new Error("disk full");
    });
    installStubs({ emo, rel, gen: {}, idc: {} });
    const { runEmotionalTick } = loadTick();

    runEmotionalTick({ text: "t", userDataPath: "/tmp/x" });
    await flush();
    await flush();
    await flush();

    const trail = warn.mock.calls.map((c) => String(c[0])).join("\n");
    expect(trail).toContain("milestones_primary");
    expect(trail).toContain("milestones_ai_merge");
  });

  test("B7: trail cap — hostile failures can never flood the log", async () => {
    const rel = happyRel();
    rel.load = vi.fn(() => {
      throw new Error("x");
    });
    rel.checkOptOutIntent = vi.fn(() => {
      throw new Error("x");
    });
    const emo = happyEmo();
    emo.processMessage = vi.fn(() => {
      throw new Error("x");
    });
    installStubs({ emo, rel, gen: {}, idc: {} });
    const { runEmotionalTick, logError } = loadTick();

    for (let i = 0; i < 30; i++) runEmotionalTick({ text: "t", userDataPath: "/tmp/x" });
    await flush();
    // direct helper abuse beyond the declared code list
    for (let i = 0; i < 30; i++) logError(`flood_${i}`, new Error("x"));

    expect(warn.mock.calls.length).toBeLessThanOrEqual(9);
  });

  test("B8: the logError helper itself never throws, even on hostile input", () => {
    installStubs({ emo: happyEmo(), rel: happyRel(), gen: {}, idc: {} });
    const { logError } = loadTick();
    const hostile = new Proxy(
      {},
      {
        get() {
          throw new Error("proxy trap");
        },
      },
    );
    expect(() => logError("hostile_site", hostile)).not.toThrow();
    expect(() => logError("null_site", null)).not.toThrow();
  });
});
