/**
 * startup-timing.js — single owner of the COLD-START READINESS BUDGET.
 *
 * Measures — and only measures — the three milestones a user actually feels:
 *   (a) windowShownMs        — mainWindow.show() was really called
 *   (b) chatInputFocusableMs — #message-input present, enabled and laid out in the renderer
 *   (c) providerChainReadyMs — AI engine IPC + agent runtime wired, so chat can route
 *
 * It prints exactly ONE JSON line on stdout:
 *   {"event":"startup-budget","reason":"all-milestones","windowShownMs":812.3,...,
 *    "missing":[],"topContributors":[{"phase":"init-core","ms":402.1},...]}
 *
 * If a milestone never happens the line STILL prints at the deadline with the
 * milestone named in `missing[]` — loud, never a silent PASS (a silent PASS is how
 * a 4s boot regresses into a 9s boot unnoticed).
 *
 * This module never gates, delays or reorders boot: every hook is a mark.
 * Disable with YOY_STARTUP_BUDGET=0.
 */

const { performance } = require("node:perf_hooks");

const EVENT = "startup-budget";
const MILESTONES = Object.freeze(["windowShown", "chatInputFocusable", "providerChainReady"]);
const DEFAULT_DEADLINE_MS = 20000;
const DEFAULT_CHAT_PROBE_MS = 10000;
const CHAT_PROBE_INTERVAL_MS = 250;
const MAX_CONTRIBUTORS = 5;

// Renderer-side predicate: the chat composer exists, is interactive, and is painted.
// Injected as a string because it is evaluated in the renderer world.
const CHAT_INPUT_PROBE_JS = `(() => {
  const el = document.getElementById("message-input");
  if (!el || el.disabled || el.readOnly) return false;
  const box = el.getBoundingClientRect();
  return box.width > 0 && box.height > 0 && document.visibilityState === "visible";
})()`;

function processNowMs() {
  return performance.now();
}

function round1(value) {
  return Math.round(value * 10) / 10;
}

function warnOnce(state, key, message) {
  if (state.warned.has(key)) return;
  state.warned.add(key);
  console.warn(message);
}

/**
 * Factory with an injectable clock + sink so the budget is unit-testable
 * without an Electron process (no live app required to verify the units).
 */
function createStartupTiming({
  now = processNowMs,
  sink = null,
  deadlineMs = DEFAULT_DEADLINE_MS,
  enabled = process.env.YOY_STARTUP_BUDGET !== "0",
  label = "boot",
} = {}) {
  const write = sink || ((line) => console.log(line));
  const state = { warned: new Set() };
  const t0 = now();
  const marks = new Map();
  const phases = new Map();
  let emitted = false;
  let timer = null;

  function topContributors() {
    return [...phases.entries()]
      .filter(([, phase]) => phase.ms != null)
      .map(([name, phase]) => ({ phase: name, ms: round1(phase.ms) }))
      .sort((a, b) => b.ms - a.ms)
      .slice(0, MAX_CONTRIBUTORS);
  }

  function snapshot(reason) {
    const milestoneMs = {};
    for (const name of MILESTONES) {
      milestoneMs[`${name}Ms`] = marks.has(name) ? round1(marks.get(name)) : null;
    }
    return {
      event: EVENT,
      label,
      reason,
      pid: process.pid,
      emittedAtProcessMs: round1(now()),
      ...milestoneMs,
      missing: MILESTONES.filter((name) => !marks.has(name)),
      topContributors: topContributors(),
    };
  }

  function flush(reason) {
    if (emitted) return null;
    emitted = true;
    if (timer) {
      clearTimeout(timer);
      timer = null;
    }
    const payload = snapshot(reason);
    if (enabled) write(JSON.stringify(payload));
    return payload;
  }

  function mark(name) {
    if (!MILESTONES.includes(name)) {
      warnOnce(state, `unknown-mark:${name}`, `[startup-budget] unknown milestone ignored: ${name}`);
      return null;
    }
    if (emitted) return marks.get(name) ?? null;
    if (!marks.has(name)) marks.set(name, now() - t0);
    if (MILESTONES.every((milestone) => marks.has(milestone))) flush("all-milestones");
    return marks.get(name);
  }

  function phaseStart(name) {
    if (emitted || phases.has(name)) return;
    phases.set(name, { start: now(), ms: null });
  }

  function phaseEnd(name) {
    const phase = phases.get(name);
    if (!phase || phase.ms != null) return null;
    phase.ms = now() - phase.start;
    return phase.ms;
  }

  async function phase(name, fn) {
    phaseStart(name);
    try {
      return await fn();
    } finally {
      phaseEnd(name);
    }
  }

  if (enabled) {
    timer = setTimeout(() => flush("deadline"), deadlineMs);
    if (typeof timer.unref === "function") timer.unref();
  }

  return {
    label,
    mark,
    phase,
    phaseStart,
    phaseEnd,
    flush,
    snapshot,
    get enabled() {
      return enabled;
    },
    get emitted() {
      return emitted;
    },
  };
}

/**
 * Renderer-side "chat input focusable" watcher — bounded polling, no unbounded loop.
 * Resolves true when the composer is interactive, false on timeout (milestone stays
 * missing in the emitted line, which is the honest outcome).
 */
async function watchChatInput(webContents, timing, { timeoutMs = DEFAULT_CHAT_PROBE_MS } = {}) {
  const startedAt = processNowMs();
  const state = { warned: new Set() };
  let attempts = 0;

  while (processNowMs() - startedAt < timeoutMs) {
    attempts += 1;
    if (!webContents || webContents.isDestroyed?.()) {
      warnOnce(state, "destroyed", "[startup-budget] chat-input probe stopped: webContents destroyed");
      return false;
    }
    let ready = false;
    try {
      ready = await webContents.executeJavaScript(CHAT_INPUT_PROBE_JS, true);
    } catch (e) {
      warnOnce(state, "exec", `[startup-budget] chat-input probe error: ${e?.message || e}`);
    }
    if (ready === true) {
      timing.mark("chatInputFocusable");
      return true;
    }
    await new Promise((resolve) => setTimeout(resolve, CHAT_PROBE_INTERVAL_MS));
  }
  warnOnce(state, "timeout", `[startup-budget] chat input not focusable within ${timeoutMs}ms (attempts=${attempts})`);
  return false;
}

let singleton = null;

function getStartupTiming() {
  if (!singleton) singleton = createStartupTiming();
  return singleton;
}

function mark(name) {
  try {
    getStartupTiming().mark(name);
  } catch (e) {
    console.warn(`[startup-budget] mark(${name}) failed: ${e?.message || e}`);
  }
}

function phaseStart(name) {
  try {
    getStartupTiming().phaseStart(name);
  } catch (e) {
    console.warn(`[startup-budget] phaseStart(${name}) failed: ${e?.message || e}`);
  }
}

function phaseEnd(name) {
  try {
    getStartupTiming().phaseEnd(name);
  } catch (e) {
    console.warn(`[startup-budget] phaseEnd(${name}) failed: ${e?.message || e}`);
  }
}

function resetForTests() {
  singleton = null;
}

module.exports = {
  EVENT,
  MILESTONES,
  CHAT_INPUT_PROBE_JS,
  MAX_CONTRIBUTORS,
  createStartupTiming,
  watchChatInput,
  getStartupTiming,
  mark,
  phaseStart,
  phaseEnd,
  resetForTests,
};
