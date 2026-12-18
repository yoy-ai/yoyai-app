/**
 * [2026-11-09] write-queue silent-catch answers — pin test
 * Locks the two audit-cleared EMPTY sites (07:37 tick):
 *   1. mkdir — recursive mkdir does NOT throw on existing dirs, so the
 *      catch only sees REAL failures. Was: silently swallowed → misleading
 *      ENOENT from openSync downstream. Now: warn + rethrow.
 *   2. tmp-cleanup — orphan tmp after a failed write was invisible.
 *      Now: warn (main error still takes precedence and throws).
 * Convention: tools.js DF-probe 64ca4cae1, summarizer bb33af9a9,
 * store-sessions e339a6310 (globals style — no vitest import).
 *
 * [2026-11-09 fix] spies use vi.spyOn, NOT jest.spyOn. This suite runs on
 * vitest (`npm test` = `vitest run`) and vitest's globals:true exposes only
 * `vi` — there is NO `jest` global and no jest dependency in package.json
 * (r110 lesson: lane-governor-create-tracked/focus-guard both document
 * "vitest has NO jest global"). 00cca41a8 flipped vi.*→jest.* believing the
 * suite ran under Jest; the flip is deterministic-red in vitest
 * (ReferenceError: jest is not defined). Re-flipped back to vi.* — the
 * ORIGINAL 0506289c1 shape — verified 4/4 green on this runner.
 */
const fs = require("fs");
const os = require("os");
const path = require("path");
const { WriteQueue } = require("../../memory-dci-pure/write-queue");

let warns;
let origWarn;
let tmpRoot;
const spies = [];

beforeEach(() => {
  warns = [];
  origWarn = console.warn;
  console.warn = (...a) => warns.push(a.join(" "));
  tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "wq-silent-"));
});

afterEach(() => {
  console.warn = origWarn;
  while (spies.length) spies.pop().mockRestore();
  fs.rmSync(tmpRoot, { recursive: true, force: true });
});

describe("write-queue silent-catch answers (Bible §5)", () => {
  it("mkdir: real failure (ENOTDIR) now warns AND rethrows — no more silent ENOENT masquerade", () => {
    const notADir = path.join(tmpRoot, "plain-file");
    fs.writeFileSync(notADir, "i am a file");
    const target = path.join(notADir, "sub"); // parent is a FILE → ENOTDIR
    let threw = null;
    try {
      WriteQueue.mkdir(target);
    } catch (e) {
      threw = e;
    }
    expect(threw).toBeTruthy();
    expect(threw.code).toBe("ENOTDIR");
    expect(warns.some((w) => w.includes("[WriteQueue] mkdir failed"))).toBe(true);
  });

  it("mkdir: existing dir stays zero-noise (recursive never throws on existing)", () => {
    expect(() => WriteQueue.mkdir(tmpRoot)).not.toThrow();
    expect(() => WriteQueue.mkdir(tmpRoot)).not.toThrow();
    expect(warns.length).toBe(0);
  });

  it("writeFileAtomicSync: mid-write failure + failed cleanup → orphan warn fires, MAIN error still throws", () => {
    const target = path.join(tmpRoot, "cards.json");
    // Simulate: rename succeeds-then-fails? No — make rename throw a disk error
    // AFTER the tmp file exists, and make unlink ALSO fail (orphan scenario).
    spies.push(
      vi.spyOn(fs, "renameSync").mockImplementation(() => {
        throw Object.assign(new Error("EIO: simulated disk error during rename"), { code: "EIO" });
      }),
    );
    spies.push(
      vi.spyOn(fs, "unlinkSync").mockImplementation(() => {
        throw Object.assign(new Error("EPERM: cannot unlink"), { code: "EPERM" });
      }),
    );
    let threw = null;
    try {
      WriteQueue.writeFileAtomicSync(target, "{}");
    } catch (e) {
      threw = e;
    }
    // MAIN error propagates (not masked by the cleanup failure)
    expect(threw).toBeTruthy();
    expect(threw.code).toBe("EIO");
    // Orphan-cleanup failure still has a voice — but the VOICE MOVED WITH THE
    // MECHANISM. write-queue no longer owns cleanup; it delegates to
    // atomic-write (#3425), so the warning is emitted there. Pinning the old
    // "[WriteQueue] tmp cleanup failed" prefix would pin a copy of the
    // mechanism that no longer exists, and would go green again the moment
    // someone re-introduced the duplicate. Pin the CONTRACT instead: a failure
    // to clean up names the orphaned .tmp path, and the MAIN error still wins.
    expect(warns.some((w) => w.includes("temp cleanup failed") && w.includes(".tmp"))).toBe(true);
  });

  it("writeFileAtomicSync: happy path unchanged — atomic write, .bak rotation, no tmp residue, zero noise", () => {
    const target = path.join(tmpRoot, "topic.json");
    WriteQueue.writeFileAtomicSync(target, JSON.stringify({ v: 1 }));
    expect(JSON.parse(fs.readFileSync(target, "utf8"))).toEqual({ v: 1 });
    WriteQueue.writeFileAtomicSync(target, JSON.stringify({ v: 2 }));
    expect(JSON.parse(fs.readFileSync(target + ".bak", "utf8"))).toEqual({ v: 1 });
    const residue = fs.readdirSync(tmpRoot).filter((f) => f.endsWith(".tmp"));
    expect(residue).toEqual([]);
    expect(warns.length).toBe(0);
  });
});
