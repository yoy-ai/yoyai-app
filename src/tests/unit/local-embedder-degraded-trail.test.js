/**
 * local-embedder-degraded-trail.test.js — AME W1109 (2026-11-09)
 *
 * Pins the five best-effort catches in src/memory/local-embedder.js that used
 * to be EMPTY. Each one guards process-lifecycle work: exit reaping, watchdog
 * kill, SIGTERM, SIGKILL escalation, and the Windows ORT PATH injection. If any
 * of them breaks permanently the embedder still "runs" — it just leaks children
 * or loses ONNX on Windows, with no signal at all. That is the silent-death
 * class this lane exists to remove.
 *
 * Two layers, on purpose:
 *   G1  source guard — the handler is present at all five sites
 *   G2  helper contract — dedupe + hard cap, and NEVER err.message
 *   G3  BEHAVIOUR — a child whose kill() throws must not make _killChildHard
 *       throw; both attempts still happen and both report a degraded line.
 *       (Ledger 23:02 lesson: behaviour pins find real bugs, not just drift.)
 */
import fs from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const ROOT = path.resolve(__dirname, "../../..");
const EMB = path.join(ROOT, "src/memory/local-embedder.js");
const src = fs.readFileSync(EMB, "utf8");

const SEEN = ["exit-guard/reap-kill", "watchdog/kill-stuck-child", "spawn/win32-ort-path"];
const INLINE = ["killChildHard/term", "killChildHard/sigkill-escalation"];

// Single owner for the marker-delimited blocks the pins below slice out of EMB
// (the same indexOf()+slice() pairs used to be hand-copied at four call sites).
const TRAIL_BLOCK = ["const _EMBED_TRAIL_CAP", "function _installExitGuard", 0];
const KILL_BLOCK = ["function _killChildHard", "\n}", 2];
function sliceBlock([startMarker, endMarker, tail]) {
  const start = src.indexOf(startMarker);
  expect(start, startMarker).toBeGreaterThan(-1);
  const end = src.indexOf(endMarker, start);
  expect(end, endMarker).toBeGreaterThan(start);
  return src.slice(start, end + tail);
}

// Single owner for "eval a sliced block against stubs → the function it defines",
// plus the console stub it reports to. Replaces 2 hand-copied `new Function`
// bodies and 3 hand-copied stub shapes (capturing / silent / warn+log+error).
function evalSlice(markers, params, args, exportName) {
  const block = sliceBlock(markers);
  return new Function(...params, `${block}\n; return ${exportName};`)(...args);
}

function captureConsole() {
  const warns = [];
  return { warns, stub: { warn: (m) => warns.push(m), log: () => {}, error: () => {} } };
}

// _killChildHard schedules an escalation it never awaits; run it inline.
const FAKE_SET_TIMEOUT = (fn) => {
  fn();
  return { unref: () => {} };
};

const loadTrail = (stub) => evalSlice(TRAIL_BLOCK, ["console"], [stub], "_embedTrail");
const loadKillChildHard = (stub) =>
  evalSlice(KILL_BLOCK, ["child", "setTimeout", "console"], [null, FAKE_SET_TIMEOUT, stub], "_killChildHard");

describe("local-embedder degraded trail (W1109)", () => {
  it("G1: no bare empty catch survives in the file", () => {
    // The exact silent form the census reports.
    expect(src).not.toMatch(/catch\s*\([^)]*\)\s*\{\s*\}/);
  });

  it("G1: all five sites are observed (3 via helper, 2 inline self-contained)", () => {
    for (const key of SEEN) {
      expect(src, key).toContain(`_embedTrail("${key}"`);
    }
    for (const key of INLINE) {
      expect(src, key).toContain(`degraded ${key}`);
    }
    // The two inline sites must stay self-contained: this function is
    // extracted and eval'd in isolation by embedder-orphan-hard-kill.test.js.
    expect(sliceBlock(KILL_BLOCK)).not.toContain("_embedTrail(");
  });

  it("G2: helper never reads err.message, dedupes per (site, code), and hard-caps", () => {
    const block = sliceBlock(TRAIL_BLOCK);
    expect(block).not.toMatch(/\.message/);
    expect(block).toContain("_embedTrailSeen.has(key)");
    expect(block).toContain("_embedTrailEmitted >= _EMBED_TRAIL_CAP");
    expect(block).toMatch(/try\s*\{[\s\S]*\}\s*catch/); // trail self-guards
  });

  it("G2: emits at most 6 lines and repeats are dropped", () => {
    const { warns, stub } = captureConsole();
    const trail = loadTrail(stub);
    for (let i = 0; i < 12; i++) {
      const err = Object.assign(new Error("USER_SECRET_TEXT"), { code: `E${i}` });
      const line = trail(`site${i}`, err);
      if (line) warns.push(line);
    }
    expect(warns.length).toBe(6);
    expect(warns.join(" ")).not.toContain("USER_SECRET_TEXT");
    // Duplicate (site, code) is suppressed even before the cap.
    const again = loadTrail(captureConsole().stub);
    expect(again("dup", { code: "X" })).toContain("degraded dup (X)");
    expect(again("dup", { code: "X" })).toBeNull();
  });

  it("G3 BEHAVIOUR: kill() throwing must not throw, and both attempts report", () => {
    const { warns, stub } = captureConsole();
    const killChildHard = loadKillChildHard(stub);
    const seenSignals = [];
    const fakeChild = {
      kill(sig) {
        seenSignals.push(sig);
        const e = new Error("no such process");
        e.code = "ESRCH";
        throw e;
      },
      exitCode: null,
      signalCode: null,
    };
    expect(() => killChildHard(fakeChild)).not.toThrow();
    expect(seenSignals).toEqual(["SIGTERM", "SIGKILL"]); // both still attempted
    const joined = warns.join(" | ");
    expect(joined).toContain("degraded killChildHard/term (ESRCH)");
    expect(joined).toContain("degraded killChildHard/sigkill-escalation (ESRCH)");
    expect(joined).not.toContain("no such process"); // message never echoed
  });
});
