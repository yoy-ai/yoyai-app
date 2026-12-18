/**
 * W1110-A135 pin — src/runtime/util/atomic-write.js failure trail.
 *
 * Why this exists: both recovery paths in the util were a bare `catch (_) {}`.
 * A failed mkdir and a failed temp-file unlink vanished with zero trail, so
 * "0 tmp residue" could silently stop being true and nobody could tell a
 * read-only volume from a permissions problem. The fix logs warn-once per
 * process and never changes behaviour (the original error is still thrown,
 * the mkdir path still falls through to the write attempt).
 *
 * These pins lock: warn-once semantics, that the caught error is not inspected,
 * that the caller-visible behaviour is byte-identical, and that there is no
 * bare empty catch left in the file.
 */
import fs from "fs";
import path from "path";
import { createRequire } from "module";
import { fileURLToPath } from "url";
import { describe, it, expect, afterEach, vi } from "vitest";
import { mkTmpDir } from "../helpers/tmp-dir.js";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const SRC = path.join(__dirname, "../../runtime/util/atomic-write.js");
const nodeRequire = createRequire(import.meta.url);

/**
 * Single owner for "a coded fs error". The util under test can only observe two
 * things about a caught error — `code` and `message` — so the `<CODE>: <what>`
 * message shape is spelled once here instead of 3x as inline Object.assign calls.
 */
const codedError = (code, what) => Object.assign(new Error(`${code}: ${what}`), { code });

function freshUtil() {
  delete nodeRequire.cache[nodeRequire.resolve(SRC)];
  return nodeRequire(SRC);
}

/**
 * Single owner for the per-test fixture: warn spy, freshly-loaded util, temp dir
 * and its state.json target. The spy-before-cache-bust ORDER is the load-bearing
 * part (it is what makes "logged once per process" observable), so it is pinned
 * here rather than re-derived in four tests — a missed cache-bust would silently
 * assert against a util still holding the previous test's warn-once flag.
 */
function setup() {
  const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  const util = freshUtil();
  const dir = mkTmpDir("a135-");
  return { warn, util, dir, target: path.join(dir, "state.json") };
}

describe("W1110-A135 atomic-write failure trail", () => {
  // One owner for mock teardown: restoring after every test (even a failing one)
  // is what prevents a leaked spy from reaching the next case.
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("A135-1: no bare empty catch left in the util", () => {
    const src = fs.readFileSync(SRC, "utf8");
    expect(src).not.toMatch(/catch\s*(\([^)]*\))?\s*\{\s*\}/);
    expect(src.match(/console\.warn\(/g)).toHaveLength(1);
    // [re-pin 2026-12-18, port of window #1119] The rename retry (W1207) added two warn-once trails beside
    // mkdir and temp-cleanup - renameRefused and renameExhausted - each emitted from BOTH twins through the
    // same single owner: 4 call sites -> 8. The invariant is unchanged: one `console.warn(`, every trail
    // through `_noteFailure` (deliberate re-anchor, guard-drift).
    expect(src.match(/_noteFailure\(/g)).toHaveLength(8);
  });

  it("A135-2: mkdir failure is logged once per process, then only counted", () => {
    const mkdir = vi.spyOn(fs, "mkdirSync").mockImplementation(() => {
      throw codedError("EACCES", "permission denied");
    });
    const { warn, util, dir, target } = setup();

    util.writeFileAtomicSync(target, "one");
    util.writeFileAtomicSync(target, "two");
    util.writeFileAtomicSync(target, "three");

    expect(mkdir).toHaveBeenCalled();
    expect(warn).toHaveBeenCalledTimes(1);
    expect(String(warn.mock.calls[0][0])).toContain("[atomic-write] mkdir failed");
    expect(String(warn.mock.calls[0][0])).toContain(dir);
    // Behaviour preserved: mkdir failure never blocks a write that can still work.
    expect(fs.readFileSync(target, "utf8")).toBe("three");
  });

  it("A135-3: temp cleanup failure leaves a named residue trail, original error still thrown", () => {
    vi.spyOn(fs, "renameSync").mockImplementation(() => {
      throw codedError("EBUSY", "resource busy");
    });
    vi.spyOn(fs, "unlinkSync").mockImplementation(() => {
      throw codedError("EPERM", "operation not permitted");
    });
    const { warn, util, target } = setup();

    expect(() => util.writeFileAtomicSync(target, "x")).toThrow(/EBUSY/);
    expect(() => util.writeFileAtomicSync(target, "y")).toThrow(/EBUSY/);

    expect(warn).toHaveBeenCalledTimes(1);
    const msg = String(warn.mock.calls[0][0]);
    expect(msg).toContain("[atomic-write] temp cleanup failed");
    expect(msg).toMatch(/\.tmp/);
  });

  it("A135-4: happy path is silent and round-trips JSON", () => {
    const { warn, util, dir, target } = setup();
    util.writeJsonAtomicSync(target, { ok: true, n: 7 });
    expect(JSON.parse(fs.readFileSync(target, "utf8"))).toEqual({ ok: true, n: 7 });
    expect(warn).not.toHaveBeenCalled();
    // no temp residue on success
    expect(fs.readdirSync(dir).filter((f) => f.endsWith(".tmp"))).toHaveLength(0);
  });

  it("A135-5: caught error is never inspected (hostile getter cannot throw inside the handler)", () => {
    const hostile = {
      get code() {
        throw new Error("hostile getter");
      },
      get message() {
        throw new Error("hostile getter");
      },
    };
    vi.spyOn(fs, "renameSync").mockImplementation(() => {
      throw hostile;
    });
    vi.spyOn(fs, "unlinkSync").mockImplementation(() => {
      throw hostile;
    });
    const { warn, util, target } = setup();
    // Must surface as the original failure path, not a secondary TypeError.
    expect(() => util.writeFileAtomicSync(target, "z")).toThrow();
    expect(warn).toHaveBeenCalledTimes(1);
  });

  it("A135-6: mkdir and temp-cleanup keep INDEPENDENT warn-once flags", () => {
    ["mkdirSync", "renameSync", "unlinkSync"].forEach((m) =>
      vi.spyOn(fs, m).mockImplementation(() => {
        throw codedError("EACCES", "denied");
      }),
    );
    const { warn, util, target } = setup();
    expect(() => util.writeFileAtomicSync(target, "x")).toThrow(/EACCES/);
    expect(warn).toHaveBeenCalledTimes(2); // one shared flag would emit only one
  });
});
