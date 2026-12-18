"use strict";
/**
 * AM-004d — a11y channel health source in getSystemOverview (sandbox repo)
 * Follows r78-system-overview-fusion conventions: pure injected probes, zero
 * system calls, fixture-free.
 *
 *   C1 channel source omitted / non-function ⇒ unavailable (no crash), fused call ok
 *   C2 healthy getChannelStats() shape ⇒ ok + derived per-channel totals + raw calls
 *   C3 stats fn throws ⇒ error (fail-soft), other sources still fused
 *   C4 stats fn hangs ⇒ timeout-raced, never awaited forever
 *   C5 summary shape UNCHANGED when channel source present (R78 G2 contract)
 *   C6 defensive: malformed stats object (calls missing / non-numeric) ⇒ ok with zeroed totals
 *   C7 mixin wiring — a11y-tools.js passes a11yChannelStats through when bridge has getChannelStats
 */
const fs = require("fs");
const path = require("path");

const ROOT = path.resolve(__dirname, "..", "..", "..");
const { getSystemOverview } = require(path.join(ROOT, "src", "tools", "system-overview"));

const okGetWindows = async () => ({
  success: true,
  windows: [{ title: "Terminal" }],
});
const okA11y = async () => ({ success: true, elements: 3, tree: "@e1 window" });

// Realistic getChannelStats() payload from the windows dual-channel bridge (AM-004c).
const okChannelStats = async () => ({
  channel: "helper",
  upMs: 45_000,
  calls: {
    "snapshot:helper": { n: 8, ms: 2632, err: 1, avgMs: 329 },
    "snapshot:ps": { n: 2, ms: 9000, err: 0, avgMs: 4500 },
    "health:helper": { n: 10, ms: 20, err: 0, avgMs: 2 },
  },
  recent: [{ op: "snapshot", channel: "helper", ms: 329, ok: true }],
});
const throwingStats = async () => {
  throw new Error("stats boom");
};
const hungStats = () => new Promise(() => {});

async function withCdpClosed(fn) {
  const cdpStatePath = require.resolve(path.join(ROOT, "src", "tools", "cdp-state.js"));
  const cached = require.cache[cdpStatePath];
  delete require.cache[cdpStatePath];
  const real = require(cdpStatePath);
  const origOpen = real.isCDPPortOpen;
  real.isCDPPortOpen = async () => false;
  const cdpBrowserPath = require.resolve(path.join(ROOT, "src", "tools", "cdp-browser.js"));
  const cb = require.cache[cdpBrowserPath]?.exports;
  const origCbOpen = cb ? cb.isCDPPortOpen : undefined;
  if (cb) cb.isCDPPortOpen = real.isCDPPortOpen;
  return Promise.resolve()
    .then(fn)
    .finally(() => {
      real.isCDPPortOpen = origOpen;
      if (cb && origCbOpen) cb.isCDPPortOpen = origCbOpen;
      if (cached) require.cache[cdpStatePath] = cached;
      else delete require.cache[cdpStatePath];
    });
}

