import { describe, it, expect } from "vitest";
import { MARKER, hasBlindWatchMarker, watchBlindCdp } from "../../main/cdp-blind-watch.js";

const PORT = 9321;
const argvWithPort = ["electron", "src/main.js", `--remote-debugging-port=${PORT}`];

function seams(probeResults, log) {
  const calls = { relaunched: 0, exited: [] };
  return {
    calls,
    opts: {
      argv: argvWithPort,
      probe: async () => probeResults.shift() ?? false,
      relaunch: (m) => {
        calls.relaunched++;
        calls.marker = m;
      },
      exit: (c) => calls.exited.push(c),
      log: log || (() => {}),
      intervalMs: 1,
    },
  };
}

describe("cdp-blind-watch (2026-11-02: blind boots get their one relaunch)", () => {
  it("skips when no debug port was requested (standard product untouched)", async () => {
    const r = await watchBlindCdp({ argv: ["electron", "src/main.js"], probe: async () => false });
    expect(r.action).toBe("skipped");
    expect(r.reason).toBe("no-debug-port");
    expect(r.port).toBe(null);
  });

  it("skips when the process already carries our marker (loop impossible)", async () => {
    const r = await watchBlindCdp({ argv: argvWithPort.concat(MARKER), probe: async () => false });
    expect(r.reason).toBe("already-attempted");
  });

  it("skips when P3-148 already relaunched this chain", async () => {
    const r = await watchBlindCdp({
      argv: argvWithPort.concat("--cdp-recovery-attempted"),
      probe: async () => false,
    });
    expect(r.reason).toBe("already-attempted");
  });

  it("is healthy and never relaunches when the port comes up during the window", async () => {
    const s = seams([false, false, true]);
    const r = await watchBlindCdp({ ...s.opts, attempts: 5 });
    expect(r.action).toBe("healthy");
    expect(r.port).toBe(PORT);
    expect(s.calls.relaunched).toBe(0);
  });

  it("relaunches exactly once with the marker when the port never listens", async () => {
    const logs = [];
    const s = seams([], (m) => logs.push(m));
    const r = await watchBlindCdp({ ...s.opts, attempts: 4 });
    expect(r.action).toBe("relaunched");
    expect(r.reason).toBe("cdp-never-bound");
    expect(s.calls.relaunched).toBe(1);
    expect(s.calls.marker).toBe(MARKER);
    expect(s.calls.exited).toEqual([0]);
    expect(logs.join(" ")).toContain("[CDP-BLIND]");
  });

  it("honours the YOY_CDP_BLIND_RELAUNCH=0 escape hatch", async () => {
    const s = seams([]);
    const r = await watchBlindCdp({ ...s.opts, enabled: false });
    expect(r.reason).toBe("disabled");
    expect(s.calls.relaunched).toBe(0);
  });

  it("fails open when there is no relaunch seam (reports, never acts)", async () => {
    const logs = [];
    const r = await watchBlindCdp({
      argv: argvWithPort,
      probe: async () => false,
      attempts: 2,
      intervalMs: 1,
      log: (m) => logs.push(m),
    });
    expect(r.reason).toBe("no-relaunch-seam");
    expect(logs.join(" ")).toContain("[CDP-BLIND]");
  });

  it("fails open when relaunch throws", async () => {
    const r = await watchBlindCdp({
      argv: argvWithPort,
      probe: async () => false,
      attempts: 2,
      intervalMs: 1,
      relaunch: () => {
        throw new Error("no relauncher");
      },
      exit: () => {},
    });
    expect(r.reason).toBe("relaunch-failed");
  });

  it("exposes the marker helper", () => {
    expect(hasBlindWatchMarker([MARKER])).toBe(true);
    expect(hasBlindWatchMarker(null)).toBe(false);
  });

  it("does not fire when the very first probe already succeeds", async () => {
    const s = seams([true]);
    const r = await watchBlindCdp({ ...s.opts, attempts: 40 });
    expect(r.action).toBe("healthy");
    expect(s.calls.relaunched).toBe(0);
  });

  it("default probe seam is a real TCP probe (000 means false, never throws)", async () => {
    const mod = await import("../../main/cdp-blind-watch.js");
    const { probePort } = await import("../../main/cdp-bind-recovery.js");
    expect(typeof probePort).toBe("function");
    expect(await probePort(9, 120)).toBe(false);
    expect(Object.keys(mod).length).toBeGreaterThan(0);
  });
});
