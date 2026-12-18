/**
 * [w1132a] Event-loop lag watch — freeze telemetry for the main process.
 *
 * WHY. The app has been frozen by main-thread blocking at least 8 times (TTS SAPI
 * `execFileSync(powershell)` was one proven cause, sandbox#2049). When it happens the
 * only evidence is "it felt stuck" — no timestamps, no duration, no idea which handle
 * was holding the loop. This module samples the event-loop delay histogram and, on a
 * spike, writes one structured line to the normal logger (so it lands in main.log
 * beside everything else) plus keeps a small in-memory ring for the diagnostics path.
 *
 * DESIGN RULES
 *  - `createLagWatch()` is PURE: no timers, no I/O, no globals. The timer shell is
 *    `startLagWatch()`, so the decision logic is unit-testable without a real freeze.
 *  - No new fs calls (the single-owner fs rules apply to this tree): records go to the
 *    logger, which already owns its own file transport.
 *  - Nothing here throws out of `start()` — telemetry must never be able to break boot.
 */

const KEEP_DEFAULT = 20;
const THRESHOLD_DEFAULT_MS = 1500; // below this the user does not notice; above it they do
const SAMPLE_DEFAULT_MS = 2000;
const RESOLUTION_DEFAULT_MS = 20;

/** Round to 1dp without `toFixed` string leaks. */
function r1(n) {
  return Math.round(n * 10) / 10;
}

/**
 * Collapse `process.getActiveResourcesInfo()` into {Timeout: 3, FSReqCallback: 1}.
 * A freeze breadcrumb is only actionable if you can see what was alive during it.
 */
function tallyResources(list) {
  const out = {};
  if (!Array.isArray(list)) return out;
  for (const name of list) {
    if (typeof name !== "string" || !name) continue;
    out[name] = (out[name] || 0) + 1;
  }
  return out;
}

/**
 * Pure watch core.
 * @param {{thresholdMs?:number, keep?:number, now?:()=>number}} [opts]
 */
function createLagWatch(opts = {}) {
  const thresholdMs = Number.isFinite(opts.thresholdMs) ? opts.thresholdMs : THRESHOLD_DEFAULT_MS;
  const keep = Number.isFinite(opts.keep) && opts.keep > 0 ? Math.floor(opts.keep) : KEEP_DEFAULT;
  const now = typeof opts.now === "function" ? opts.now : Date.now;

  const state = {
    samples: 0,
    count: 0, // spikes recorded
    worstMs: 0,
    lastSpikeAt: null,
    recent: [],
  };

  /** Human line — one per spike, greppable, no template-literal nesting. */
  function format(rec) {
    const res = Object.entries(rec.resources || {})
      .map(([k, v]) => k + "x" + v)
      .join(",");
    return (
      "[freeze] lag " +
      r1(rec.maxMs) +
      "ms (" +
      (rec.driftMs ? "drift " + r1(rec.driftMs) + "ms, " : "") +
      "p99 " +
      r1(rec.p99Ms) +
      "ms, mean " +
      r1(rec.meanMs) +
      "ms) rss " +
      rec.rssMb +
      "MB heap " +
      rec.heapMb +
      "MB uptime " +
      rec.uptimeS +
      "s" +
      (res ? " handles " + res : "")
    );
  }

  /**
   * Feed one histogram sample. Returns the record when this sample is a spike,
   * otherwise null. `state.samples` counts every feed so a caller can tell
   * "no spikes" apart from "never sampled".
   * @param {{maxMs:number, p99Ms:number, meanMs:number, rssMb:number, heapMb:number,
   *          resources?:string[]|object, uptimeS?:number}} sample
   */
  function evaluate(sample) {
    state.samples += 1;
    const s = sample || {};
    const rawMax = Number.isFinite(s.maxMs) ? s.maxMs : 0;
    if (rawMax > state.worstMs) state.worstMs = rawMax;
    if (!(rawMax >= thresholdMs)) return null;

    const rec = {
      at: new Date(now()).toISOString(),
      maxMs: r1(rawMax),
      p99Ms: r1(Number.isFinite(s.p99Ms) ? s.p99Ms : 0),
      meanMs: r1(Number.isFinite(s.meanMs) ? s.meanMs : 0),
      driftMs: r1(Number.isFinite(s.driftMs) ? s.driftMs : 0),
      rssMb: Math.round(Number.isFinite(s.rssMb) ? s.rssMb : 0),
      heapMb: Math.round(Number.isFinite(s.heapMb) ? s.heapMb : 0),
      uptimeS: Math.round(Number.isFinite(s.uptimeS) ? s.uptimeS : 0),
      resources: Array.isArray(s.resources) ? tallyResources(s.resources) : s.resources || {},
    };
    state.count += 1;
    state.lastSpikeAt = rec.at;
    state.recent.push(rec);
    if (state.recent.length > keep) state.recent.shift();
    return rec;
  }

  function snapshot() {
    return {
      thresholdMs,
      samples: state.samples,
      spikes: state.count,
      worstMs: r1(state.worstMs),
      lastSpikeAt: state.lastSpikeAt,
      recent: state.recent.slice(),
    };
  }

  return { evaluate, format, snapshot, thresholdMs };
}

