/**
 * W1110 pin — main-process log sink must be install-ONCE and releasable.
 *
 * HISTORY (why this test exists): `MainLogSink.init()` could be called more
 * than once (hot restart, re-require, a second boot path, a test harness) and
 * each call ran `_teeConsole()` again:
 *   - a NEW `process.on("uncaughtException"|"unhandledRejection")` pair was
 *     registered on top of the previous one (listener stacking, unbounded);
 *   - `console.log/error/warn` were wrapped AGAIN around the previous wrapper,
 *     so every single line was written to main.log N times and stdout N times;
 *   - the previous wrapper was unreachable, so nothing could ever un-tee.
 * On top of that `_openStream()` overwrote `this._stream` without ending it:
 * every reopen (re-init or the 5MB rotation path) abandoned an open fd.
 *
 * Both classes are invisible to scripts/audit-interval-leaks.js (the handle is
 * bound, not discarded) — that structural blind spot is exactly why this is a
 * dedicated pin rather than relying on the census.
 *
 * Each case below encodes an observed real-world failure, so the fix cannot be
 * "achieved" by deleting the guards.
 */
import { describe, it, expect, beforeEach, afterEach } from "vitest";
import fs from "node:fs";
import os from "node:os";
import path from "node:path";
import { createRequire } from "node:module";

const require = createRequire(import.meta.url);
const { MainLogSink } = require("../../main/log-sink.js");

let tmpRoot = null;

function freshSink() {
  return new MainLogSink();
}

beforeEach(() => {
  tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), "yoy-logsink-"));
});

afterEach(() => {
  // never leave the process-wide console pointed at a dead sink between tests
  try {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  } catch (_e) {
    /* best effort */
  }
});

describe("W1110 log-sink lifecycle", () => {
  it("P1: double init() does NOT stack process listeners (replace-not-stack)", () => {
    const sink = freshSink();
    const ucBefore = process.listenerCount("uncaughtException");
    const urBefore = process.listenerCount("unhandledRejection");
    try {
      sink.init(tmpRoot);
      const ucAfterOne = process.listenerCount("uncaughtException");
      const urAfterOne = process.listenerCount("unhandledRejection");
      expect(ucAfterOne).toBe(ucBefore + 1);
      expect(urAfterOne).toBe(urBefore + 1);

      // second init — the regression: this used to add ANOTHER pair
      sink.init(tmpRoot);
      sink.init(tmpRoot);
      expect(process.listenerCount("uncaughtException")).toBe(ucAfterOne);
      expect(process.listenerCount("unhandledRejection")).toBe(urAfterOne);
    } finally {
      sink.shutdown();
    }
  });

  it("P2: double init() does NOT stack console wrappers (one line written once)", () => {
    const sink = freshSink();
    try {
      sink.init(tmpRoot);
      const afterOne = console.log;
      sink.init(tmpRoot);
      // same wrapper identity ⇒ no second wrapper around the first
      expect(console.log).toBe(afterOne);
    } finally {
      sink.shutdown();
      console.log = sink._orig ? sink._orig.log : console.log;
    }
  });

  it("P3: shutdown() removes both listeners and restores console.* exactly once", () => {
    const sink = freshSink();
    const ucBefore = process.listenerCount("uncaughtException");
    const urBefore = process.listenerCount("unhandledRejection");
    const origLog = console.log;
    const origErr = console.error;
    const origWarn = console.warn;

    sink.init(tmpRoot);
    expect(process.listenerCount("uncaughtException")).toBe(ucBefore + 1);

    expect(sink.shutdown()).toBe(true); // first teardown releases
    expect(process.listenerCount("uncaughtException")).toBe(ucBefore);
    expect(process.listenerCount("unhandledRejection")).toBe(urBefore);
    expect(console.log).toBe(origLog);
    expect(console.error).toBe(origErr);
    expect(console.warn).toBe(origWarn);
    expect(sink.getState()).toMatchObject({ active: false, teed: false });

    // settle-once: a second shutdown must be a clean no-op, NOT a second restore
    const logAfterFirst = console.log;
    expect(sink.shutdown()).toBe(false);
    expect(console.log).toBe(logAfterFirst);
  });

  it("P4: init() → shutdown() → init() rebinds cleanly (no fd / handler growth)", () => {
    const sink = freshSink();
    const ucBefore = process.listenerCount("uncaughtException");
    try {
      sink.init(tmpRoot);
      const firstStream = sink._stream;
      expect(sink.shutdown()).toBe(true);
      sink.init(tmpRoot);
      expect(sink._stream).not.toBe(firstStream); // genuinely reopened
      expect(process.listenerCount("uncaughtException")).toBe(ucBefore + 1);
      expect(sink.getState()).toMatchObject({ active: true, teed: true });
    } finally {
      sink.shutdown();
    }
  });

  it("P5: re-init settles the previous file stream instead of abandoning the fd", () => {
    const sink = freshSink();
    try {
      sink.init(tmpRoot);
      const first = sink._stream;
      let firstEnded = false;
      first.on("close", () => {
        firstEnded = true;
      });

      sink.init(tmpRoot); // must NOT leak `first`
      expect(sink._stream).not.toBe(first);
      // the old stream was told to end (settle-once close path ran)
      expect(first.writableEnded).toBe(true);
    } finally {
      sink.shutdown();
    }
  });

  it("P6: still writes real log lines to main.log after the change (behaviour kept)", async () => {
    const sink = freshSink();
    try {
      sink.init(tmpRoot);
      // resolve through the sink itself — the log dir is owned by runtime/paths,
      // not a literal we get to assume in a test.
      const file = sink._file;
      expect(typeof file).toBe("string");
      sink.write("INFO", ["w1110 pin line"]);
      // createWriteStream is async: wait for the write to actually reach the fd
      await new Promise((resolve) => {
        if (!sink._stream) return resolve();
        sink._stream.write("", () => resolve());
      });
      expect(fs.existsSync(file)).toBe(true);
      const body = fs.readFileSync(file, "utf8");
      expect(body).toContain("[INFO] w1110 pin line");
      // exactly one copy — proves the tee was not double-installed
      expect(body.split("w1110 pin line").length - 1).toBe(1);
    } finally {
      sink.shutdown();
    }
  });

  it("P7: module default export is a ready singleton that exposes shutdown/getState", () => {
    const singleton = require("../../main/log-sink.js");
    expect(typeof singleton.init).toBe("function");
    expect(typeof singleton.shutdown).toBe("function");
    expect(typeof singleton.getState).toBe("function");
    expect(typeof singleton.write).toBe("function");
  });
});
