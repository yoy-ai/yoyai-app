/**
 * url-cache-store.test.js — pins the disk-backed URL cache owner.
 *
 * WHY THIS EXISTS (2026-12-24)
 * ----------------------------
 * research-engine.js used to keep its fetched-page cache in a module-level Map
 * only: 30-minute TTL, 200 entries, FIFO eviction, zero persistence. Every app
 * restart threw the whole cache away, so the same URLs were re-fetched from
 * scratch — the measured cause of "點解又唔記得做過，又再搵一次".
 *
 * The replacement owner (src/runtime/util/url-cache-store.js) must hold five
 * properties, and each is pinned below so a future edit cannot quietly undo it:
 *   1. survives a restart  — set + flush, then a fresh load reads it back
 *   2. 24h TTL             — not 30 minutes; a stale entry is expired on read
 *   3. true LRU            — a hit moves the entry to the hot end; eviction
 *                            takes the coldest, not the oldest-inserted
 *   4. bounded twice       — MAX_ENTRIES entries AND a per-content char ceiling
 *   5. never throws        — a corrupt / absent / unreadable file = empty cache
 *
 * The tests drive a real tmpdir file (mkdtempSync), never the user's real
 * userData cache, so they are hermetic and cannot eat the user's data.
 */
const fs = require("fs");
const os = require("os");
const path = require("path");

const STORE_PATH = path.join(__dirname, "..", "..", "runtime", "util", "url-cache-store.js");

function freshStore(filePath) {
  // A fresh require per test would re-run module init; instead the owner exposes
  // a documented test seam that clears state and re-points the file.
  const store = require(STORE_PATH);
  store.__setPathForTests(filePath);
  return store;
}

function mkTmpDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), "yoy-urlcache-"));
}

describe("url-cache-store — disk-backed LRU page cache", () => {
  let dir;
  let cacheFile;

  beforeEach(() => {
    dir = mkTmpDir();
    cacheFile = path.join(dir, "url-cache.json");
  });

  afterEach(() => {
    try {
      const store = require(STORE_PATH);
      store.__setPathForTests(null);
    } catch (e) {
      // best-effort cleanup only — a throw here must not mask the test result
    }
    fs.rmSync(dir, { recursive: true, force: true });
  });

  test("TTL is one working day and the entry cap is bounded", () => {
    const store = require(STORE_PATH);
    expect(store.TTL_MS).toBe(24 * 60 * 60 * 1000);
    expect(store.TTL_MS).toBeGreaterThan(30 * 60 * 1000); // strictly longer than the old 30-min
    expect(store.MAX_ENTRIES).toBeGreaterThan(0);
    expect(store.MAX_ENTRIES).toBeLessThanOrEqual(2000);
    expect(store.MAX_CONTENT_CHARS).toBeGreaterThan(0);
  });

  test("set then get returns the stored content", () => {
    const store = freshStore(cacheFile);
    expect(store.set("https://a.example.com/x", "hello page")).toBe(true);
    const hit = store.get("https://a.example.com/x");
    expect(hit).not.toBeNull();
    expect(hit.content).toBe("hello page");
  });

  test("an unknown url is a miss, not a throw", () => {
    const store = freshStore(cacheFile);
    expect(store.get("https://never-fetched.example.com/")).toBeNull();
  });

  test("content is clipped to MAX_CONTENT_CHARS (file stays bounded)", () => {
    const store = freshStore(cacheFile);
    const huge = "x".repeat(store.MAX_CONTENT_CHARS + 5000);
    store.set("https://big.example.com/", huge);
    const hit = store.get("https://big.example.com/");
    expect(hit.content.length).toBe(store.MAX_CONTENT_CHARS);
  });

  test("an entry older than the TTL is expired on read", () => {
    const store = freshStore(cacheFile);
    const nowSpy = vi.spyOn(Date, "now");
    try {
      nowSpy.mockReturnValue(1_000_000_000_000);
      store.set("https://stale.example.com/", "old content");
      nowSpy.mockReturnValue(1_000_000_000_000 + store.TTL_MS + 1000);
      expect(store.get("https://stale.example.com/")).toBeNull();
    } finally {
      nowSpy.mockRestore();
    }
  });

  test("eviction takes the coldest entry (hit touches), not the oldest inserted", () => {
    const store = freshStore(cacheFile);
    const total = store.MAX_ENTRIES;
    for (let i = 0; i < total; i++) store.set(`https://n${i}.example.com/`, `page ${i}`);

    // Touch the OLDEST inserted entry so LRU makes it the hottest.
    expect(store.get("https://n0.example.com/")).not.toBeNull();

    // One more entry forces exactly one eviction.
    store.set("https://overflow.example.com/", "overflow");

    // LRU: n0 survived (it was used); n1 (coldest now) was evicted.
    expect(store.get("https://n0.example.com/")).not.toBeNull();
    expect(store.get("https://n1.example.com/")).toBeNull();
    expect(store.get("https://overflow.example.com/")).not.toBeNull();
    expect(store.stats().size).toBeLessThanOrEqual(total);
  });

  test("the cache survives a restart: set + flush, then a fresh load reads it back", () => {
    const store1 = freshStore(cacheFile);
    store1.set("https://survive.example.com/", "persisted content");
    expect(store1.flush()).toBe(true);
    expect(fs.existsSync(cacheFile)).toBe(true);

    // Simulate an app restart: module state cleared, same file on disk.
    const store2 = freshStore(cacheFile);
    const hit = store2.get("https://survive.example.com/");
    expect(hit).not.toBeNull();
    expect(hit.content).toBe("persisted content");
    expect(store2.stats().loads).toBe(1);
  });

  test("a corrupt cache file degrades to an empty cache and never throws", () => {
    fs.writeFileSync(cacheFile, "{not json at all", "utf8");
    const store = freshStore(cacheFile);
    expect(() => store.get("https://any.example.com/")).not.toThrow();
    expect(store.get("https://any.example.com/")).toBeNull();
    expect(store.stats().loadErrors).toBe(1);
  });

  test("a missing cache file is a clean empty cache", () => {
    const store = freshStore(path.join(dir, "does-not-exist.json"));
    expect(store.get("https://any.example.com/")).toBeNull();
    expect(store.stats().loadErrors).toBe(0);
  });

  test("expired entries are not written back to disk", () => {
    const store = freshStore(cacheFile);
    const nowSpy = vi.spyOn(Date, "now");
    try {
      nowSpy.mockReturnValue(1_000_000_000_000);
      store.set("https://dead.example.com/", "dead content");
      nowSpy.mockReturnValue(1_000_000_000_000 + store.TTL_MS + 1000);
      store.set("https://alive.example.com/", "alive content");
      store.flush();
    } finally {
      nowSpy.mockRestore();
    }
    const onDisk = JSON.parse(fs.readFileSync(cacheFile, "utf8"));
    expect(Object.keys(onDisk.entries)).toEqual(["https://alive.example.com/"]);
  });

  test("research-engine.js routes through the store (no private in-memory Map left)", () => {
    const src = fs.readFileSync(
      path.join(__dirname, "..", "..", "runtime", "research-engine.js"),
      "utf8",
    );
    expect(src).toMatch(/require\("\.\/util\/url-cache-store"\)/);
    expect(src).not.toMatch(/const _URL_CACHE = new Map\(\)/);
    // the old 30-minute constant must not survive anywhere in the engine
    expect(src).not.toMatch(/_URL_CACHE_TTL_MS/);
  });
});
