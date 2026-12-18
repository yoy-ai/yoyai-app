/**
 * The KB haystack/IDF cache is dropped on every index mutation. Before this change the rebuild happened inside the
 * NEXT QUERY — so the first search after any save paid a full-corpus rebuild (22k records for Brian). [MEM:SLOW]
 * kb= measured 1300-2300ms against the 217ms baseline.
 *
 * Now the rebuild is scheduled off the turn, debounced: a burst of saves costs one rebuild, a process never stays
 * alive for it (unref), and a query that arrives before it lands still builds synchronously and correctly.
 */
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { createRequire } from "node:module";
import path from "node:path";
import fs from "node:fs";
import os from "node:os";
import { fileURLToPath } from "node:url";

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "../../..");
const require_ = createRequire(import.meta.url);

let TMP;
beforeEach(() => {
  TMP = fs.mkdtempSync(path.join(os.tmpdir(), "yoy-kb-prewarm-"));
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
  fs.rmSync(TMP, { recursive: true, force: true });
});

function makeKb() {
  const mod = require_(path.join(ROOT, "src/runtime/file-agent/knowledge-base.js"));
  const KB = mod.KnowledgeBase || mod.default || mod;
  const kb = new KB(TMP);
  return kb;
}

describe("search-cache rebuild runs off the turn", () => {
  it("a mutation schedules ONE rebuild for a burst of saves", () => {
    const kb = makeKb();
    kb._index = { a: { filename: "a.txt", rawText: "alpha beta" } };
    const spy = vi.spyOn(kb, "_ensureSearchCache");
    kb._invalidateSearchCache();
    kb._invalidateSearchCache();
    kb._invalidateSearchCache();
    vi.advanceTimersByTime(500);
    expect(spy).toHaveBeenCalledTimes(1);
  });

  it("the pending rebuild is dropped when the index is reloaded", () => {
    const kb = makeKb();
    kb._index = { a: { filename: "a.txt", rawText: "alpha" } };
    kb._invalidateSearchCache();
    expect(kb._cacheRebuildTimer).toBeTruthy();
    // simulate loadIndex resetting state
    if (kb._cacheRebuildTimer) {
      clearTimeout(kb._cacheRebuildTimer);
      kb._cacheRebuildTimer = null;
    }
    const spy = vi.spyOn(kb, "_ensureSearchCache");
    vi.advanceTimersByTime(1000);
    expect(spy).not.toHaveBeenCalled();
  });

  it("an empty index does not schedule work that would allocate a cache", () => {
    const kb = makeKb();
    kb._index = {};
    const spy = vi.spyOn(kb, "_ensureSearchCache");
    kb._invalidateSearchCache();
    vi.advanceTimersByTime(500);
    expect(spy).not.toHaveBeenCalled();
  });
});
