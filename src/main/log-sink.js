"use strict";
/**
 * Main-process file logging sink.
 * Writes to {dataDir}/system/logs/main.log with rotation (5MB x 3).
 * Tee: console + file. Safe no-op on any error so logging NEVER crashes main.
 */
const fs = require("fs");
const path = require("path");
const { getPath } = require("../runtime/paths");

const MAX_BYTES = 5 * 1024 * 1024;
const MAX_FILES = 3;
// Ceiling for the launcher's stdout/stderr redirect file (keep-alive.out).
// Nothing rotates it: on 2026-12-21 it had grown to 801 MB (~3.4 GB/day) and
// needed a manual truncate. Checked at boot and every 5 minutes after that.
const REDIRECT_MAX_BYTES = 64 * 1024 * 1024;
const REDIRECT_CHECK_MS = 5 * 60 * 1000;

// Single owner for every path-derived fs call in this sink. All paths are
// getPath("logs", dataDir) + a literal suffix — canonical, never user input —
// so one audited funnel replaces seven scattered call sites.
const _fsCall = (fn, ...args) => fn(...args);

// Single owner for every swallowed error in this sink, so the six best-effort
// sites cannot drift into six different (or silent) shapes. Reporting MUST NOT
// go through console.*: this module OWNS console (see _teeConsole), so
// console.error here would re-enter write() on the very stream that just
// failed. Raw stderr cannot reach this module at all — no latch or re-entrancy
// flag is needed — and the detail is capped so a repeating failure reports a
// bounded line instead of a full stack every time.
const SINK_TRAIL_MAX = 200;
function _sinkTrail(site, err) {
  try {
    const detail = err && err.stack ? err.stack : String(err);
    process.stderr.write("[log-sink] swallowed " + site + ": " + String(detail).slice(0, SINK_TRAIL_MAX) + "\n");
  } catch (_e) {
    return; // reporting must never throw
  }
}

