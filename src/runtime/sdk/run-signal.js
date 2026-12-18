/**
 * run-signal.js — [P3-180 2026-11-01] Which run does this tool call belong to?
 *
 * THE DEFECT: the master abort gate blocks on ONE field on a shared executor —
 * `toolExecutor._abortSignal`, written by `setAbortSignal()` at the start of
 * every run (`agent.js`). A single slot cannot describe two concurrent runs:
 *
 *   run A (user turn)   starts → slot = A.signal (healthy)
 *   run B (background)  starts → slot = B.signal (healthy)
 *   user presses Stop   → run A aborted   ... slot is STILL B.signal
 *   run A keeps stepping → its tools look alive (gate reads B) → it never stops
 *   user presses Stop   → run B aborted   ... slot = B.signal (aborted)
 *   run A (healthy!) now runs a tool → gate reads B → BLOCKED
 *
 * Live shape (mini2 Fay 2026-11-01 12:47Z, five blocked calls in 17 s, and the
 * mini1 GraceRoy 2026-10-31 21:01Z storm behind P3-146/P3-179): whichever run
 * wrote the slot LAST decides for every run, and a run can be blocked by an
 * abort it never received — or keep stepping while its own abort is invisible.
 *
 * THE FIX: carry the calling run's OWN signal through the tool call instead of
 * reading the last writer. AI SDK v6 hands each tool execution
 * `options.abortSignal` (`executeToolCall()` → `options: { toolCallId, messages,
 * abortSignal }` in ai@6), and that value is the `streamArgs.abortSignal` of the
 * run that produced the call — unambiguous, per run, no bookkeeping. The tool
 * binding below puts it in AsyncLocalStorage for the duration of the call, so
 * every downstream consumer (tool-executor master gate, block_run sub-steps,
 * handlers) can ask `currentRunSignal()` and get the caller's signal.
 *
 * FALLBACK IS THE POINT: when no signal is in scope (desktop-agent, autoloop
 * probes, direct `executeTool()` calls from outside the SDK stream) the
 * executor keeps its existing behaviour and reads the shared slot. Nothing that
 * works today changes; only the ambiguous case becomes specific.
 */

const { AsyncLocalStorage } = require("node:async_hooks");

const als = new AsyncLocalStorage();

/**
 * Run `fn` with `signal` visible to `currentRunSignal()` for its entire async
 * lifetime (including continuations created inside `fn`).
 * @template T
 * @param {AbortSignal|null|undefined} signal
 * @param {() => T} fn
 * @returns {T}
 */
function runWithSignal(signal, fn) {
  if (!signal || typeof signal !== "object" || typeof fn !== "function") {
    return typeof fn === "function" ? fn() : undefined;
  }
  return als.run({ signal }, fn);
}

/**
 * The AbortSignal of the run that owns the current async context, or null when
 * the caller is outside any bound tool call.
 * @returns {AbortSignal|null}
 */
function currentRunSignal() {
  const store = als.getStore();
  const signal = store && store.signal;
  return signal && typeof signal === "object" ? signal : null;
}

/**
 * Bind one tool definition so that each execution carries its own call's
 * `abortSignal` into AsyncLocalStorage. Returns a NEW object — the shared tool
 * definition (module-level constant, reused by every agent and run) is never
 * mutated, and non-execute properties are preserved byte-for-byte.
 * @param {object} def
 * @returns {object}
 */
function bindRunSignalTool(def) {
  if (!def || typeof def !== "object" || typeof def.execute !== "function") return def;
  const origExec = def.execute;
  const bound = { ...def };
  bound.execute = function executeWithRunSignal(args, opts) {
    const signal = opts && opts.abortSignal;
    if (!signal || typeof signal !== "object") return origExec.call(this, args, opts);
    return runWithSignal(signal, () => origExec.call(this, args, opts));
  };
  return bound;
}

/**
 * Bind a whole tools map (as handed to the SDK for ONE run) in place-safe way:
 * returns a new map with every executable tool bound.
 * @param {Record<string, object>} tools
 * @returns {Record<string, object>}
 */
function bindRunSignalTools(tools) {
  const out = {};
  for (const [name, def] of Object.entries(tools || {})) out[name] = bindRunSignalTool(def);
  return out;
}

module.exports = { runWithSignal, currentRunSignal, bindRunSignalTool, bindRunSignalTools };