describe("AM-004d a11y channel health source", () => {
  test("C1: omitted ⇒ unavailable with reason, fused call still succeeds", async () => {
    const r = await withCdpClosed(() =>
      getSystemOverview({ getWindows: okGetWindows, a11ySnapshot: okA11y, timeoutMs: 300 }),
    );
    expect(r.success).toBe(true);
    expect(r.sources.a11yChannel).toEqual({ status: "unavailable", reason: "no-channel-stats" });
    expect(r.sources.desktop.status).toBe("ok");
    expect(r.sources.a11y.status).toBe("ok");
  });

  test("C2: healthy stats ⇒ ok, derived per-channel totals, raw calls passthrough", async () => {
    const r = await withCdpClosed(() =>
      getSystemOverview({
        getWindows: okGetWindows,
        a11ySnapshot: okA11y,
        a11yChannelStats: okChannelStats,
        timeoutMs: 300,
      }),
    );
    const c = r.sources.a11yChannel;
    expect(c.status).toBe("ok");
    expect(c.channel).toBe("helper");
    expect(c.upMs).toBe(45_000);
    expect(c.totalCalls).toBe(20); // 8+2+10
    expect(c.errCalls).toBe(1);
    expect(c.totals.helper).toEqual({ n: 18, err: 1, avgMs: 147 }); // (2632+20)/18 = 147.3
    expect(c.totals.ps).toEqual({ n: 2, err: 0, avgMs: 4500 });
    expect(c.calls["snapshot:helper"].n).toBe(8); // raw map kept for dashboards
  });

  test("C3: throwing stats fn ⇒ error source, fused call unaffected", async () => {
    const r = await withCdpClosed(() =>
      getSystemOverview({
        getWindows: okGetWindows,
        a11ySnapshot: okA11y,
        a11yChannelStats: throwingStats,
        timeoutMs: 300,
      }),
    );
    expect(r.success).toBe(true);
    expect(r.sources.a11yChannel.status).toBe("error");
    expect(r.sources.a11yChannel.error).toBe("stats boom");
    expect(r.sources.desktop.status).toBe("ok");
  });

  test("C4: hung stats fn ⇒ timeout-raced", async () => {
    const r = await withCdpClosed(() =>
      getSystemOverview({
        getWindows: okGetWindows,
        a11ySnapshot: okA11y,
        a11yChannelStats: hungStats,
        timeoutMs: 150,
      }),
    );
    expect(r.success).toBe(true);
    expect(r.sources.a11yChannel.status).toBe("timeout");
  });

  test("C5: summary shape UNCHANGED when channel source present (R78 G2 contract)", async () => {
    const r = await withCdpClosed(() =>
      getSystemOverview({
        getWindows: okGetWindows,
        a11ySnapshot: okA11y,
        a11yChannelStats: okChannelStats,
        timeoutMs: 300,
      }),
    );
    expect(Object.keys(r.summary).sort()).toEqual(["a11y", "browserTabs", "browserWindows", "desktopWindows"]);
  });

  test("C6: defensive — malformed payload (no calls / non-numeric) ⇒ ok with zeroed totals", async () => {
    const r = await withCdpClosed(() =>
      getSystemOverview({
        getWindows: okGetWindows,
        a11yChannelStats: async () => ({ channel: "ps", upMs: "not-a-number" }),
        timeoutMs: 300,
      }),
    );
    const c = r.sources.a11yChannel;
    expect(c.status).toBe("ok");
    expect(c.channel).toBe("ps");
    expect(c.upMs).toBe(0);
    expect(c.totalCalls).toBe(0);
    expect(c.totals).toEqual({});
    // non-object return ⇒ explicit error, never ok-with-garbage
    const r2 = await withCdpClosed(() =>
      getSystemOverview({
        getWindows: okGetWindows,
        a11yChannelStats: async () => 42,
        timeoutMs: 300,
      }),
    );
    expect(r2.sources.a11yChannel.status).toBe("error");
  });

  test("C7: mixin wiring — a11y-tools.js passes bridge.getChannelStats when present", () => {
    const mix = fs.readFileSync(path.join(ROOT, "src", "tool-handlers", "a11y-tools.js"), "utf8");
    expect(mix).toContain("a11yChannelStats:");
    expect(mix).toContain("this._a11yBridge.getChannelStats");
    // runtime proof: a bridge WITH getChannelStats flows into the overview source
    const { ToolExecutor } = require(path.join(ROOT, "src", "tool-executor.js"));
    const ex = Object.create(ToolExecutor.prototype);
    ex._a11yBridge = {
      getChannelStats: () => ({ channel: "helper", upMs: 5, calls: {}, recent: [] }),
    };
    ex._getWindows = okGetWindows;
    ex._a11ySnapshot = okA11y;
    return withCdpClosed(async () => {
      const r = await ex._getSystemOverview();
      expect(r.success).toBe(true);
      expect(r.sources.a11yChannel.status).toBe("ok");
      expect(r.sources.a11yChannel.channel).toBe("helper");
      // bridge WITHOUT getChannelStats ⇒ unavailable, not a crash (macOS / PS-only)
      const ex2 = Object.create(ToolExecutor.prototype);
      ex2._a11yBridge = { snapshot: okA11y };
      ex2._getWindows = okGetWindows;
      ex2._a11ySnapshot = okA11y;
      const r2 = await ex2._getSystemOverview();
      expect(r2.sources.a11yChannel).toEqual({ status: "unavailable", reason: "no-channel-stats" });
    });
  });
});
