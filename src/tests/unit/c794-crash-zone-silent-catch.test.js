/**
 * C794 — crash-zone silent-catch pin (2026-11-09, AME heartbeat)
 *
 * WHY THIS EXISTS
 * ---------------
 * `src/main/crash-zone.js` had four empty catch blocks. That zone's only job is
 * to preserve crash evidence, so every swallow there destroys the very thing it
 * exists to keep. One of them was a real behaviour bug, not just missing
 * observability:
 *
 *   site 2 — `unlinkSync(crash.log.old)` fails (stale/read-only/locked file).
 *            The catch was silent, then `renameSync(crash.log, crash.log.old)`
 *            runs anyway. On Windows rename does NOT overwrite, so it throws,
 *            the outer catch swallows it, and rotation is skipped FOREVER —
 *            the documented 50MB cap silently stops holding while crash.log
 *            grows unbounded. Nobody would ever see why.
 *
 * WHAT THIS LOCKS (behaviour, not grep)
 * -------------------------------------
 *  G1 happy path still writes the entry (the fix did not break the writer)
 *  G2 append failure: never throws + reports CODE once (warn-once, bounded)
 *  G3 stat failure EACCES: reported, and append still attempted (fail-open)
 *  G4 stat failure ENOENT: NOT reported (normal first-crash, would be noise)
 *  G5 unlink failure: reported with code, rename still attempted (fail-open)
 *  G6 console.error throws: reported once, entry still reaches crash.log
 *  G7 rotation still happens past the cap
 *  G8 source pin: zero empty catch bodies, never-throws contract intact,
 *     50MB cap exported — a silent `catch` cannot come back here
 *
 * The reporter is src/runtime/logger, which is hardened for ENOSPC/EIO and
 * cannot throw (logger.js L50-140) — required, because this code runs inside a
 * crash, and a throwing logger would turn "crash" into "crash loop".
 */

const fs = require("fs");
const os = require("os");
const path = require("path");
const logger = require("../../runtime/logger");
const { createCrashZone } = require("../../main/crash-zone");

const SRC = path.join(__dirname, "../../main/crash-zone.js");

function tmpCtx() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "c794-crashzone-"));
  // The zone resolves the log dir through runtime/paths (DATA_DIR/system/logs),
  // NOT DATA_DIR itself — derive the real path instead of assuming, or the test
  // asserts against a file the zone never writes.
  const logFile = require("../../runtime/paths").getPath("logs", dir) + path.sep + "crash.log";
  // The zone mkdirs the log dir itself; tests that pre-seed crash.log must create it,
  // otherwise writeFileSync throws ENOENT and the failure looks like a zone bug.
  fs.mkdirSync(path.dirname(logFile), { recursive: true });
  return { ctx: { DATA_DIR: dir }, dir, logFile };
}

/** Drop comments so an empty catch written in prose cannot fail a code pin. */
function stripComments(src) {
  return src.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:])\/\/[^\n]*/g, "$1");
}

/** Capture logger calls without touching the hardened implementation. */
function captureLogger() {
  const calls = { warn: [], error: [] };
  const origWarn = logger.warn;
  const origError = logger.error;
  logger.warn = (msg, ...rest) => {
    calls.warn.push(String(msg));
    return undefined;
  };
  logger.error = (msg, ...rest) => {
    calls.error.push(String(msg));
    return undefined;
  };
  return {
    calls,
    restore() {
      logger.warn = origWarn;
      logger.error = origError;
    },
  };
}

function patchFs(patches) {
  const saved = {};
  for (const [name, fn] of Object.entries(patches)) {
    saved[name] = fs[name];
    fs[name] = fn;
  }
  return () => {
    for (const name of Object.keys(patches)) fs[name] = saved[name];
  };
}

