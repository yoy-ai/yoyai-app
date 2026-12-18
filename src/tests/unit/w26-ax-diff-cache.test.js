/**
 * [W26 2026-10-17 AX-DIFF-CACHE] — Read-through snapshot cache regression lock
 *
 * Behaviour locked by this suite (companion to W25 cooldown reform):
 *   1. snapshot() with same key within TTL returns cached tree — NO re-exec
 *   2. snapshot() with different key (app/depth/interactive) re-scans
 *   3. click() invalidates — next snapshot re-scans even within TTL
 *   4. type() invalidates — same
 *   5. forceRefresh bypasses cache
 *   6. getCacheStats() observability counters track hits/misses
 *   7. TTL expiry naturally re-scans (existing _cacheValid semantics)
 *   8. Source guards: W19 polling loop must pass forceRefresh (stale-tree spin bug)
 */
const { describe, it, expect } = global;
const fs = require("fs");
const path = require("path");
const { A11yBridge } = require("../../tools/a11y-bridge");

const TREE = (label) => ({
  role: "AXWindow",
  label,
  children: [{ role: "AXButton", label: "OK", ref: "@e1" }],
});

function createBridge(callLog) {
  const b = new A11yBridge({ helperPath: "/test/a11y-tree", cacheTTL: 60000 });
  let n = 0;
  b._exec = async () => {
    callLog.push(++n);
    return JSON.stringify(TREE("scan-" + n));
  };
  return b;
}

describe("W26: AX snapshot read-through diff cache", () => {
  it("same key within TTL serves cache — helper spawns once", async () => {
    const calls = [];
    const b = createBridge(calls);
    const t1 = await b.snapshot({ app: "Safari" });
    const t2 = await b.snapshot({ app: "Safari" });
    expect(calls.length).toBe(1); // no re-scan
    expect(t2).toEqual(t1);
    expect(b._cacheHits).toBe(1);
    expect(b._cacheMisses).toBe(1);
  });

  it("different key (depth) re-scans", async () => {
    const calls = [];
    const b = createBridge(calls);
    await b.snapshot({ app: "Safari" });
    await b.snapshot({ app: "Safari", depth: 8 });
    expect(calls.length).toBe(2);
  });

  it("different key (interactive) re-scans", async () => {
    const calls = [];
    const b = createBridge(calls);
    await b.snapshot({ app: "Safari" });
    await b.snapshot({ app: "Safari", interactive: true });
    expect(calls.length).toBe(2);
  });

  it("click() invalidates — next snapshot re-scans within TTL", async () => {
    const calls = [];
    const b = createBridge(calls);
    b._exec = async (args) => {
      // click commands return a JSON result, snapshots return trees
      if (args[0] === "click") return JSON.stringify({ success: true });
      calls.push(args.join(" "));
      return JSON.stringify(TREE("scan"));
    };
    await b.snapshot({ app: "Notes" });
    expect(calls.length).toBe(1);
    await b.click("@e1", { app: "Notes" });
    await b.snapshot({ app: "Notes" });
    expect(calls.length).toBe(2); // invalidated → re-scan
  });

  it("type() invalidates — next snapshot re-scans within TTL", async () => {
    const calls = [];
    const b = createBridge(calls);
    b._exec = async (args) => {
      if (args[0] === "type") return JSON.stringify({ success: true });
      calls.push(args.join(" "));
      return JSON.stringify(TREE("scan"));
    };
    await b.snapshot({ app: "Notes" });
    await b.type("@e2", "hello", { app: "Notes" });
    await b.snapshot({ app: "Notes" });
    expect(calls.length).toBe(2);
  });

  it("forceRefresh bypasses cache", async () => {
    const calls = [];
    const b = createBridge(calls);
    await b.snapshot({ app: "Safari" });
    await b.snapshot({ app: "Safari", forceRefresh: true });
    expect(calls.length).toBe(2);
  });

  it("getCacheStats() reports hits/misses/hitRate", async () => {
    const b = createBridge([]);
    await b.snapshot({ app: "A" }); // miss
    await b.snapshot({ app: "A" }); // hit
    await b.snapshot({ app: "A" }); // hit
    const s = b.getCacheStats();
    expect(s.hits).toBe(2);
    expect(s.misses).toBe(1);
    expect(s.hitRate).toBeCloseTo(0.667, 2);
    expect(s.key).toBe("A||5|0");
  });

  it("TTL expiry re-scans (existing semantics preserved)", async () => {
    const calls = [];
    const b = new A11yBridge({ helperPath: "/test/a11y-tree", cacheTTL: 30 });
    let n = 0;
    b._exec = async () => {
      calls.push(++n);
      return JSON.stringify(TREE("scan"));
    };
    await b.snapshot({ app: "X" });
    await new Promise((r) => setTimeout(r, 60));
    await b.snapshot({ app: "X" });
    expect(calls.length).toBe(2);
  });

  it("invalidation keeps _snapshotCache (ref clicks still valid) but zeroes expiry", async () => {
    const b = createBridge([]);
    await b.snapshot({ app: "Y" });
    b._invalidateCache("test");
    expect(b._snapshotCache).not.toBeNull(); // ref validity preserved
    expect(b._cacheValid()).toBe(false); // but read-through must re-scan
  });
});

describe("W26: source-level guards", () => {
  const bridgeSrc = fs.readFileSync(path.join(__dirname, "..", "..", "tools", "a11y-bridge.js"), "utf8");
  const toolsSrc = fs.readFileSync(path.join(__dirname, "..", "..", "tool-handlers", "a11y-tools.js"), "utf8");
  let defsSrc = fs.readFileSync(path.join(__dirname, "..", "..", "tool-handlers", "tool-definitions.js"), "utf8"); // [AME u210] facade
  for (const f of fs.readdirSync(path.join(__dirname, "..", "..", "tool-handlers", "tool-definitions"))) {
    if (f.endsWith(".js"))
      defsSrc += fs.readFileSync(path.join(__dirname, "..", "..", "tool-handlers", "tool-definitions", f), "utf8");
  }

  it("snapshot() implements read-through before _exec", () => {
    expect(bridgeSrc).toMatch(/_cacheValid\(\) && this\._cacheKey === key/);
  });

  it("click and type both invalidate cache", () => {
    expect(bridgeSrc).toMatch(/_invalidateCache\(['\"]click['\"]\)/);
    expect(bridgeSrc).toMatch(/_invalidateCache\(['\"]type['\"]\)/);
  });

  it("W19 polling loop passes forceRefresh (prevents stale-tree spin)", () => {
    // The polling branch inside _a11yFind must force fresh scans
    const pollingSection = toolsSrc.slice(
      toolsSrc.indexOf("W26] forceRefresh: polling exists"),
      toolsSrc.indexOf("W26] forceRefresh: polling exists") + 500,
    );
    expect(pollingSection).toContain("forceRefresh: true");
  });

  it("tool definition exposes forceRefresh to agents", () => {
    expect(defsSrc).toMatch(/forceRefresh[\s\S]{0,200}Bypass the 2s snapshot cache/);
  });

  it("getCacheStats observability exists", () => {
    expect(bridgeSrc).toContain("getCacheStats()");
  });
});