/**
 * Timer shell. Two signals, because one is not enough:
 *
 *  - **drift** (primary): a repeating timer knows when it was due; `now - due` IS the
 *    block duration. Measured on this box: `monitorEventLoopDelay` reported a 2.4 s
 *    synchronous block as 31 ms (histogram windows at ~resolution), while drift on a
 *    250 ms timer reported 1250 ms for the same block. Drift is what actually catches
 *    the freeze class this module exists for.
 *  - **histogram** (secondary): catches sub-interval jitter drift cannot see.
 *
 * @param {{logger?:{warn?:Function, debug?:Function}, thresholdMs?:number,
 *          intervalMs?:number, resolutionMs?:number, keep?:number,
 *          monitorFactory?:Function}} [opts]
 * @returns {{stop:Function, snapshot:Function, watch:object}|null}
 */
function startLagWatch(opts = {}) {
  const logger = opts.logger || null;
  const intervalMs = Number.isFinite(opts.intervalMs) ? opts.intervalMs : SAMPLE_DEFAULT_MS;
  const resolutionMs = Number.isFinite(opts.resolutionMs) ? opts.resolutionMs : RESOLUTION_DEFAULT_MS;
  const watch = createLagWatch(opts);

  let monitor = null;
  let timer = null;
  let due = 0;
  try {
    const factory =
      typeof opts.monitorFactory === "function"
        ? opts.monitorFactory
        : () => {
            const { monitorEventLoopDelay } = require("node:perf_hooks");
            return monitorEventLoopDelay({ resolution: resolutionMs });
          };
    monitor = factory();
    if (monitor && typeof monitor.enable === "function") monitor.enable();
  } catch (e) {
    if (logger && logger.debug) logger.debug("[freeze] lag watch unavailable:", e && e.message);
    return null;
  }

  due = Date.now() + intervalMs;
  // [deep-audit w58] A suspension (laptop sleep) moves the clock by minutes. The old code advanced `due` by one
  // interval per tick, so after ONE such gap every later sample reported the same huge drift: Brian logged 1,192
  // [freeze] warnings, p50 1727 ms, from a single 962 s sleep. Resync on every tick; report a jump as a jump.
  const SUSPEND_JUMP_MS = 5 * 60 * 1000;
  timer = setInterval(() => {
    try {
      const t = Date.now();
      let drift = t - due;
      // Resync FIRST, so one long block can never poison the next sample.
      due = t + intervalMs;
      if (drift > SUSPEND_JUMP_MS) {
        // Not a block: the clock moved while this process was suspended. Say so once, do not count it as a freeze.
        if (logger && logger.debug)
          logger.debug(`[freeze] clock jump ${Math.round(drift)}ms (suspend/resume) — telemetry resynced`);
        drift = 0;
      }
      if (due < t) due = t + intervalMs; // resync after a long block (no compounding)
      const histMax = monitor && Number.isFinite(monitor.max) ? monitor.max / 1e6 : 0;
      const sample = {
        maxMs: Math.max(drift > 0 ? drift : 0, histMax),
        p99Ms: monitor && typeof monitor.percentile === "function" ? monitor.percentile(99) / 1e6 : 0,
        meanMs: monitor && Number.isFinite(monitor.mean) ? monitor.mean / 1e6 : 0,
        driftMs: drift > 0 ? drift : 0,
        rssMb: process.memoryUsage().rss / (1024 * 1024),
        heapMb: process.memoryUsage().heapUsed / (1024 * 1024),
        uptimeS: process.uptime(),
        resources: typeof process.getActiveResourcesInfo === "function" ? process.getActiveResourcesInfo() : [],
      };
      const rec = watch.evaluate(sample);
      if (monitor && typeof monitor.reset === "function") monitor.reset();
      if (rec && logger && logger.warn) logger.warn(watch.format(rec));
    } catch (e) {
      // Telemetry never escalates: a broken sample must not become a broken loop.
      if (logger && logger.debug) logger.debug("[freeze] sample failed:", e && e.message);
    }
  }, intervalMs);
  if (timer && typeof timer.unref === "function") timer.unref();

  return {
    watch,
    snapshot: () => watch.snapshot(),
    stop: () => {
      try {
        if (timer) clearInterval(timer);
        if (monitor && typeof monitor.disable === "function") monitor.disable();
      } catch (e) {
        // stop() is idempotent, but it must never throw into a quit handler.
        if (logger && logger.debug) logger.debug("[freeze] stop failed:", e && e.message);
      }
      timer = null;
      monitor = null;
    },
  };
}

module.exports = {
  createLagWatch,
  startLagWatch,
  tallyResources,
  THRESHOLD_DEFAULT_MS,
  SAMPLE_DEFAULT_MS,
};
