"use strict";

/**
 * [2026-12-23] One owner for "who owns LanceDB".
 *
 * Default: the child worker (semantic-client.js) — keeps the native addon out
 * of the Electron main process so a Rust panic (abort/SIGABRT, see
 * Electron-2026-12-22-213904.ips) kills only the worker, never the app.
 *
 * Kill switches:
 *   YOY_SEMANTIC_WORKER=0  → in-process DCISemantic (old behaviour, instant revert)
 *   YOY_SEMANTIC_WORKER=1  → force the worker even under Vitest
 *   Vitest / NODE_ENV=test → in-process unless YOY_SEMANTIC_WORKER=1 (a child
 *                            per test file would be pure overhead; the worker is
 *                            covered by semantic-worker-isolation.test.js)
 */

const { DCISemantic } = require("./semantic");

function createSharedSemantic() {
  const forced = process.env.YOY_SEMANTIC_WORKER;
  const isTest = !!process.env.VITEST || process.env.NODE_ENV === "test";
  if (forced === "0" || (isTest && forced !== "1")) return new DCISemantic();
  const { SemanticClient } = require("./semantic-client");
  return new SemanticClient();
}

module.exports = { createSharedSemantic };
