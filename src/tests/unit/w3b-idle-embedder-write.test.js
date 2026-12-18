/**
 * W3b (2026-10-22) — an IDLE embedder must never silently drop memory writes
 * or kill semantic recall.
 *
 * WHY THIS FILE EXISTS (measured, not theoretical)
 * -------------------------------------------------
 * `local-embedder` spins its child process down after IDLE_SPIN_DOWN_MS to free
 * ~1.3GB and sets _state="stopped". `isReady()` is therefore FALSE while nothing
 * is actually broken — `embed()` lazily restarts the child via _ensureRunning().
 *
 * W3a fixed the GUARD (_writeReady() no longer consults isReady()) but the actual
 * embedding call still did:
 *
 *     _embed(text) {
 *       if (global.localEmbedder?.isReady()) return global.localEmbedder.embed(text);
 *       return Promise.reject(new Error("Local embedder not ready"));
 *     }
 *
 * So the door was unlocked and the lock behind it was still shut. Consequence:
 * every lesson / conversation written while the machine was idle was dropped, and
 * a dropped embed is PERMANENT — there is no retry queue. Live evidence:
 *
 *     dci_conversations = 0 rows, dci_lessons = 6 rows, 3,476 lessons on disk
 *
 * These tests pin the fix: idle != unavailable.
 */
import { describe, it, expect, beforeEach, afterEach } from "vitest";
const { DCISemantic } = require("../../memory-dci-pure/semantic");

const DIM = 1024;

/** Fake embedder in the "idle" state: child spun down, but embed() works. */
function idleEmbedder() {
  const calls = [];
  return {
    calls,
    isReady: () => false, // <- spin-down: _state === "stopped"
    embed: async (text) => {
      calls.push(text);
      return new Array(DIM).fill(0.05);
    },
  };
}

/** Fake LanceDB lesson table (no disk, no native module). */
function fakeLessonTable(rows) {
  return {
    searchCalls: 0,
    search() {
      this.searchCalls++;
      return { limit: () => ({ toArray: async () => rows }) };
    },
  };
}

function fakeConvTable(rows) {
  return {
    searchCalls: 0,
    search() {
      this.searchCalls++;
      return { limit: () => ({ toArray: async () => rows }) };
    },
  };
}

/** A semantic instance whose index is OPEN but whose embedder is asleep. */
function openButIdle(lessonTable = null, convTable = null) {
  const s = new DCISemantic();
  s._ready = true; // index opened successfully at boot
  s._table = convTable || { search: () => ({ limit: () => ({ toArray: async () => [] }) }) };
  if (lessonTable) s._lessonTable = lessonTable;
  return s;
}

describe("W3b — idle embedder must not drop writes", () => {
  let prev;

  beforeEach(() => {
    prev = global.localEmbedder;
    global.localEmbedder = idleEmbedder();
  });

  afterEach(() => {
    global.localEmbedder = prev;
  });

  it("REGRESSION: _embed() returns a real vector while isReady() is false", async () => {
    const s = openButIdle();
    expect(s.isReady()).toBe(false);
    const v = await s._embed("建立一個客戶記錄");
    expect(Array.isArray(v)).toBe(true);
    expect(v.length).toBe(DIM);
    expect(global.localEmbedder.calls).toHaveLength(1);
  });

  it("_writeReady() stays true when the child is asleep (the index is what matters)", () => {
    const s = openButIdle();
    expect(s.isReady()).toBe(false);
    expect(s._writeReady()).toBe(true);
  });

  it("_writeReady() is false only when the index itself is not open", () => {
    const s = new DCISemantic();
    s._ready = false;
    s._table = null;
    expect(s._writeReady()).toBe(false);
  });

  it("searchLessons() still recalls while the embedder idles", async () => {
    const rows = [{ lessonKey: "lesson_1", title: "t", tags: '["a"]', preview: "p", _distance: 0.2 }];
    const table = fakeLessonTable(rows);
    const s = openButIdle(table);

    expect(s.isReady()).toBe(false);
    const out = await s.searchLessons("客戶記錄", 5);
    expect(table.searchCalls).toBe(1);
    expect(out).toHaveLength(1);
    expect(out[0].lessonKey).toBe("lesson_1");
    expect(out[0].source).toBe("semantic-lesson");
  });

  it("search() still recalls conversations while the embedder idles", async () => {
    const rows = [{ sessionId: "s1", date: "2026-10-22", turnIndex: 1, preview: "hi", _distance: 0.2 }];
    const table = fakeConvTable(rows);
    const s = openButIdle(null, table);

    expect(s.isReady()).toBe(false);
    const out = await s.search("客戶記錄", { maxResults: 5 });
    expect(table.searchCalls).toBe(1);
    expect(out.length).toBeGreaterThan(0);
  });

  it("embedLesson() indexes a lesson while the embedder idles (no silent drop)", async () => {
    const added = [];
    const lessonTable = {
      delete: async () => {},
      add: async (arrow) => {
        added.push(arrow);
        return { ok: true };
      },
    };
    const s = openButIdle(lessonTable);

    expect(s.isReady()).toBe(false);
    const ok = await s.embedLesson(
      "lesson_live",
      "pointer-style hint",
      "The prompt carries a road sign, not the whole map — verified across 3 runs.",
      ["w2"],
    );
    expect(ok).toBe(true);
    expect(added).toHaveLength(1);
    expect(global.localEmbedder.calls).toHaveLength(1);
  });
});

describe("W3b — genuine failures still degrade instead of crashing", () => {
  it("no embedder module at all -> _embed rejects (callers fall back to grep)", async () => {
    const prev = global.localEmbedder;
    global.localEmbedder = undefined;
    try {
      const s = openButIdle();
      await expect(s._embed("x")).rejects.toThrow(/unavailable/i);
    } finally {
      global.localEmbedder = prev;
    }
  });

  it("embed() returning null does not throw — search degrades to []", async () => {
    const prev = global.localEmbedder;
    global.localEmbedder = { isReady: () => false, embed: async () => null };
    try {
      const s = openButIdle(fakeLessonTable([{ lessonKey: "x" }]));
      const out = await s.searchLessons("anything");
      expect(out).toEqual([]);
    } finally {
      global.localEmbedder = prev;
    }
  });

  it("circuit breaker still short-circuits reads (unchanged behaviour)", async () => {
    const prev = global.localEmbedder;
    global.localEmbedder = { isReady: () => false, embed: async () => new Array(DIM).fill(0) };
    try {
      const table = fakeLessonTable([{ lessonKey: "x" }]);
      const s = openButIdle(table);
      s._circuitOpen = true;
      const out = await s.searchLessons("anything");
      expect(out).toEqual([]);
      expect(table.searchCalls).toBe(0);
    } finally {
      global.localEmbedder = prev;
    }
  });
});
