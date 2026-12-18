/**
 * r253 — STARTUP BUDGET (launch readiness: cold-start instrumentation)
 * ====================================================================
 * src/runtime/startup-timing.js is the single owner of the three user-facing
 * cold-start milestones and of the ONE JSON line they print:
 *   windowShownMs / chatInputFocusableMs / providerChainReadyMs
 *   + topContributors (<=5, sorted desc) + missing[].
 *
 * What these tests pin (all WITHOUT a live app — deterministic, injected clock):
 *   U1 all three milestones -> exactly ONE line, reason=all-milestones, missing=[]
 *   U2 deadline reached with milestones absent -> still ONE line, and it NAMES them
 *      in missing[] (a silent PASS is the regression this file exists to stop)
 *   U3 a late mark after the line was flushed emits NOTHING (one line per boot)
 *   U4 topContributors: capped at 5, sorted desc, rounded to 0.1ms
 *   U5 unknown milestone is ignored loudly, never silently recorded
 *   U6 YOY_STARTUP_BUDGET=0 style disable -> zero output
 *   U7 the renderer probe waits for the composer and marks it (false,false,true)
 *   U8 the renderer probe that never becomes ready times out as false (missing stays)
 *   U9 the injected renderer probe is valid JS and targets #message-input
 */

import { describe, expect, it } from "vitest";

const ROOT = new URL("../../../", import.meta.url).pathname;
const M = await import(`${ROOT}src/runtime/startup-timing.js`).then((m) => m.default || m);

function fakeClock() {
  let t = 0;
  return {
    now: () => t,
    advance: (ms) => {
      t += ms;
    },
  };
}