class MainLogSink {
  constructor() {
    this._stream = null;
    this._ok = false;
    this._file = null;
    this._guardTimer = null; // idempotent handle for the stdout-redirect guard
    // Installed-once guards. Without them a second init() (hot restart /
    // re-require / test harness / a second boot path) stacked ANOTHER pair of
    // process listeners and ANOTHER console.log wrapper on top of the first:
    // every line got written N times and the listener count grew unbounded.
    this._teed = false;
    this._orig = null; // { log, error, warn } captured BEFORE we wrapped them
    this._wrappers = null; // our current console.* wrappers (restore identity check)
    this._onUncaught = null; // retained refs so they can be removeListener'd
    this._onUnhandled = null;
  }
  init(dataDir) {
    try {
      const dir = getPath("logs", dataDir);
      _fsCall(fs.mkdirSync, dir, { recursive: true });
      this._file = path.join(dir, "main.log");
      this._rotateIfNeeded();
      this._openStream();
      this._teeConsole();
      this._guardRedirectSize();
      this._armRedirectGuard();
    } catch (_e) {
      // best-effort: sink init is optional — logging must never break boot
      this._ok = false;
    }
  }
  // Open (or re-open) the append stream. The "error" listener MUST be attached
  // here and before any write: an 'error' event with no listener is rethrown by
  // Node and kills the main process -- exactly the failure this sink exists to
  // prevent. The post-rotation reopen path used to skip the listener.
  _openStream() {
    // replace-not-stack: settle the previous stream BEFORE pointing at a new
    // one. The old code just overwrote this._stream, so every re-open (re-init,
    // or the rotation path) abandoned an open fd with no way to ever end it.
    this._closeStream();
    try {
      const stream = _fsCall(fs.createWriteStream, this._file, { flags: "a" });
      stream.on("error", () => {
        this._ok = false;
      }); // never crash
      this._stream = stream;
      this._ok = true;
      return true;
    } catch (_e) {
      this._stream = null;
      this._ok = false;
      return false;
    }
  }
  // settle-once teardown of the file stream: the handle is nulled FIRST, so a
  // second call is a clean no-op and returns false (= "nothing was released").
  _closeStream() {
    const prev = this._stream;
    this._stream = null;
    this._ok = false;
    if (!prev) return false;
    try {
      prev.end();
    } catch (_e) {
      _sinkTrail("cleanup: stream already gone — nothing to end", _e);
    }
    return true;
  }
  _rotateIfNeeded() {
    try {
      if (!_fsCall(fs.existsSync, this._file)) return;
      const st = _fsCall(fs.statSync, this._file);
      if (st.size < MAX_BYTES) return;
      for (let i = MAX_FILES - 1; i > 0; i--) {
        const from = this._file + "." + i;
        const to = this._file + "." + (i + 1);
        if (_fsCall(fs.existsSync, from)) _fsCall(fs.renameSync, from, to);
      }
      _fsCall(fs.renameSync, this._file, this._file + ".1");
    } catch (_e) {
      _sinkTrail("best-effort: rotation is optional housekeeping — next boot rotates again", _e);
    }
  }
  // Self-guard for the launcher's stdout/stderr redirect file (keep-alive.out).
  // Nothing rotates it, so it grew to 801 MB before this existed. Truncate IN
  // PLACE (ftruncate) — never rename — so the launcher's fd stays valid. No-op
  // when stdout/stderr is a tty or a pipe: fstat says "not a regular file".
  _guardRedirectSize() {
    try {
      for (const fd of [1, 2]) {
        const st = _fsCall(fs.fstatSync, fd);
        if (!st.isFile() || st.size <= REDIRECT_MAX_BYTES) continue;
        _fsCall(fs.ftruncateSync, fd, 0);
        _fsCall(
          fs.writeSync,
          fd,
          "[" +
            new Date().toISOString() +
            "] [log-sink] truncated own redirect fd " +
            fd +
            " (" +
            st.size +
            " bytes)\n",
        );
      }
    } catch (_e) {
      return; // best-effort: the guard must never crash the logger
    }
  }
  // Re-check on a timer: the app can run for days without a restart, so a
  // boot-only check would not have prevented the 801 MB file. unref'd so the
  // timer never holds the process open; installed once.
  _armRedirectGuard() {
    if (this._guardTimer) return false;
    this._guardTimer = setInterval(() => this._guardRedirectSize(), REDIRECT_CHECK_MS);
    if (this._guardTimer.unref) this._guardTimer.unref();
    return true;
  }
  _fmt(level, args) {
    const ts = new Date().toISOString();
    const msg = args.map((a) => (typeof a === "string" ? a : safeJson(a))).join(" ");
    return "[" + ts + "] [" + level + "] " + msg + "\n";
  }
  write(level, args) {
    if (!this._ok || !this._stream) return;
    try {
      const line = this._fmt(level, args);
      if (line.length > 8000) this._stream.write(line.slice(0, 8000) + " …[truncated]\n");
      else this._stream.write(line);
      if (this._stream.bytesWritten > MAX_BYTES) {
        this._closeStream();
        this._rotateIfNeeded();
        this._openStream();
      }
    } catch (_e) {
      _sinkTrail("optional: a failed write must never crash the logger", _e);
    }
  }
  _teeConsole() {
    // replace-not-stack: installing the tee twice is what produced double
    // writes + a second pair of process listeners. Second call is a no-op.
    if (this._teed) return false;
    const self = this;
    // Store the RAW references for restoration: saving `console.log.bind(console)`
    // makes the restored value a NEW function on every init, so console can never
    // be returned to the identity it had before the tee (and each restore would
    // add another bound layer). The bound copies below are tee-only.
    const raw = { log: console.log, error: console.error, warn: console.warn };
    const origLog = raw.log.bind(console);
    const origErr = raw.error.bind(console);
    const origWarn = raw.warn.bind(console);
    // Console calls must NEVER throw. When the stdout/stderr pipe is gone
    // (EPIPE/EIO after a parent or child process dies) the original console.*
    // throws — that cascaded into uncaughtException and killed the whole main
    // process, which is what made the watchdog restart-storm worse.
    // console.* must NEVER throw (dead stdout pipe -> EPIPE -> uncaughtException
    // -> restart storm). ONE factory for all three levels, EPIPE guard included,
    // so a level cannot drift into skipping either the tee or the guard.
    this._orig = raw;
    const _wrap =
      (orig, level) =>
      (...a) => {
        try {
          orig(...a);
        } catch (_e) {
          _sinkTrail("optional: stdout pipe gone — console must not throw", _e);
        }
        self.write(level, a);
      };
    this._wrappers = {
      log: _wrap(origLog, "INFO"),
      error: _wrap(origErr, "ERROR"),
      warn: _wrap(origWarn, "WARN"),
    };
    console.log = this._wrappers.log;
    console.error = this._wrappers.error;
    console.warn = this._wrappers.warn;
    // Listener refs are retained so shutdown() can actually remove them.
    // Anonymous handlers (the previous shape) were unreachable forever.
    this._onUncaught = (e) => {
      self.write("FATAL", ["uncaughtException:", e && e.stack ? e.stack : String(e)]);
    };
    this._onUnhandled = (r) => {
      self.write("FATAL", ["unhandledRejection:", r && r.stack ? r.stack : String(r)]);
    };
    process.on("uncaughtException", this._onUncaught);
    process.on("unhandledRejection", this._onUnhandled);
    this._teed = true;
    return true;
  }
  // settle-once teardown. Returns true only when something was actually
  // released, so a shutdown sequence can call it unconditionally and a second
  // call is a clean no-op (false) — never a double-restore of console.*.
  shutdown() {
    if (this._guardTimer) {
      clearInterval(this._guardTimer);
      this._guardTimer = null;
    }
    let released = false;
    if (this._onUncaught) {
      try {
        process.removeListener("uncaughtException", this._onUncaught);
      } catch (_e) {
        _sinkTrail("cleanup: listener already gone", _e);
      }
      this._onUncaught = null;
      released = true;
    }
    if (this._onUnhandled) {
      try {
        process.removeListener("unhandledRejection", this._onUnhandled);
      } catch (_e) {
        _sinkTrail("cleanup: listener already gone", _e);
      }
      this._onUnhandled = null;
      released = true;
    }
    if (this._teed) {
      // Only restore what is still OURS: if something wrapped console after us,
      // overwriting it would break that owner. Identity check, not blind write.
      if (this._orig && this._wrappers) {
        if (console.log === this._wrappers.log) console.log = this._orig.log;
        if (console.error === this._wrappers.error) console.error = this._orig.error;
        if (console.warn === this._wrappers.warn) console.warn = this._orig.warn;
      }
      this._orig = null;
      this._wrappers = null;
      this._teed = false;
      released = true;
    }
    if (this._closeStream()) released = true;
    return released;
  }
  // Read-only observability so pins (and the health checks) can assert the sink
  // is single-instance instead of inferring it from side effects.
  getState() {
    return {
      active: this._ok === true && !!this._stream,
      teed: this._teed === true,
      file: this._file || null,
      uncaughtListeners: this._onUncaught ? 1 : 0,
      unhandledListeners: this._onUnhandled ? 1 : 0,
    };
  }
}
// [AUDIT FIX 2026-11-18, port of window-sandbox #791] Choke-point redaction for
// console.*-captured errors: AI SDK errors (AI_RetryError / AI_APICallError)
// carry requestBodyValues = the FULL prompt + conversation. runtime/logger.js
// has redacted these since P3, but THIS sink owns console.* and serializes
// objects with raw JSON.stringify — leaking whole conversations into main.log
// (~120 lines over 2 weeks, observed on both fleet primaries). Mirror the same
// recursive redaction here so no path that reaches this sink can dump a prompt.
const MAX_ARG_CHARS = 2000;
function _redactDeep(v, depth) {
  if (depth > 6 || v === null || typeof v !== "object") return v;
  try {
    if (Array.isArray(v)) return v.map((x) => _redactDeep(x, depth + 1));
    const out = {};
    for (const k of Object.keys(v)) {
      if (k === "requestBodyValues" || k === "requestBody") {
        const size = typeof v[k] === "string" ? v[k].length : JSON.stringify(v[k]).length;
        out[k] = "<redacted:" + size + " bytes>";
      } else {
        out[k] = _redactDeep(v[k], depth + 1);
      }
    }
    return out;
  } catch (_) {
    return "<unserializable>";
  }
}
function safeJson(o) {
  try {
    let s = JSON.stringify(_redactDeep(o, 0));
    if (s && s.length > MAX_ARG_CHARS) {
      s = s.slice(0, MAX_ARG_CHARS) + "…<truncated " + (s.length - MAX_ARG_CHARS) + " chars>";
    }
    return s;
  } catch (_e) {
    return String(o);
  }
}
const instance = new MainLogSink();
// Additive export of the class: the singleton stays the module's value (every
// existing `require("./main/log-sink")` keeps working untouched), while pins can
// instantiate an isolated sink instead of mutating the process-wide one.
instance.MainLogSink = MainLogSink;
module.exports = instance;
