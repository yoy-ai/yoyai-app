/**
 * W1110-A137 pin — attachment-ledger persist-failure trail
 *
 * Target: src/chatroom/attachment-ledger.js
 *
 * Before this fix the module had two EMPTY catches on the attachment-memory
 * persistence path, so the two ways that memory dies left zero evidence:
 *
 *   1. loadLedger() quarantine — corrupt ledger found, rename to `.corrupt-<ts>`
 *      throws (EPERM / dir locked / disk full) → swallowed by a bare empty-body catch.
 *      Next saveLedger() overwrites the corrupt bytes: forensic evidence gone,
 *      and the caller only ever sees `[]`.
 *   2. saveLedger() legacy scratch sweep — same bare empty-body shape. Benign for bytes, but
 *      it hid the fact that the sweep keeps failing (Windows EPERM is routine).
 *
 * The third site — saveLedger()'s outer `catch (_e) { return false; }` — was
 * already auditor-exempt (it returns a signal), but the ONLY caller
 * (relay-pm-pipeline.js:541) ignores that return value, so a write failure is
 * silently "the user's attachments are forgotten next turn". It now counts +
 * warns once too.
 *
 * Contract pinned here: never throws, returns identical values, never reads the
 * caught error object (A128 lesson: a hostile getter re-throws inside the
 * handler), warn-once per class, counts readable via getFailureCounters().
 */

// vitest globals (vitest.config.js: globals:true) — do NOT require("vitest")
// from a CommonJS test: the package throws "cannot be imported in a CommonJS
// module using require()".
const fs = require("node:fs");
const os = require("node:os");
const path = require("node:path");

const { loadLedger, saveLedger, ledgerPath, getFailureCounters } = require("../../chatroom/attachment-ledger");

let tmpRoot;
let warnSpy;
let realWarn;

beforeEach(() => {
  tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "al137-"));
  realWarn = console.warn;
  warnSpy = [];
  console.warn = (...args) => warnSpy.push(args.join(" "));
});

afterEach(() => {
  console.warn = realWarn;
  try {
    fs.chmodSync(tmpRoot, 0o700);
  } catch {
    /* best effort */
  }
  fs.rmSync(tmpRoot, { recursive: true, force: true });
});

describe("A137-1 saveLedger write failure leaves a trail (never throws)", () => {
  it("returns false, increments the save counter, warns once", () => {
    // A *file* used as the topic dir: mkdirSync is skipped (existsSync true) and
    // the atomic write's target path is `file/attachments-ledger.json` → ENOTDIR.
    const notADir = path.join(tmpRoot, "not-a-dir");
    fs.writeFileSync(notADir, "x");

    const before = getFailureCounters().save;
    expect(() => saveLedger(notADir, [{ assetId: "att_1" }])).not.toThrow();
    const r1 = saveLedger(notADir, [{ assetId: "att_1" }]);
    const r2 = saveLedger(notADir, [{ assetId: "att_1" }]);

    expect(r1).toBe(false);
    expect(r2).toBe(false);
    const after = getFailureCounters().save;
    expect(after).toBeGreaterThanOrEqual(before + 3);
    // warn-once per process for this class (other tests in this file may have
    // already tripped it → assert "at most one" in the observed window).
    const saveWarns = warnSpy.filter((l) => l.includes("寫入 ledger 失敗"));
    expect(saveWarns.length).toBeLessThanOrEqual(1);
  });

  it("still returns false for a missing topicDir without throwing", () => {
    expect(saveLedger(null, [])).toBe(false);
    expect(() => saveLedger(undefined, [{ attachmentId: "a" }])).not.toThrow();
  });
});

describe("A137-2 quarantine rename failure is counted, not swallowed", () => {
  it("counts quarantineFail and still returns [] (bytes stay put)", () => {
    const dir = path.join(tmpRoot, "topic-corrupt");
    fs.mkdirSync(dir, { recursive: true });
    const p = ledgerPath(dir);
    fs.writeFileSync(p, "{ this is not json");

    // Read-only dir → renameSync inside it fails (EACCES), which is exactly the
    // "quarantine impossible" case that used to be silent.
    fs.chmodSync(dir, 0o500);

    const before = getFailureCounters().quarantine;
    let out;
    expect(() => {
      out = loadLedger(dir);
    }).not.toThrow();

    expect(out).toEqual([]);
    expect(getFailureCounters().quarantine).toBe(before + 1);
    // Bytes preserved: the file could not be moved, so it must still be there.
    fs.chmodSync(dir, 0o700);
    expect(fs.existsSync(p)).toBe(true);
  });

  it("healthy quarantine path is unchanged: renames to .corrupt-* and returns []", () => {
    const dir = path.join(tmpRoot, "topic-corrupt-ok");
    fs.mkdirSync(dir, { recursive: true });
    const p = ledgerPath(dir);
    fs.writeFileSync(p, "[[[");

    const before = getFailureCounters().quarantine;
    expect(loadLedger(dir)).toEqual([]);
    expect(getFailureCounters().quarantine).toBe(before);
    expect(fs.existsSync(p)).toBe(false);
    expect(fs.readdirSync(dir).some((f) => f.includes(".corrupt-"))).toBe(true);
  });
});

describe("A137-3 happy path unchanged (roundtrip + cap + filter)", () => {
  it("saves and reloads handles, filters junk, caps at 200", () => {
    const dir = path.join(tmpRoot, "topic-ok");
    fs.mkdirSync(dir, { recursive: true });

    const handles = Array.from({ length: 260 }, (_, i) => ({ assetId: `att_${i}` }));
    handles.push({ nope: 1 }, null, "junk");

    // Counters are module-scope by design (they accumulate across the whole
    // process), so assert a DELTA — an earlier test in this file already
    // tripped the save class on purpose.
    const saveBefore = getFailureCounters().save;
    expect(saveLedger(dir, handles)).toBe(true);
    const loaded = loadLedger(dir);
    expect(loaded.length).toBe(200);
    expect(loaded[0].assetId).toBe("att_0");
    expect(getFailureCounters().save).toBe(saveBefore);
  });
});

describe("A137-4 never reads the caught error object (A128)", () => {
  it("source has no `_e.` / `_.` member reads inside the handlers", () => {
    const src = fs.readFileSync(path.join(__dirname, "..", "..", "chatroom", "attachment-ledger.js"), "utf8");
    expect(src).not.toMatch(/catch \(\w+\)[\s\S]{0,400}\b_e\./);
    expect(src).not.toMatch(/catch \(\w+\)[\s\S]{0,200}\b_\.(message|stack|code)/);
    // and the two audit sites really are populated now
    expect(src).toContain("_attachmentLedgerFailures.quarantine += 1");
    expect(src).toContain("_attachmentLedgerFailures.scratchSweepFail += 1");
    expect(src).toContain("_attachmentLedgerFailures.save += 1");
  });
});

describe("A137-5 getFailureCounters is a snapshot, not live state", () => {
  it("mutating the returned object does not affect internals", () => {
    const snap = getFailureCounters();
    snap.save = 99999;
    expect(getFailureCounters().save).not.toBe(99999);
  });
});