function captureSink() {
  const lines = [];
  return { lines, sink: (line) => lines.push(line) };
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

describe("r253 startup-budget units", () => {
  it("U1: three milestones emit exactly one JSON line with all three numbers", () => {
    const { now, advance } = fakeClock();
    const { lines, sink } = captureSink();
    const tm = M.createStartupTiming({ now, sink, deadlineMs: 10000 });

    advance(120);
    tm.mark("windowShown");
    advance(180);
    tm.mark("chatInputFocusable");
    advance(90);
    tm.mark("providerChainReady");

    expect(lines).toHaveLength(1);
    const payload = JSON.parse(lines[0]);
    expect(payload.event).toBe("startup-budget");
    expect(payload.reason).toBe("all-milestones");
    expect(payload.windowShownMs).toBe(120);
    expect(payload.chatInputFocusableMs).toBe(300);
    expect(payload.providerChainReadyMs).toBe(390);
    expect(payload.missing).toEqual([]);
    expect(lines[0]).not.toContain("\n");
  });

  it("U2: deadline with no milestones still prints one line that NAMES what is missing", async () => {
    const { lines, sink } = captureSink();
    const tm = M.createStartupTiming({ sink, deadlineMs: 20 });
    await sleep(60);

    expect(lines).toHaveLength(1);
    const payload = JSON.parse(lines[0]);
    expect(payload.reason).toBe("deadline");
    expect(payload.missing).toEqual(["windowShown", "chatInputFocusable", "providerChainReady"]);
    expect(payload.windowShownMs).toBeNull();
  });

  it("U3: a mark after the flush never produces a second line", async () => {
    const { lines, sink } = captureSink();
    const tm = M.createStartupTiming({ sink, deadlineMs: 20 });
    await sleep(60);
    tm.mark("windowShown");
    tm.mark("chatInputFocusable");
    tm.mark("providerChainReady");
    expect(lines).toHaveLength(1);
    expect(tm.emitted).toBe(true);
  });

  it("U4: topContributors is capped at 5, sorted slowest-first, rounded to 0.1ms", () => {
    const { now, advance } = fakeClock();
    const { lines, sink } = captureSink();
    const tm = M.createStartupTiming({ now, sink, deadlineMs: 10000 });

    const phases = [
      ["init-core", 11.2345],
      ["account-system", 420.5],
      ["comm-phase1", 130.04],
      ["boot-config", 7],
      ["prewarm", 64.66],
      ["tray", 2],
      ["ipc-band", 33.3],
    ];
    for (const [name, ms] of phases) {
      tm.phaseStart(name);
      advance(ms);
      tm.phaseEnd(name);
    }
    tm.mark("windowShown");
    tm.mark("chatInputFocusable");
    tm.mark("providerChainReady");

    const payload = JSON.parse(lines[0]);
    expect(payload.topContributors).toHaveLength(5);
    expect(payload.topContributors.map((c) => c.phase)).toEqual([
      "account-system",
      "comm-phase1",
      "prewarm",
      "ipc-band",
      "init-core",
    ]);
    const ms = payload.topContributors.map((c) => c.ms);
    expect(ms).toEqual([...ms].sort((a, b) => b - a));
    expect(payload.topContributors[0].ms).toBe(420.5);
  });

  it("U5: an unknown milestone is ignored and warned about, never recorded", () => {
    const { now } = fakeClock();
    const { lines, sink } = captureSink();
    const warnings = [];
    const originalWarn = console.warn;
    console.warn = (...args) => warnings.push(args.join(" "));
    try {
      const tm = M.createStartupTiming({ now, sink, deadlineMs: 10000 });
      expect(tm.mark("windowVisible")).toBeNull();
      expect(warnings.join("\n")).toContain("unknown milestone ignored: windowVisible");
      expect(lines).toHaveLength(0);
    } finally {
      console.warn = originalWarn;
    }
  });

  it("U6: disabled instrumentation prints nothing, but marks stay inspectable", () => {
    const { now, advance } = fakeClock();
    const { lines, sink } = captureSink();
    const tm = M.createStartupTiming({ now, sink, deadlineMs: 10, enabled: false });
    advance(55);
    tm.mark("windowShown");
    tm.mark("chatInputFocusable");
    tm.mark("providerChainReady");

    expect(lines).toHaveLength(0); // YOY_STARTUP_BUDGET=0 -> zero stdout noise
    const snap = tm.snapshot("manual");
    expect(snap.windowShownMs).toBe(55); // discarded, not lost: still inspectable
    expect(snap.missing).toEqual([]);
  });

  it("U7: chat-input probe marks the milestone once the composer is actually ready", async () => {
    const { now } = fakeClock();
    const { lines, sink } = captureSink();
    const tm = M.createStartupTiming({ now, sink, deadlineMs: 10000 });
    const answers = [false, false, true];
    let calls = 0;
    const webContents = {
      isDestroyed: () => false,
      executeJavaScript: async () => {
        const answer = answers[Math.min(calls, answers.length - 1)];
        calls += 1;
        return answer;
      },
    };

    const ready = await M.watchChatInput(webContents, tm, { timeoutMs: 3000 });
    expect(ready).toBe(true);
    expect(calls).toBe(3);

    tm.mark("windowShown");
    tm.mark("providerChainReady");
    const payload = JSON.parse(lines[0]);
    expect(payload.chatInputFocusableMs).not.toBeNull();
    expect(payload.missing).toEqual([]);
  });

  it("U8: a composer that never becomes ready times out as false and stays in missing[]", async () => {
    const { now } = fakeClock();
    const { lines, sink } = captureSink();
    const tm = M.createStartupTiming({ now, sink, deadlineMs: 10000 });
    const webContents = { isDestroyed: () => false, executeJavaScript: async () => false };

    const ready = await M.watchChatInput(webContents, tm, { timeoutMs: 60 });
    expect(ready).toBe(false);
    expect(lines).toHaveLength(0);
    expect(tm.snapshot("manual").missing).toContain("chatInputFocusable");
  });

  it("U9: the injected renderer probe is valid JS and targets the chat composer", () => {
    expect(() => new Function(`return ${M.CHAT_INPUT_PROBE_JS}`)).not.toThrow();
    expect(M.CHAT_INPUT_PROBE_JS).toContain('getElementById("message-input")');
    expect(M.MILESTONES).toEqual(["windowShown", "chatInputFocusable", "providerChainReady"]);
  });
});
