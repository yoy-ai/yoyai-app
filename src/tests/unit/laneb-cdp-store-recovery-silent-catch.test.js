/**
 * [LaneB 2026-11-09] Pin tests — cdp-session-store + cdp-render-recovery
 * silent-catch fixes (audit S5). Behavior pins, fail-open semantics locked:
 *
 *   1. corrupt store file  -> counter + warn EXACTLY once + fresh-store reset
 *   2. missing store file  -> counted, NEVER warned (absence != failure)
 *   3. atomic write failure-> counter + warn-once + recordAttach still returns
 *   4. verify probe throws -> verdict stays false (never counts as recovery)
 *                             + counter + warn exactly once
 *   5. healthy probe       -> recovered, zero visibility tax (no warn)
 *
 * Hermetic: store path points at real temp files (deterministic failures);
 * cdp-render is stubbed via the additive impl seam (NOT vi.mock — CJS module).
 */
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import cdpStore from "../../tools/cdp-session-store.js";
import rr from "../../tools/cdp-render-recovery.js";
import { mkTmpDir } from "../helpers/tmp-dir.js";

let warnSpy;

const tmpDir = () => mkTmpDir("laneb-cdp-store-");

beforeEach(() => {
  cdpStore.__laneBResetForTests();
  rr.__laneBResetForTests();
  rr.__setLaneBRenderForTests({
    waitSettled: async () => ({ ok: true }),
    freshNav: async () => ({ ok: true }),
  });
  warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
});

afterEach(() => {
  warnSpy.mockRestore();
  rr.__setLaneBRenderForTests(null);
  cdpStore._setStorePathForTests(null);
});

describe("[LaneB] cdp-session-store surfacing", () => {
  it("corrupt store file: counter climbs, warn EXACTLY once, fresh-store fail-open", () => {
    const dir = tmpDir();
    const p = path.join(dir, "store.json");
    fs.writeFileSync(p, "{ this is not json !!");
    cdpStore._setStorePathForTests(p);
    const st = cdpStore._load();
    // fail-open pin: corrupt file still yields a usable fresh store
    expect(st).toEqual({ version: 1, origins: {}, lastSession: null });
    expect(cdpStore.__laneBCounters().storeLoadCorrupt).toBe(1);
    cdpStore._load(); // second load: counted again...
    expect(cdpStore.__laneBCounters().storeLoadCorrupt).toBe(2);
    // ...but warned NOT again
    const warns = warnSpy.mock.calls.filter((c) => String(c[0]).includes("corrupt/unreadable"));
    expect(warns.length).toBe(1);
  });

  it("missing store file (ENOENT): counted, NEVER warned", () => {
    const dir = tmpDir();
    cdpStore._setStorePathForTests(path.join(dir, "never-exists.json"));
    const st = cdpStore._load();
    expect(st.origins).toEqual({});
    expect(cdpStore.__laneBCounters().storeLoadMissing).toBe(1);
    expect(warnSpy).not.toHaveBeenCalled();
  });

  it("atomic write failure: counter + warn-once + recordAttach still returns session (fail-open pin)", () => {
    // parent is a FILE -> openSync(tmp,"w") throws ENOTDIR deterministically
    const f = path.join(os.tmpdir(), "laneb-file-" + Date.now() + ".json");
    fs.writeFileSync(f, "{}");
    cdpStore._setStorePathForTests(path.join(f, "sub", "store.json"));
    const rec = cdpStore.recordAttach({ ok: true, alreadyRunning: false }, { profileMode: "default", tabs: 3 });
    // fail-open pin: caller got its value; write failure never throws
    expect(rec).toBeTruthy();
    expect(rec.ok).toBe(true);
    expect(rec.tabs).toBe(3);
    expect(cdpStore.__laneBCounters().atomicWriteFailed).toBe(1);
    let warns = warnSpy.mock.calls.filter((c) => String(c[0]).includes("NOT persisted"));
    expect(warns.length).toBe(1);
    // second failure: counter climbs, warn does not
    cdpStore.recordAttach({ ok: false }, {});
    expect(cdpStore.__laneBCounters().atomicWriteFailed).toBe(2);
    warns = warnSpy.mock.calls.filter((c) => String(c[0]).includes("NOT persisted"));
    expect(warns.length).toBe(1);
  });
});

describe("[LaneB] cdp-render-recovery verify-probe surfacing", () => {
  it("throwing probe: verdict stays false (never recovery) + counter + warn exactly once", async () => {
    const res = await rr.recover({
      verify: () => {
        throw new Error("probe-boom");
      },
      verifyRetries: 0,
      pauseMs: 200,
      killKey: "LANEB_TEST_KILL_NEVER_SET",
      why: "unit",
    });
    // fail-open pins
    expect(res.ok).toBe(false);
    expect(res.recovered).toBe(false);
    expect(res.exhausted).toBe(true); // probe throws must NEVER count as recovery
    // surfacing
    expect(rr.__laneBCounters().verifyProbeThrows).toBe(2); // one per rung
    const warns = warnSpy.mock.calls.filter((c) => String(c[0]).includes("verify probe threw"));
    expect(warns.length).toBe(1); // warn exactly once per process
  });

  it("healthy probe: recovered, zero visibility tax", async () => {
    const res = await rr.recover({
      verify: () => true,
      verifyRetries: 0,
      killKey: "LANEB_TEST_KILL_NEVER_SET",
      why: "unit",
    });
    expect(res.ok).toBe(true);
    expect(res.recovered).toBe(true);
    expect(rr.__laneBCounters().verifyProbeThrows).toBe(0);
    expect(warnSpy).not.toHaveBeenCalled();
  });
});
