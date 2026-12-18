/**
 * [LaneB 2026-11-09 §5] Pin tests — sdk memory/turn-settlement silent-catch batch.
 *
 * 1. turn-settlement.js:119 — taskTracker.start() failure: counter + warn-once,
 *    turn STILL runs untracked (fail-open pinned).
 * 2. PreferenceConsolidator — corrupt state file: quarantined, warned once,
 *    learning restarts fresh (fail-open pinned). Persist-failure and mkdir
 *    guards are source-pinned (behavioral harness would mock too much).
 * 3. emotional-engine.js:455 — corrupt session lastUpdate: treated as session
 *    start, warned once. The catch is defensive dead code for real JSON state,
 *    so the counter/warn are source-pinned; behavior smoke-pinned.
 */
import { describe, it, expect, beforeAll, afterAll, vi } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";

const require2 = createRequire(import.meta.url);
const srcRoot = path.resolve(__dirname, "../../..");

let mod = null;
let warnSpy = null;

beforeAll(async () => {
  mod = {
    ts: require2(path.join(srcRoot, "src/runtime/sdk/turn-settlement.js")),
    pc: require2(path.join(srcRoot, "src/runtime/sdk/memory/PreferenceConsolidator.js")),
    emo: require2(path.join(srcRoot, "src/runtime/sdk/memory/emotional-engine.js")),
  };
});

afterAll(() => {
  vi.restoreAllBuffers?.();
});

describe("[LaneB §5] turn-settlement:119 — tracker start failure", () => {
  it("counts + warns once, turn still runs untracked (fail-open pinned)", async () => {
    warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    // Patch the REAL singleton tracker so start() throws — same instance
    // settleTurn will require (require cache is shared).
    const taskState = require2(path.join(srcRoot, "src/task-state.js"));
    const realStart = taskState.tracker.start.bind(taskState.tracker);
    taskState.tracker.start = () => {
      throw new Error("tracker boom");
    };
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "laneb-ts-"));
    try {
      const calls = [];
      const agent = {
        dataDir: tmp,
        _runInner: async (o) => {
          calls.push(o);
          return { provider: "guard", text: "ran" };
        },
      };
      const logger = { debug: () => {}, warn: () => {}, info: () => {}, error: () => {} };
      const r1 = await mod.ts.settleTurn({ agent, opts: { text: "alpha" }, logger });
      const r2 = await mod.ts.settleTurn({ agent, opts: { text: "beta" }, logger });
      // fail-open pinned: BOTH turns ran, untracked, result passed through
      expect(calls.length).toBe(2);
      expect(r1.text).toBe("ran");
      expect(r2.text).toBe("ran");
      // swallow made visible: warned exactly ONCE for two failures (single-flight)
      const warns = warnSpy.mock.calls.filter((c) => String(c[0]).includes("[TurnSettlement] task tracking failed"));
      expect(warns.length).toBe(1);
      expect(String(warns[0][0])).toContain("tracker boom");
    } finally {
      taskState.tracker.start = realStart;
      warnSpy.mockRestore();
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });
});

describe("[LaneB §5] PreferenceConsolidator — corrupt state file", () => {
  it("quarantines corrupt JSON, warns once, learning restarts (fail-open pinned)", () => {
    warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "laneb-pc-"));
    try {
      const PC = mod.pc;
      const pc = new PC(tmp);
      fs.mkdirSync(path.dirname(pc.path), { recursive: true });
      fs.writeFileSync(pc.path, "{ this is NOT json", "utf8");
      const out = pc.observe("我鍾意深色模式");
      // fail-open pinned: observe returned (null = not yet 3 strikes), did not throw
      expect(out).toBeNull();
      // corrupt file was quarantined aside, not deleted
      const dirFiles = fs.readdirSync(path.dirname(pc.path));
      const quarantined = dirFiles.filter((f) => f.startsWith("user-preferences.json.corrupt-"));
      expect(quarantined.length).toBe(1);
      // swallow made visible: exactly one warn
      const warns = warnSpy.mock.calls.filter((c) => String(c[0]).includes("[PrefConsolidator] corrupt"));
      expect(warns.length).toBe(1);
      // learning restarted fresh: a second observation persists cleanly
      pc.observe("我鍾意深色模式");
      expect(fs.existsSync(pc.path)).toBe(true);
      expect(() => JSON.parse(fs.readFileSync(pc.path, "utf8"))).not.toThrow();
    } finally {
      warnSpy.mockRestore();
      fs.rmSync(tmp, { recursive: true, force: true });
    }
  });

  it("source-pin: mkdir / quarantine-rename / withdrawal-persist failures all counted + warn-once", () => {
    const src = fs.readFileSync(path.join(srcRoot, "src/runtime/sdk/memory/PreferenceConsolidator.js"), "utf8");
    expect(src).toContain("dirFailures++");
    expect(src).toContain("corruptReads++");
    expect(src).toContain("quarantineFailures++");
    expect(src).toContain("persistFailures++");
    // fail-open pinned: every guarded block keeps its original recovery line
    expect(src).toContain("state = { observations: {}, confirmed: [] }; // fail-open pinned");
    // [2026-11-10 re-anchor, PR #1549] the 5th silent site (observe persist) now
    // leaves a warn trail too — pinned here so it can never silently regress.
    expect(src).toContain("[PrefConsolidator] observe persist failed");
  });
});

describe("[LaneB §5] emotional-engine:455 — corrupt session state", () => {
  it("behavior smoke: processMessage with real state does not regress", () => {
    const r = mod.emo.processMessage("good morning 做嘢啦", 1);
    expect(r && typeof r.emotion === "string").toBe(true);
  });

  it("source-pin: counter + warn-once + fail-open on unreadable lastUpdate", () => {
    // [2026-11-10 re-anchor #1494] emotional-engine merged with the [REL-ENGINE]-era
    // main line + LaneB empty-tail seam (host 724→733L, r206 v4 re-pinned). All three
    // content pins below verified intact post-merge — deliberate same-change re-anchor.
    // [2026-11-13 re-anchor, debt beat] warn-once now routed through the single-owner
    // _warnOnce(); identity is the code string, prefix is uniform "[EmotionalEngine] degraded:".
    const src = fs.readFileSync(path.join(srcRoot, "src/runtime/sdk/memory/emotional-engine.js"), "utf8");
    expect(src).toContain("corruptSessionState++");
    expect(src).toContain("session-state-unreadable (LANE_B_S5)");
    expect(src).toContain("sessionIsStart = true; // fail-open pinned");
  });
});
