/**
 * w1231 — whisper-server spawn race lock (2026-12-21)
 * ─────────────────────────────────────────────────────────────────────────
 * WHY: two YOY instances booting in the same minute both passed the
 * health/settle checks in _spawnOrReuse and each spawned a whisper-server on
 * the SAME port (mini2 17:32: two servers ~1.8GB resident each = ~3.5GB
 * wasted; same on MacBook and mini1). HOST-SHARE wants ONE owner + N clients.
 *
 * This pins the O_EXCL lock that serialises the spawn DECISION:
 *   - first caller acquires; second caller gets null (waits, then reuses)
 *   - release frees it for the next caller
 *   - a stale lock (holder died >30s ago) is cleared and re-acquired
 */
const { describe, it, expect } = global;
const fs = require("fs");
const os = require("os");
const path = require("path");

process.env.YOY_WHISPER_SERVER_PORT = process.env.YOY_WHISPER_SERVER_PORT || "18439";

const {
  __spawnLockFile,
  __tryAcquireSpawnLock,
  __releaseSpawnLock,
} = require("../../runtime/whisper-server-manager.js");

const PORT = 18439;

describe("w1231 — whisper spawn lock", () => {
  it("lock file lives in tmp and names the port", () => {
    const f = __spawnLockFile(PORT);
    expect(f).toContain("yoy-whisper-spawn-");
    expect(f).toContain(String(PORT));
    expect(f.startsWith(os.tmpdir())).toBe(true);
  });

  it("acquire → second caller loses → release → next caller wins", () => {
    try {
      fs.unlinkSync(__spawnLockFile(PORT));
    } catch (_e) {
      /* fresh tmp — nothing to clear */
    }
    const a = __tryAcquireSpawnLock(PORT);
    expect(a).toBeTruthy();
    const b = __tryAcquireSpawnLock(PORT);
    expect(b).toBe(null);
    __releaseSpawnLock(a);
    const c = __tryAcquireSpawnLock(PORT);
    expect(c).toBeTruthy();
    __releaseSpawnLock(c);
  });

  it("a stale lock (>30s) is cleared and re-acquired", () => {
    const f = __spawnLockFile(PORT);
    try {
      fs.unlinkSync(f);
    } catch (_e) {
      /* ignore */
    }
    fs.writeFileSync(f, "99999");
    const old = new Date(Date.now() - 60_000);
    fs.utimesSync(f, old, old);
    const got = __tryAcquireSpawnLock(PORT);
    expect(got).toBeTruthy();
    expect(fs.existsSync(f)).toBe(true);
    expect(String(fs.readFileSync(f, "utf8"))).toBe(String(process.pid));
    __releaseSpawnLock(got);
    expect(fs.existsSync(f)).toBe(false);
  });
});
