// factory-reset-honest.test.js — a reset that could not delete files must not report success.
//
// WHY (2026-11-23 13:00, found by scan-success-after-catch.py): the factory-reset handler collects `frFailures` — memory
// files it could NOT delete — then only writes a log line, relaunches the app, and returns {success:true}. The user is
// told the reset is done and the app restarts, while the files that would not delete are still on disk. For a product
// whose promise is "You Own Your AI", telling someone their data is erased when it is not is the worst possible lie.
// wipe-memory in the same file already answers {success:false, incomplete:true, failures}; factory-reset did not.
//
// RED on parent: handler returns {success:true} and calls app.relaunch() with frFailures non-empty.

import { describe, it, expect, vi } from "vitest";
import { createRequire } from "node:module";
import path from "node:path";

const require = createRequire(import.meta.url);
const ROOT = path.resolve(__dirname, "..", "..", "..");

function loadRegister() {
  const mod = require(path.join(ROOT, "src/ipc/memory-session-handlers.js"));
  return mod;
}

// minimal fakes: one memory dir with two files, the second one refuses to unlink
function harness({ failSecond }) {
  const handlers = new Map();
  const ipcMain = { handle: (ch, fn) => handlers.set(ch, fn) };
  const unlinked = [];
  const fsFake = {
    existsSync: () => true,
    readdirSync: () => ["a.json", "b.json"],
    unlinkSync: (p) => {
      if (failSecond && p.endsWith("b.json")) {
        const e = new Error("EACCES: permission denied");
        e.code = "EACCES";
        throw e;
      }
      unlinked.push(p);
    },
  };
  const relaunch = vi.fn();
  const deps = {
    getChatroomRelay: () => ({ history: [], saveHistory() {} }),
    getPath: (_k, dir) => path.join(dir, _k),
    dataDir: "/tmp/fake-data",
    fs: fsFake,
    path,
    log: { warn() {}, info() {}, error() {} },
    app: { relaunch, exit: vi.fn() },
  };
  loadRegister().registerMemorySessionHandlers(ipcMain, deps, (e) => ({ success: false, error: e.message }));
  return { handlers, relaunch, unlinked };
}

describe("factory-reset honesty", () => {
  it("reports failure and does NOT relaunch when a memory file could not be deleted", async () => {
    const { handlers, relaunch } = harness({ failSecond: true });
    const fn = handlers.get("factory-reset");
    expect(typeof fn).toBe("function");
    const res = await fn({});
    expect(res.success).toBe(false);
    expect(res.incomplete).toBe(true);
    // the handler wipes BOTH memory dirs (memories/ and memory/), and the fake fails b.json in each
    expect(Array.isArray(res.failures)).toBe(true);
    expect(res.failures.length).toBeGreaterThan(0);
    expect(res.failures.every((f) => f && f.path && f.error)).toBe(true);
    expect(relaunch).not.toHaveBeenCalled();
  });

  it("a clean reset still succeeds and relaunches", async () => {
    const { handlers, relaunch } = harness({ failSecond: false });
    const res = await handlers.get("factory-reset")({});
    expect(res.success).toBe(true);
    // relaunch is scheduled on a timer; the call itself is what matters
    await new Promise((r) => setTimeout(r, 1200));
    expect(relaunch).toHaveBeenCalled();
  });
});
