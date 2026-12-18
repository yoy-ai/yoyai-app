/**
 * Regression guard: writeTempAndRun() temp-INPUT cleanup.
 *
 * The bug this pins down (found 2026-10-18, W73):
 *   The `finally` block that unlinks the temp input file used a bare
 *   `try { fs.unlinkSync(tmpIn); } catch {}`.
 *
 *   That empty catch swallowed EVERY error code, not just ENOENT. ENOENT is the
 *   only expected case (cleanup is idempotent — the file may already be gone).
 *   But EACCES / EPERM / EBUSY / EROFS mean the temp file is STILL ON DISK and
 *   will never be collected — a silent disk leak inside a green test run.
 *
 * Two independent guards:
 *   1. STATIC  - the unlink of tmpIn must never be wrapped in an empty catch again,
 *                and the ENOENT narrowing must stay present.
 *   2. RUNTIME - a non-ENOENT failure MUST surface via console.warn;
 *                an ENOENT failure must stay quiet (no log spam on the happy path).
 *
 * RED proof: reverting to `} catch {}` fails guard 1 AND makes guard 2's
 * console.warn assertion fail (nothing is logged).
 */

import { describe, it, expect, vi, afterEach } from "vitest";
import fs from "fs";
import path from "path";
import { fileURLToPath } from "url";

const here = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(here, "../../..");
const APPCTRL_SRC = path.join(repoRoot, "src/yoy-app-control/index.js");

async function loadModule() {
  const mod = await import("../../yoy-app-control/index.js");
  const fn = mod.writeTempAndRun || (mod.default && mod.default.writeTempAndRun);
  expect(typeof fn).toBe("function");
  return fn;
}

/** Run writeTempAndRun with fs.unlinkSync forced to throw `err`. Returns warn spy. */
async function runWithUnlinkError(err) {
  const writeTempAndRun = await loadModule();
  const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  const realUnlink = fs.unlinkSync;
  const seen = [];
  fs.unlinkSync = (p) => {
    seen.push(p);
    throw err;
  };
  try {
    // executeHarness swallows its own failures and returns {ok:false},
    // so the binary need not exist — the finally block still runs.
    await writeTempAndRun("graph LR\n  A-->B\n", "mmd", "/nonexistent/binary", '"--version"', 5000);
  } finally {
    fs.unlinkSync = realUnlink;
    // Reclaim the temp inputs the simulation deliberately left behind.
    for (const p of seen) {
      try {
        realUnlink(p);
      } catch {
        /* already gone — nothing to reclaim */
      }
    }
  }
  return warn;
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("writeTempAndRun temp-input cleanup", () => {
  it("STATIC: unlink(tmpIn) is not wrapped in an empty catch; ENOENT narrowing present", () => {
    const src = fs.readFileSync(APPCTRL_SRC, "utf8");
    // No empty catch block anywhere near the tmpIn unlink.
    const emptyCatchAfterUnlink = /unlinkSync\(\s*tmpIn\s*\)\s*;[\s\S]{0,800}?\}\s*catch\s*(?:\([^)]*\))?\s*\{\s*\}/;
    expect(src).not.toMatch(emptyCatchAfterUnlink);
    // The narrowing that makes non-ENOENT failures visible must survive.
    expect(src).toMatch(/err\.code\s*!==\s*"ENOENT"/);
    // And it must actually log, not just compute a boolean.
    expect(src).toMatch(/console\.warn\(/);
  });

  it("RUNTIME: EACCES on cleanup surfaces via console.warn", async () => {
    const warn = await runWithUnlinkError(
      Object.assign(new Error("EACCES: permission denied, unlink"), { code: "EACCES" }),
    );
    expect(warn).toHaveBeenCalledTimes(1);
    const line = String(warn.mock.calls[0][0]);
    expect(line).toContain("cleanup failed");
    expect(line).toContain("EACCES");
  });

  it("RUNTIME: EPERM on cleanup surfaces via console.warn", async () => {
    const warn = await runWithUnlinkError(
      Object.assign(new Error("EPERM: operation not permitted"), { code: "EPERM" }),
    );
    expect(warn).toHaveBeenCalledTimes(1);
    expect(String(warn.mock.calls[0][0])).toContain("EPERM");
  });

  it("RUNTIME: ENOENT on cleanup stays quiet (no log spam on the normal path)", async () => {
    const warn = await runWithUnlinkError(
      Object.assign(new Error("ENOENT: no such file or directory"), { code: "ENOENT" }),
    );
    expect(warn).not.toHaveBeenCalled();
  });
});
