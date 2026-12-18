/**
 * W1207 — atomic-write: a refused REPLACE is retried (rename retry).
 *
 * ROOT CAUSE (measured on origin/main a691001e5, Windows, 2026-12-07):
 *   Unique temp names fixed the SHARED-temp race (W1116), but two writers with two
 *   DIFFERENT temps can still lose: both rename onto the same destination at once and
 *   Windows refuses one of them (EPERM). The owner then unlinked its complete temp and
 *   rethrew - that save was lost. Red on main before the fix, every run:
 *     - w1116-async-atomic-owner A2 "N concurrent awaiters": 4 rejected with EPERM
 *     - w1116-async-atomic-owner A3 "concurrent reader never observes a partial target":
 *       crashed on EPERM
 *   Red 1-2 runs out of 3:
 *     - w1116-dci-digest-tmp-owner "8 concurrent digests for one session"
 *
 * THE FIX: when the rename onto an EXISTING regular file is refused with a transient
 * code (EPERM / EBUSY / EACCES), the rename is retried with a short bounded backoff.
 * Nothing else changes. A refusal that is not a replace collision (missing target,
 * target is a directory) still fails at once, and so does an error whose code cannot
 * be read. These tests pin the fix, all three edges, and the bound itself.
 */
const assert = require("assert");
const fs = require("fs");
const os = require("os");
const path = require("path");
const { createRequire } = require("module");

const nodeRequire = createRequire(import.meta.url);
const SRC = path.join(__dirname, "../../runtime/util/atomic-write.js");

// Real functions captured once, BEFORE any spy replaces them.
const realRenameSync = fs.renameSync;
const realRenameAsync = fs.promises.rename;

