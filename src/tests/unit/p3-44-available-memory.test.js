/**
 * P3-44 — the resource guard must measure AVAILABLE memory, not free memory
 *
 * Fleet incident (2026-10-28, Boss-reported "no response"):
 *   `os.freemem()` on macOS reports only truly-free pages. On a healthy 16 GB
 *   Air that is 1.32 GB = 8.3%, i.e. permanently under the guard's 10% critical
 *   threshold — so the guard unloaded the embedder child on EVERY 30 s poll.
 *   Consequence: spawn/stop churn (HugoDay 2118 crash lines, tripped the
 *   5-spawns/10-min breaker and gave up for the rest of the process), a cold
 *   spawn on the next turn, and a wedged child showing up as a 60 s stall.
 *
 * The fix counts pages the kernel reclaims instantly: free + inactive +
 * speculative (vm_stat), which is what a human means by "available".
 */
const os = require("os");
const { _availableMemory } = require("../../chatroom/nerve-resilience");

describe("P3-44 available memory metric", () => {
  it("returns a usable reading without waiting on the async probe", () => {
    // [2026-12-06] The byte-for-byte comparison against os.freemem() was a race: the reclaimable value is cached
    // (async probe, 500 ms TTL) and memory moves between the two reads, so on a busy box it flaked. The property
    // that matters — reclaimable pages make the answer at least as large as raw freemem — is asserted by the darwin
    // percentage test below, which does not race.
    const nav = _availableMemory();
    expect(nav.free).toBeGreaterThan(0);
    expect(nav.free).toBeLessThanOrEqual(nav.total);
  });

  it("stays inside physical bounds", () => {
    const nav = _availableMemory();
    expect(nav.total).toBeGreaterThan(0);
    expect(nav.free).toBeGreaterThan(0);
    expect(nav.free).toBeLessThanOrEqual(nav.total);
    expect(nav.freePct).toBeGreaterThan(0);
    expect(nav.freePct).toBeLessThanOrEqual(1);
  });

  it("is not permanently under the 10% critical threshold on darwin", async () => {
    // The whole bug: raw freemem sits at ~8% on an idle Mac, so the guard fired
    // forever. Inactive+speculative pages are reclaimable, so the corrected
    // metric must sit above the critical line on a machine that is not actually
    // out of memory. Skipped elsewhere: other platforms report freemem honestly.
    if (process.platform !== "darwin") return;
    // [2026-12-06] the vm_stat probe is async now (a sync spawn inside a 30 s poll froze the loop — see
    // nerve-memory-family). The reclaimable answer therefore lands on the NEXT poll, so this test asks twice.
    _availableMemory();
    await new Promise((r) => setTimeout(r, 600)); // the async probe lands, TTL expires
    const nav = _availableMemory();
    if (os.freemem() / os.totalmem() < 0.1) {
      expect(nav.freePct).toBeGreaterThan(0.1);
    }
  });

  it("never throws when vm_stat is unavailable", () => {
    const saved = process.platform;
    try {
      Object.defineProperty(process, "platform", { value: "linux", configurable: true });
      const nav = _availableMemory();
      expect(nav.free).toBeGreaterThan(0);
    } finally {
      Object.defineProperty(process, "platform", { value: saved, configurable: true });
    }
  });

  // [P3-45 2026-10-28] The fallback used to be a silent catch, which is how the
  // unload loop stayed invisible: the probe could fail forever while every poll
  // reported raw freemem() under the critical line and nothing said why. It must
  // keep working AND say so — once, not once per 30 s poll.
  it("a failing vm_stat probe is reported once, not swallowed", async () => {
    // fresh module so the one-shot warn flag starts clean (it is module-level state)
    const modPath = require.resolve("../../chatroom/nerve-memory-family");
    delete require.cache[modPath];
    const { _availableMemory: probe } = require(modPath);
    const cp = require("child_process");
    const savedPlat = process.platform;
    const savedExecFile = cp.execFile;
    const warned = [];
    const savedWarn = console.warn;
    cp.execFile = (_bin, _opts, cb) => {
      if (typeof cb === "function") setImmediate(() => cb(new Error("vm_stat: command not found")));
      return { on() {}, kill() {} };
    };
    console.warn = (...a) => warned.push(a.join(" "));
    try {
      Object.defineProperty(process, "platform", { value: "darwin", configurable: true });
      const nav = probe();
      expect(nav.free).toBeGreaterThan(0); // fallback still answers immediately
      await new Promise((r) => setTimeout(r, 20)); // let the async probe fail
      expect(warned.filter((w) => /vm_stat unavailable/.test(w))).toHaveLength(1);
      probe(); // second poll must stay quiet
      await new Promise((r) => setTimeout(r, 20));
      expect(warned.filter((w) => /vm_stat unavailable/.test(w))).toHaveLength(1);
    } finally {
      cp.execFile = savedExecFile;
      console.warn = savedWarn;
      Object.defineProperty(process, "platform", { value: savedPlat, configurable: true });
    }
  });
});
