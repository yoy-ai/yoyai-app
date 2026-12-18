"use strict";

/**
 * AME Q6 RCA reproduction — 2026-11-07.
 * These are source-contract tests for the live failures observed in Q6:
 * double init, an embedBatch timeout that ignores YOY_EMBED_TIMEOUT_MS, and
 * child-generation confusion during respawn.
 */
const fs = require("fs");
const path = require("path");

const REPO = path.resolve(__dirname, "..", "..", "..");
const PARENT = fs.readFileSync(path.join(REPO, "src/memory/local-embedder.js"), "utf8");
const PARTS = fs.readFileSync(path.join(REPO, "src/memory/local-embedder-parts.js"), "utf8");
const CHILD = fs.readFileSync(path.join(REPO, "src/memory/local-embedder-child.js"), "utf8");
const SRC = `${PARENT}\n${PARTS}`;

describe("AME Q6 embedder RCA reproductions", () => {
  test("R1: initialize spawns exactly once — through the owner, init inside spawn", () => {
    const initialize = PARTS.slice(PARTS.indexOf("async function initialize"));
    // [Mission C] One owner: boot rides the same single-flight start() as every
    // other spawn path, and the init handshake lives inside spawn(). A second
    // init request is impossible by construction, not by a local guard.
    expect(initialize).toContain('await _lifecycle.start("boot")');
    expect(initialize).not.toContain("_spawnChild()");
    expect(initialize).not.toContain("_sendInit();");
    expect(PARENT).toMatch(/_sendToChild\("init"/);
  });

  test("R2: batch request timeout derives from the configured embed timeout", () => {
    const batch = PARENT.slice(PARENT.indexOf("async function embedBatch"));
    expect(batch).not.toContain('_sendToChild("embedBatch", { texts: chunk }, 120000)');
    expect(batch).toMatch(/_sendToChild\(\"embedBatch\",\s*\{ texts: chunk \},\s*EMBED_TIMEOUT_MS\)/);
  });

  test("R3: child exit handling is generation-scoped", () => {
    const spawn = PARENT.slice(PARENT.indexOf("function _spawnChild"));
    expect(spawn).toMatch(/childGeneration|_child !== child/i);
  });

  test("R4: child serializes IPC work instead of overlapping ONNX calls", () => {
    expect(CHILD).toMatch(/messageQueue|processingMessage|message.*queue|mutex|inFlight|serial/i);
  });
});