function freshUtil() {
  delete nodeRequire.cache[nodeRequire.resolve(SRC)];
  return nodeRequire(SRC); // warn-once counters live per module instance
}
function tmpDir() {
  return fs.mkdtempSync(path.join(os.tmpdir(), "w1207-rename-retry-"));
}
function residue(dir) {
  return fs.readdirSync(dir).filter((f) => f.includes(".tmp"));
}
function refusal(code, n) {
  return Object.assign(new Error(`${code}: rename refused (simulated ${n})`), { code });
}
/** Sync rename: refuse the first `times` calls, then behave like the real one. */
function refuseSync(times, code) {
  let calls = 0;
  return vi.spyOn(fs, "renameSync").mockImplementation((from, to) => {
    calls++;
    if (calls <= times) throw refusal(code, calls);
    return realRenameSync(from, to);
  });
}
/** Async rename: refuse the first `times` calls, then behave like the real one. */
function refuseAsync(times, code) {
  let calls = 0;
  return vi.spyOn(fs.promises, "rename").mockImplementation(async (from, to) => {
    calls++;
    if (calls <= times) throw refusal(code, calls);
    return realRenameAsync(from, to);
  });
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("W1207 atomic-write rename retry", () => {
  it("R1 sync: a refused replace is retried, then the write completes with no residue", () => {
    const dir = tmpDir();
    try {
      const target = path.join(dir, "state.json");
      fs.writeFileSync(target, "old");
      const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
      const spy = refuseSync(2, "EPERM");
      freshUtil().writeFileAtomicSync(target, "new");
      assert.strictEqual(fs.readFileSync(target, "utf8"), "new");
      assert.strictEqual(spy.mock.calls.length, 3, "two refusals + the real rename");
      assert.deepStrictEqual(residue(dir), []);
      assert.strictEqual(warn.mock.calls.length, 1, "the first retry leaves one warn-once trail");
      assert.match(String(warn.mock.calls[0][0]), /\[atomic-write\] rename onto .*state\.json was refused and retried/);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("R2 async: a refused replace is retried, then the write completes with no residue", async () => {
    const dir = tmpDir();
    try {
      const target = path.join(dir, "state.json");
      fs.writeFileSync(target, "old");
      const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
      const spy = refuseAsync(2, "EBUSY");
      await freshUtil().writeFileAtomic(target, "new");
      assert.strictEqual(fs.readFileSync(target, "utf8"), "new");
      assert.strictEqual(spy.mock.calls.length, 3);
      assert.deepStrictEqual(residue(dir), []);
      assert.strictEqual(warn.mock.calls.length, 1);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("R3 sync: a refusal onto a MISSING target is not a replace collision - never retried", () => {
    const dir = tmpDir();
    try {
      const target = path.join(dir, "missing.json");
      const spy = refuseSync(99, "EBUSY");
      assert.throws(() => freshUtil().writeFileAtomicSync(target, "x"), /EBUSY/);
      assert.strictEqual(spy.mock.calls.length, 1, "fails on the first refusal");
      assert.deepStrictEqual(residue(dir), [], "the temp is still cleaned up");
      assert.strictEqual(fs.existsSync(target), false);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("R4 async: a refusal onto a DIRECTORY is not a replace collision - never retried", async () => {
    const dir = tmpDir();
    try {
      const target = path.join(dir, "blocked.json");
      fs.mkdirSync(target);
      const spy = refuseAsync(99, "EPERM");
      await assert.rejects(freshUtil().writeFileAtomic(target, "nope"), /EPERM/);
      assert.strictEqual(spy.mock.calls.length, 1);
      assert.deepStrictEqual(residue(dir), []);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("R5 sync: an error whose code cannot be read surfaces as-is, with no retry (A135-5 rule)", () => {
    const dir = tmpDir();
    try {
      const target = path.join(dir, "state.json");
      fs.writeFileSync(target, "old");
      const hostile = {
        get code() {
          throw new Error("hostile getter");
        },
      };
      const spy = vi.spyOn(fs, "renameSync").mockImplementation(() => {
        throw hostile;
      });
      let thrown;
      try {
        freshUtil().writeFileAtomicSync(target, "z");
      } catch (e) {
        thrown = e;
      }
      assert.strictEqual(thrown, hostile, "the ORIGINAL error is rethrown, never the getter's");
      assert.strictEqual(spy.mock.calls.length, 1);
      assert.deepStrictEqual(residue(dir), []);
      assert.strictEqual(fs.readFileSync(target, "utf8"), "old", "the destination is untouched");
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("R6 the retry is bounded: a permanently refused replace throws its last error, destination intact, no residue", async () => {
    const dir = tmpDir();
    try {
      const target = path.join(dir, "state.json");
      fs.writeFileSync(target, "old");
      const util = freshUtil();
      const warn = vi.spyOn(console, "warn").mockImplementation(() => {});

      let n = 0;
      const spySync = vi.spyOn(fs, "renameSync").mockImplementation(() => {
        n++;
        throw refusal("EPERM", n);
      });
      assert.throws(() => util.writeFileAtomicSync(target, "a"), /EPERM: rename refused \(simulated [2-9]\)/);
      assert.ok(
        spySync.mock.calls.length >= 2 && spySync.mock.calls.length <= 10,
        `sync attempts = ${spySync.mock.calls.length}`,
      );
      spySync.mockRestore();

      let m = 0;
      const spyAsync = vi.spyOn(fs.promises, "rename").mockImplementation(async () => {
        m++;
        throw refusal("EPERM", m);
      });
      await assert.rejects(util.writeFileAtomic(target, "b"), /EPERM: rename refused \(simulated [2-9]\)/);
      assert.ok(
        spyAsync.mock.calls.length >= 2 && spyAsync.mock.calls.length <= 10,
        `async attempts = ${spyAsync.mock.calls.length}`,
      );

      assert.strictEqual(fs.readFileSync(target, "utf8"), "old");
      assert.deepStrictEqual(residue(dir), []);
      const trails = warn.mock.calls.map((c) => String(c[0]));
      assert.ok(
        trails.some((t) => /was refused and retried/.test(t)),
        "refused trail present",
      );
      assert.ok(
        trails.some((t) => /kept being refused - write abandoned/.test(t)),
        "exhausted trail present",
      );
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("R7 24 concurrent async writers onto ONE existing file all complete (the race that rejected 4 on main)", async () => {
    const dir = tmpDir();
    try {
      const target = path.join(dir, "hot.json");
      fs.writeFileSync(target, '{"i":-1}');
      const util = freshUtil();
      const settled = await Promise.allSettled(
        Array.from({ length: 24 }, (_, i) => util.writeJsonAtomic(target, { i })),
      );
      assert.deepStrictEqual(
        settled
          .filter((r) => r.status === "rejected")
          .map((r) => String(r.reason && (r.reason.code || r.reason.message))),
        [],
        "every concurrent writer must complete - a rejection here is a rename that stayed refused",
      );
      const parsed = JSON.parse(fs.readFileSync(target, "utf8"));
      assert.ok(Number.isInteger(parsed.i) && parsed.i >= 0 && parsed.i < 24, "one complete payload won");
      assert.deepStrictEqual(residue(dir), []);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("R8 a concurrent reader only ever sees a complete document while 24 writers replace the file", async () => {
    const dir = tmpDir();
    try {
      const target = path.join(dir, "hot.json");
      fs.writeFileSync(target, '{"i":-1}');
      const util = freshUtil();
      const writers = Promise.allSettled(Array.from({ length: 24 }, (_, i) => util.writeJsonAtomic(target, { i })));
      let reads = 0;
      // A reader on a realistic cadence (about 1 ms): a torn or empty file throws here.
      // A tight loop would keep the destination open almost continuously - on Windows
      // that starves EVERY writer, and a bounded retry is supposed to give up.
      for (let k = 0; k < 150; k++) {
        JSON.parse(fs.readFileSync(target, "utf8"));
        reads++;
        await new Promise((resolve) => setTimeout(resolve, 1));
      }
      const settled = await writers;
      assert.strictEqual(reads, 150);
      assert.deepStrictEqual(
        settled
          .filter((r) => r.status === "rejected")
          .map((r) => String(r.reason && (r.reason.code || r.reason.message))),
        [],
      );
      assert.ok(Number.isInteger(JSON.parse(fs.readFileSync(target, "utf8")).i));
      assert.deepStrictEqual(residue(dir), []);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("R9 the retry trail is warn-once per process, like the other two trails", () => {
    const dir = tmpDir();
    try {
      const a = path.join(dir, "a.json");
      const b = path.join(dir, "b.json");
      fs.writeFileSync(a, "old");
      fs.writeFileSync(b, "old");
      const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
      let calls = 0;
      vi.spyOn(fs, "renameSync").mockImplementation((from, to) => {
        calls++;
        if (calls % 2 === 1) throw refusal("EPERM", calls); // every write: refuse once, then succeed
        return realRenameSync(from, to);
      });
      const util = freshUtil();
      util.writeFileAtomicSync(a, "new-a");
      util.writeFileAtomicSync(b, "new-b");
      assert.strictEqual(calls, 4);
      assert.strictEqual(fs.readFileSync(a, "utf8"), "new-a");
      assert.strictEqual(fs.readFileSync(b, "utf8"), "new-b");
      assert.strictEqual(warn.mock.calls.length, 1, "two retried writes, one trail line");
      assert.match(String(warn.mock.calls[0][0]), /rename onto .*a\.json was refused and retried/);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  it("R10 source: one retry schedule, and both twins route their rename through it", () => {
    const src = fs.readFileSync(SRC, "utf8");
    assert.strictEqual(
      (src.match(/const RENAME_RETRY_DELAYS_MS = /g) || []).length,
      1,
      "the schedule is defined exactly once",
    );
    assert.match(src, /new Set\(\["EPERM", "EBUSY", "EACCES"\]\)/);
    assert.match(src, /renameSyncWithRetry\(tmp, filePath\);/, "the sync twin renames through the retry owner");
    assert.match(src, /await renameAsyncWithRetry\(tmp, filePath\);/, "the async twin renames through the retry owner");
    assert.doesNotMatch(src, /\n\s*fs\.renameSync\(tmp, filePath\);/, "the sync twin must not rename directly");
    assert.doesNotMatch(
      src,
      /\n\s*await fs\.promises\.rename\(tmp, filePath\);/,
      "the async twin must not rename directly",
    );
    // Both twins wait through the SAME jittered schedule (writers refused together
    // must not retry together).
    assert.match(src, /sleepSync\(retryDelayMs\(attempt\)\);/);
    assert.match(src, /setTimeout\(resolve, retryDelayMs\(attempt\)\)/);
  });
});
