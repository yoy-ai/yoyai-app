// [P0 2026-11-03] Regression pin — the conversation WRITE path must queue an
// embedding even when the local embedder is spun down (isReady() === false).
//
// Why this exists: local-embedder unloads its child after IDLE_SPIN_DOWN_MS to
// free ~1.3GB, so isReady() goes false while everything is fine — embed()
// lazily restarts it. store.saveConversation() gated the write path on
// isReady(), so every turn written on an idle machine was NEVER queued.
// Measured 2026-11-03: dci_conversations = 6 rows on Brian, 0 rows on Grace,
// while dci_lessons sat at 545 / 996 rows — the lesson table was fine, the
// conversation table had been dead for months.
//
// The failure mode is silent by construction: no error, no warn, just an
// empty table. This test makes the difference between isReady() and
// _writeReady() a hard, visible contract.

import { afterEach, beforeEach, describe, expect, it } from "vitest";
import fsp from "node:fs/promises";
import os from "node:os";
import path from "node:path";

const { DCIStore } = require("../../memory-dci-pure/store.js");

describe("DCIStore — conversation embed queue is not gated on isReady()", () => {
  let tmp;
  let store;

  beforeEach(async () => {
    tmp = await fsp.mkdtemp(path.join(os.tmpdir(), "dci-embed-gate-"));
    store = new DCIStore(tmp);
    await store.init();
  });

  afterEach(async () => {
    await fsp.rm(tmp, { recursive: true, force: true }).catch(() => {});
  });

  it("queues the turn when the embedder is IDLE (isReady false, _writeReady true)", async () => {
    const calls = [];
    store.setSemantic({
      isReady: () => false, // idle: child spun down — this is the normal rest state
      _writeReady: () => true, // index is open, writes are safe
      embedAndStore: (...args) => calls.push(args),
    });

    await store.saveConversation({ sessionId: "s-idle", userMessage: "hello boss", aiMessage: "hi, on it" });

    expect(calls.length).toBe(1);
    const seen = calls[0].map(String).join(" | ");
    expect(seen).toContain("hello boss");
    expect(seen).toContain("hi, on it");
  });

  it("still queues when _writeReady is absent (older semantic builds fall back to isReady)", async () => {
    const calls = [];
    store.setSemantic({
      isReady: () => true,
      embedAndStore: (...args) => calls.push(args),
    });

    await store.saveConversation({ sessionId: "s-legacy", userMessage: "user line", aiMessage: "assistant line" });

    expect(calls.length).toBe(1);
  });

  it("does NOT queue when the index is genuinely closed", async () => {
    const calls = [];
    store.setSemantic({
      isReady: () => false,
      _writeReady: () => false,
      embedAndStore: (...args) => calls.push(args),
    });

    await store.saveConversation({ sessionId: "s-closed", userMessage: "user line", aiMessage: "assistant line" });

    expect(calls.length).toBe(0);
  });

  it("never lets a throwing embedAndStore break the save (turn stays durable on disk)", async () => {
    store.setSemantic({
      isReady: () => false,
      _writeReady: () => true,
      embedAndStore: () => {
        throw new Error("embed queue exploded");
      },
    });

    const res = await store.saveConversation({
      sessionId: "s-throw",
      userMessage: "user line",
      aiMessage: "assistant line",
    });
    expect(res.saved).toBe(true);

    const files = await fsp.readdir(store._corpusDir).catch(() => []);
    expect(files.length).toBeGreaterThan(0);
  });
});
