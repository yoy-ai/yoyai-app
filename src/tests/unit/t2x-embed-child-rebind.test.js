"use strict";

/**
 * T2-X — child-binding race (fleet evidence, Charles 2026-11-15, frozen).
 *
 * Timeline: 01:40:24 app restart → 01:42:16 "Child ready (pid 6031)" →
 * 01:42:53 memory_search semantic_at=121050ms. The 121.05s entry completed at
 * 01:42:53, so it STARTED at ~01:40:52 — 84 SECONDS BEFORE the child that
 * finally became ready. The request was bound to a doomed/killed child and
 * burned the full 120s timeout while a healthy child was already answering.
 *
 * Fix contract (this file pins it):
 *   1. embed() requests opt into bounded re-bind ({ rebind: true }).
 *   2. On timeout, IF the owner's current child is READY and is NOT the one
 *      the request was bound to → resend ONCE against the current child.
 *   3. The resend is capped by `rebound` — never an unbounded retry loop.
 *   4. init/probe never re-bind (re-sending init would double-load the model).
 *   5. No timeout was raised to "fix" the wait and semantic is never skipped —
 *      both were rejected on measurement (queue T2-X).
 */
const fs = require("fs");
const path = require("path");

const SRC = fs.readFileSync(path.join(__dirname, "..", "..", "..", "src", "memory", "local-embedder.js"), "utf8");

describe("T2-X — bounded re-bind on child-binding race", () => {
  test("X1: embed() opts into re-bind (the raced lane)", () => {
    expect(SRC).toContain('await _sendToChild("embed", { text }, EMBED_TIMEOUT_MS, { rebind: true })');
  });

  test("X2: the request captures the child it is bound to", () => {
    expect(SRC).toContain("const boundChild = _child;");
  });

  test("X3: re-bind fires ONLY when a DIFFERENT live+ready child exists", () => {
    expect(SRC).toMatch(
      /opts\.rebind && !rebound && _lifecycle\.isReady\(\) && _child && _child !== boundChild && _child\.connected/,
    );
  });

  test("X4: re-bind is bounded — the resend can never loop", () => {
    expect(SRC).toContain("rebound = true;");
    expect(SRC).toMatch(/let rebound = false;/);
    // the resend's own timeout rejects, it never re-enters the re-bind branch
    expect(SRC).toContain("Embedder request timed out after rebind");
  });

  test("X5: init never re-binds (double model load would be catastrophic)", () => {
    const initCall = SRC.indexOf('_sendToChild("init"');
    expect(initCall).toBeGreaterThan(-1);
    const initLine = SRC.slice(initCall, initCall + 120);
    expect(initLine).not.toContain("rebind");
  });

  test("X6: budgets are SPLIT — interactive cold-wait is short, background warm is long", () => {
    // interactive: seconds, not minutes (fleet warm wake is 38-66ms)
    expect(SRC).toMatch(/YOY_EMBED_COLD_WAIT_MS[^;]*:\s*2 \* 1000/);
    // background: comfortably above the measured ~112s cold load
    expect(SRC).toMatch(/YOY_EMBED_CHILD_START_TIMEOUT_MS[^;]*:\s*300 \* 1000/);
  });

  test("X7: the stuck-child watchdog verdict is unchanged (warm IPC leg keeps EMBED_TIMEOUT_MS)", () => {
    const i = SRC.indexOf("_STUCK_CHILD_THRESHOLD && _child");
    expect(i).toBeGreaterThan(-1);
    expect(SRC.slice(i - 200, i)).not.toContain("300");
  });
});
