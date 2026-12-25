"use strict";

/**
 * [2026-12-23] LanceDB vector worker — the blast wall for the native addon.
 *
 * Evidence: Electron-2026-12-22-213904.ips + Electron-2026-12-21-162121.ips —
 * SIGABRT, abort() raised inside lancedb.darwin-arm64.node on the Electron
 * MAIN thread. A Rust panic calls abort(); process.on("uncaughtException")
 * CANNOT catch it (that is a native abort, not a JS throw), so the whole app
 * died and Electron painted the "A JavaScript error occurred in the main
 * process" box. The only fix that holds: keep the addon out of the process
 * that must survive.
 *
 * This child owns the ONE DCISemantic instance. The parent (semantic-client.js)
 * forwards calls over IPC. If the addon panics here, only this process dies —
 * the parent sees the exit, restarts the worker, and recall degrades to grep
 * for that window instead of taking the app down.
 *
 * The ONNX embedder is a child of the PARENT (local-embedder.js owns it), so
 * `global.localEmbedder` is bridged back over IPC — one embedder, unchanged.
 */

const { DCISemantic } = require("./semantic.js");

let semantic = null;
try {
  semantic = new DCISemantic();
} catch (err) {
  // Constructor failure is a JS error — report it instead of dying silently.
  // non-fatal: the parent decides what to do with the fatal event.
  send({ ev: "fatal", error: String((err && err.message) || err) });
}

let _rpcSeq = 0;
const _rpcPending = new Map();

function send(msg) {
  try {
    if (typeof process.send === "function" && process.connected) process.send(msg);
  } catch (e) {
    // best-effort: the parent may already have gone away mid-crash.
    if (global.YOY_DEBUG) console.error("[semantic-worker] send failed: " + ((e && e.message) || e));
  }
}

function rpc(kind, payload) {
  return new Promise((resolve, reject) => {
    const rid = ++_rpcSeq;
    _rpcPending.set(rid, { resolve, reject });
    send(Object.assign({ ev: kind, rid }, payload));
  });
}

// Same contract as the in-process object (semantic.js _embed + searchMany):
// embed() rejects on genuine failure, embedQueries() rejects → searchMany
// returns null → callers fall back to per-query search() untouched.
global.localEmbedder = {
  embed(text) {
    return rpc("embed", { text });
  },
  embedQueries(queries) {
    return rpc("embedQueries", { queries });
  },
};

function pushState() {
  let state = { indexOpen: false, ready: false };
  try {
    state = {
      indexOpen: typeof semantic.isIndexOpen === "function" ? !!semantic.isIndexOpen() : false,
      ready: typeof semantic.isReady === "function" ? !!semantic.isReady() : false,
    };
  } catch (e) {
    // state probe is observability only — never let it kill the worker.
    if (global.YOY_DEBUG) console.error("[semantic-worker] state probe failed: " + ((e && e.message) || e));
  }
  send({ ev: "state", state });
}

function sanitizeArgs(args) {
  if (!Array.isArray(args)) return [];
  // IPC (structured clone) cannot carry functions — drop them (rebuild's
  // progressCb is the only one today) and keep everything else verbatim.
  return args.map((a) => (typeof a === "function" ? undefined : a));
}

process.on("message", async (msg) => {
  if (!msg || typeof msg !== "object") return;

  // ── parent → worker: embedder bridge replies ──────────────────────────
  if (msg.ev === "embed-ok" || msg.ev === "embed-err") {
    const p = _rpcPending.get(msg.rid);
    if (!p) return;
    _rpcPending.delete(msg.rid);
    if (msg.ev === "embed-ok") p.resolve(msg.result);
    else p.reject(new Error(msg.error || "embedder failed"));
    return;
  }

  if (msg.ev === "state-req") {
    pushState();
    return;
  }

  // ── parent → worker: method call ──────────────────────────────────────
  const { id, method, args } = msg;
  if (id === undefined || !method) return;
  try {
    if (!semantic) throw new Error("semantic worker not constructed");
    const fn = semantic[method];
    if (typeof fn !== "function") throw new Error("semantic worker: unknown method " + String(method));
    const result = await fn.apply(semantic, sanitizeArgs(args));
    pushState();
    send({ id, ok: true, result });
  } catch (err) {
    // non-fatal: the failure is sent back to the caller, which rejects its promise.
    send({
      id,
      ok: false,
      error: { message: String((err && err.message) || err), code: (err && err.code) || undefined },
    });
  }
});

// Orphan guard: if the parent dies, this child must not linger holding the
// LanceDB files (an orphaned writer is how a manifest gets corrupted).
process.on("disconnect", () => process.exit(0));

pushState();
