/**
 * A freeze watcher that reports a permanent freeze is worse than none: it buries the real one. After a laptop sleep
 * the old shell advanced `due` by one interval per tick, so a single 962 s gap made every later sample report ~1.7 s
 * of lag — Brian's log carried 1,192 `[freeze]` warnings with p50 1727 ms from that one event.
 *
 * These tests drive the timer shell with a fake clock: normal ticks must stay quiet, one suspension-sized gap must be
 * reported as a clock jump once, and the samples after it must be clean.
 */
import { describe, it, expect, afterEach } from "vitest";
import { createRequire } from "node:module";
import path from "node:path";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");
const require_ = createRequire(import.meta.url);
const { startLagWatch } = require_(path.join(ROOT, "src/runtime/util/event-loop-lag-watch.js"));

let restore = [];
afterEach(() => {
  for (const fn of restore.reverse()) fn();
  restore = [];
});

function harness() {
  let now = 1_000_000;
  let tick = null;
  const realSetInterval = global.setInterval;
  const realClearInterval = global.clearInterval;
  const realNow = Date.now;
  global.setInterval = (fn) => {
    tick = fn;
    return { unref() {} };
  };
  global.clearInterval = () => {};
  Date.now = () => now;
  restore.push(() => (global.setInterval = realSetInterval));
  restore.push(() => (global.clearInterval = realClearInterval));
  restore.push(() => (Date.now = realNow));

  const lines = [];
  const w = startLagWatch({
    logger: { warn: (m) => lines.push({ kind: "warn", m }), debug: (m) => lines.push({ kind: "debug", m }) },
    intervalMs: 250,
    monitorFactory: () => ({ enable() {}, disable() {}, reset() {}, max: 1e6, mean: 1e6, percentile: () => 1e6 }),
  });
  const advance = (ms) => {
    now += ms;
    tick();
  };
  return { lines, advance, stop: () => w && w.stop && w.stop(), w };
}

describe("freeze telemetry cannot be poisoned by one suspension", () => {
  it("normal ticks produce no warning", () => {
    const h = harness();
    for (let i = 0; i < 10; i++) h.advance(250);
    expect(h.lines.filter((l) => l.kind === "warn")).toEqual([]);
    h.stop();
  });

  it("one suspension-sized gap is reported as a clock jump, not as a freeze", () => {
    const h = harness();
    h.advance(962_379); // the measured sleep
    const warns = h.lines.filter((l) => l.kind === "warn");
    const jumps = h.lines.filter((l) => /clock jump/.test(l.m));
    expect(jumps).toHaveLength(1);
    expect(warns).toHaveLength(0);
    h.stop();
  });

  it("samples AFTER a suspension are clean — the old bug reported the same lag forever", () => {
    const h = harness();
    h.advance(962_379);
    const before = h.lines.length;
    for (let i = 0; i < 20; i++) h.advance(250);
    expect(h.lines.length).toBe(before); // no new warns, no repeats
    h.stop();
  });
});
