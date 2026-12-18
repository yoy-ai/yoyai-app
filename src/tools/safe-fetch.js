/**
 * [P2-14 2026-10-25] Abort-safe wrapper for tool HTTP calls.
 *
 * Fleet-crash class (P1-4): an `AbortSignal.timeout(...)` abort makes node-fetch
 * reject, and in some paths that rejection escaped every caller try/catch →
 * uncaughtException killed the agent mid-tool (HugoDay 06:43 via searchZai).
 * Second fatal vector: after an abort node-fetch emits 'error' on the response
 * body; an EventEmitter 'error' with zero listeners is process-fatal by itself.
 *
 * IMPORTANT — why callers keep their own `import("node-fetch")` one-liner and
 * only wrap it here: tests stub the module per-file with `vi.mock("node-fetch")`,
 * and a dynamic import issued from THIS module bypasses that stub (it performed
 * a real network call in d30-search-http-health-cache). Keeping the import at
 * the call site preserves mock semantics; this module owns only the observers.
 *
 * Usage:
 *   const fetch = require("./safe-fetch").wrap(
 *     (...args) => import("node-fetch").then(({ default: f }) => f(...args)),
 *   );
 *
 * Semantics are unchanged: `await fetch(...)` still rejects exactly as before,
 * so existing catch/cascade logic behaves identically — nothing is swallowed
 * (observers log only under YOY_DEBUG; the silent-catch ratchet stays flat).
 */
function wrap(rawFetch) {
  return async (...args) => {
    const p = rawFetch(...args);
    // Rejection observer: keeps the promise marked handled even when the
    // caller's catch runs later (or a fire-and-forget path has none at all).
    p.catch((e) => {
      if (process.env.YOY_DEBUG) console.warn("[safe-fetch] request rejected:", e && e.message);
    });
    const resp = await p;
    // Vector #2: late abort → body 'error' with no listener = process-fatal.
    try {
      if (resp && resp.body && typeof resp.body.on === "function") {
        resp.body.on("error", (e) => {
          if (process.env.YOY_DEBUG) console.warn("[safe-fetch] response body error:", e && e.message);
        });
      }
    } catch (attachErr) {
      if (process.env.YOY_DEBUG) console.warn("[safe-fetch] body-guard attach failed:", attachErr && attachErr.message);
    }
    return resp;
  };
}

/** Convenience default: wraps the real node-fetch (not usable under vi.mock). */
async function safeFetch(...args) {
  const mod = await import("node-fetch");
  return wrap(mod.default)(...args);
}

module.exports = safeFetch;
module.exports.safeFetch = safeFetch;
module.exports.wrap = wrap;
