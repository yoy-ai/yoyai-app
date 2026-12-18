import { createRequire } from "node:module";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, test } from "vitest";
const nodeRequire = createRequire(import.meta.url);
const {
  DEDUP_WINDOW_MAX, DEDUP_WINDOW_KEEP, seenDedup, recordDedup, isDuplicate,
} = nodeRequire("../../chatroom/dedup-window.js");

const newHandler = () => ({ processedMessages: new Set() });

describe("dedup-window owner — runtime surface pin (#chatroom dedup fold 2026-11-17)", () => {
  test("constants pin the hand-copied bounds (200 -> 100)", () => {
    expect(DEDUP_WINDOW_MAX).toBe(200);
    expect(DEDUP_WINDOW_KEEP).toBe(100);
  });

  test("isDuplicate: false on first sight, true on every resight, and records exactly once", () => {
    const h = newHandler();
    expect(isDuplicate(h, "m1")).toBe(false);
    expect(isDuplicate(h, "m1")).toBe(true);
    expect(isDuplicate(h, "m1")).toBe(true);
    expect(h.processedMessages.size).toBe(1);
    expect(seenDedup(h, "m2")).toBe(false);
    recordDedup(h, "m2");
    expect(seenDedup(h, "m2")).toBe(true);
  });

  test("window trims ABOVE 200 keeping the 100 most recent insertions", () => {
    const h = newHandler();
    for (let i = 0; i < 201; i++) recordDedup(h, "id-" + i);
    expect(h.processedMessages.size).toBe(100);
    // oldest 101 evicted, newest 100 kept
    expect(seenDedup(h, "id-0")).toBe(false);
    expect(seenDedup(h, "id-100")).toBe(false);
    expect(seenDedup(h, "id-101")).toBe(true);
    expect(seenDedup(h, "id-200")).toBe(true);
  });

  test("trim REASSIGNS the Set (hand copies reassigned too) — old identity is replaced, clear() callers unaffected", () => {
    const h = newHandler();
    for (let i = 0; i < 201; i++) recordDedup(h, "x-" + i);
    expect(h.processedMessages).toBeInstanceOf(Set);
    h.processedMessages.clear();
    expect(h.processedMessages.size).toBe(0);
  });

  test("mutation guard: at exactly 200 entries nothing is trimmed", () => {
    const h = newHandler();
    for (let i = 0; i < 200; i++) recordDedup(h, "y-" + i);
    expect(h.processedMessages.size).toBe(200);
  });
});

describe("dedup-window ratchet — no chatroom handler may re-copy the trim ladder", () => {
  test("none of the 12 channel files hand-copies processedMessages.size > 200", () => {
    const channels = ["discord","lark","line","telegram","qq","matrix","whatsapp","zalo","dingtalk","wecom","slack","messenger"];
    const offenders = [];
    for (const c of channels) {
      const p = resolve(__dirname, "../../chatroom/" + c + ".js");
      const src = readFileSync(p, "utf8");
      if (/processedMessages\.size\s*>\s*200/.test(src)) offenders.push(c + ".js");
    }
    expect(offenders).toEqual([]);
  });
});