describe("C794 crash-zone silent-catch pin", () => {
  test("G1: happy path writes the crash entry (writer unbroken)", () => {
    const { ctx, logFile, dir } = tmpCtx();
    const cap = captureLogger();
    try {
      const { writeCrashLog } = createCrashZone(ctx);
      writeCrashLog("uncaughtException", "boom: test-entry");
      const body = fs.readFileSync(logFile, "utf8");
      expect(body).toContain("uncaughtException: boom: test-entry");
      expect(cap.calls.error).toHaveLength(0);
    } finally {
      cap.restore();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  test("G2: append failure never throws, reports the CODE, and reports only once", () => {
    const { ctx, dir } = tmpCtx();
    const cap = captureLogger();
    const restore = patchFs({
      appendFileSync: () => {
        const e = new Error("no space left on device");
        e.code = "ENOSPC";
        throw e;
      },
    });
    try {
      const { writeCrashLog } = createCrashZone(ctx);
      expect(() => writeCrashLog("uncaughtException", "boom-1")).not.toThrow();
      // second failure with the same code must NOT re-report (bounded warn-once)
      expect(() => writeCrashLog("uncaughtException", "boom-2")).not.toThrow();
      expect(cap.calls.error).toHaveLength(1);
      expect(cap.calls.error[0]).toContain("ENOSPC");
      expect(cap.calls.error[0]).toContain("CRASH LOG WRITE FAILED");
      // the lost entry is named, so an operator can reconstruct it from stderr
      expect(cap.calls.error[0]).toContain("boom-1");
    } finally {
      restore();
      cap.restore();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  test("G3: statSync EACCES is reported AND rotation/append still attempted (fail-open)", () => {
    const { ctx, dir, logFile } = tmpCtx();
    const cap = captureLogger();
    let renameCalls = 0;
    const restore = patchFs({
      statSync: () => {
        const e = new Error("permission denied");
        e.code = "EACCES";
        throw e;
      },
      renameSync: (a, b) => {
        renameCalls++;
        return fs.copyFileSync(a, b);
      },
    });
    try {
      const { writeCrashLog } = createCrashZone(ctx);
      expect(() => writeCrashLog("uncaughtException", "eacces-entry")).not.toThrow();
      expect(cap.calls.warn.join("\n")).toContain("EACCES");
      expect(cap.calls.warn.join("\n")).toContain("rotation skipped");
      // fail-open: the entry still landed even though rotation could not be sized
      expect(fs.readFileSync(logFile, "utf8")).toContain("eacces-entry");
      expect(renameCalls).toBe(0);
    } finally {
      restore();
      cap.restore();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  test("G4: statSync ENOENT (normal first crash) is NOT reported", () => {
    const { ctx, dir, logFile } = tmpCtx();
    const cap = captureLogger();
    const restore = patchFs({
      statSync: () => {
        const e = new Error("no such file");
        e.code = "ENOENT";
        throw e;
      },
    });
    try {
      const { writeCrashLog } = createCrashZone(ctx);
      writeCrashLog("uncaughtException", "first-crash");
      expect(cap.calls.warn).toHaveLength(0);
      expect(cap.calls.error).toHaveLength(0);
      expect(fs.readFileSync(logFile, "utf8")).toContain("first-crash");
    } finally {
      restore();
      cap.restore();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  test("G5: unlinkSync failure is reported with its code, and the rename is still attempted", () => {
    const { ctx, dir, logFile } = tmpCtx();
    const cap = captureLogger();
    fs.writeFileSync(logFile, "x".repeat(64));
    const restore = patchFs({
      statSync: () => ({ size: 51 * 1024 * 1024 }), // over the 50MB cap
      unlinkSync: () => {
        const e = new Error("resource busy or locked");
        e.code = "EBUSY";
        throw e;
      },
    });
    try {
      const { writeCrashLog } = createCrashZone(ctx);
      expect(() => writeCrashLog("uncaughtException", "rotate-entry")).not.toThrow();
      const warned = cap.calls.warn.join("\n");
      expect(warned).toContain("EBUSY");
      expect(warned).toContain("crash.log.old");
      // fail-open: rotation proceeded (old file rewritten, new entry appended)
      expect(fs.existsSync(logFile + ".old")).toBe(true);
      expect(fs.readFileSync(logFile, "utf8")).toContain("rotate-entry");
    } finally {
      restore();
      cap.restore();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  test("G6: console.error throwing is reported once and the entry still reaches disk", () => {
    const { ctx, dir, logFile } = tmpCtx();
    const cap = captureLogger();
    const origConsoleError = console.error;
    console.error = () => {
      const e = new Error("broken pipe");
      e.code = "EPIPE";
      throw e;
    };
    try {
      const { writeCrashLog } = createCrashZone(ctx);
      expect(() => writeCrashLog("uncaughtException", "console-dead")).not.toThrow();
      expect(() => writeCrashLog("uncaughtException", "console-dead-2")).not.toThrow();
      expect(cap.calls.warn).toHaveLength(1);
      expect(cap.calls.warn[0]).toContain("EPIPE");
      expect(cap.calls.warn[0]).toContain("console.error failed");
      expect(fs.readFileSync(logFile, "utf8")).toContain("console-dead");
    } finally {
      console.error = origConsoleError;
      cap.restore();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  test("G7: rotation still happens past the 50MB cap", () => {
    const { ctx, dir, logFile } = tmpCtx();
    const cap = captureLogger();
    fs.writeFileSync(logFile, "old-content");
    const restore = patchFs({
      statSync: () => ({ size: 50 * 1024 * 1024 + 1 }),
    });
    try {
      const { writeCrashLog, CRASH_LOG_MAX_BYTES } = createCrashZone(ctx);
      expect(CRASH_LOG_MAX_BYTES).toBe(50 * 1024 * 1024);
      writeCrashLog("uncaughtException", "post-rotation");
      expect(fs.readFileSync(logFile + ".old", "utf8")).toContain("old-content");
      expect(fs.readFileSync(logFile, "utf8")).toContain("post-rotation");
      expect(cap.calls.warn).toHaveLength(0);
      expect(cap.calls.error).toHaveLength(0);
    } finally {
      restore();
      cap.restore();
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  test("G8: source pin — no empty catch may return, never-throws contract intact", () => {
    const raw = fs.readFileSync(SRC, "utf8");
    const src = stripComments(raw);
    // 1. zero empty catch bodies (the shape this tick removed)
    expect(src).not.toMatch(/catch\s*\([^)]*\)\s*\{\s*\}/);
    expect(src).not.toMatch(/catch\s*\{\s*\}/);
    // 2. every swallow path routes through the hardened logger
    const warnSites = (src.match(/logger\.warn\(/g) || []).length;
    const errorSites = (src.match(/logger\.error\(/g) || []).length;
    expect(warnSites).toBe(3); // console / unlink / stat
    expect(errorSites).toBe(1); // append (crash entry lost)
    // 3. codes, never bare messages
    expect(src).toContain("_diagCode");
    expect(src).not.toMatch(/catch[^}]*_\s*\.\s*message/);
    // 4. never-throws contract + re-entry guard preserved
    expect(src).toContain("if (_crashLogWriting) return;");
    expect(src).toContain("} finally {\n      _crashLogWriting = false;");
    expect(src).not.toMatch(/^\s*throw\s/m);
    // 5. bounded warn-once (a permanently broken disk must not flood)
    expect(src).toContain("DIAG_MAX_KEYS");
    expect(src).toMatch(/_diagSeen\.delete/);
    // 6. cap still exported to main.js
    expect(src).toContain("return { writeCrashLog, CRASH_LOG_MAX_BYTES };");
  });
});
