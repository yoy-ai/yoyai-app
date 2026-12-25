/**
 * YOY Structured Logger
 * Thin wrapper around console with conditional debug output.
 *
 * Usage:
 *   const logger = require('./runtime/logger');
 *   logger.debug('Some detail');     // Only shows when YOY_DEBUG=true
 *   logger.info('Something happened'); // Shows when YOY_DEBUG=true or verbose=true
 *   logger.warn('Careful!');          // Always shows
 *   logger.error('It broke!');         // Always shows
 *   logger.module('MyModule').debug('...'); // Scoped logger
 */

// Check if debug mode is enabled
const isDebug = () => {
  try {
    return (
      process.env.YOY_DEBUG === "true" ||
      process.env.VERBOSE === "true" ||
      (typeof global !== "undefined" && global.YOY_DEBUG === true)
    );
  } catch (_) {
    return false;
  }
};

// Check if we're in production (Electron packaged)
const isProduction = () => {
  try {
    return (
      process.env.NODE_ENV === "production" ||
      (typeof process !== "undefined" && process.versions && process.versions.electron && !process.defaultApp)
    );
  } catch (_) {
    return false;
  }
};

// Timestamp formatter
const ts = () => {
  return new Date()
    .toISOString()
    .replace("T", " ")
    .replace(/\.\d+Z$/, "");
};

// Core log function — uses process.stdout/stderr directly to avoid
// any circular dependency with safe-console console shims.
// ENOSPC / EIO hardening (2026-09-25, GraceRoy):
// When stdout/stderr are redirected to a log file and the disk fills, the
// underlying writeSync throws ENOSPC → uncaughtException → the WHOLE app
// crashed mid-task (see crash.log: "ENOSPC: no space left on device, write
// at writeSync ... at log (logger.js:58)"). Logging must NEVER be fatal.
// Inline try/catch keeps the literal `process.stderr.write` in the warn branch.
// Single owner for write-band failures (disk full / EIO). Bounded: notes each
// site at most once and caps the detail, so a full disk cannot turn a log call
// into a write loop. Deliberately does NOT call log(): that would recurse into
// the very write that just failed. Never throws.
const _writeNotes = new Set();
function _noteWriteFailure(site, err) {
  try {
    if (_writeNotes.has(site) || _writeNotes.size >= 8) return;
    _writeNotes.add(site);
    const detail = String((err && (err.code || err.message)) || err).slice(0, 160);
    console.error("[logger] " + site + " write failed (best-effort: non-fatal) " + detail);
  } catch (_) {
    return; // the failure reporter itself must never throw
  }
}

// Optional main-process file mirror. main/log-sink owns main.log for console.*;
// logger.* writes process.stdout/stderr directly by design, which that tee
// never sees — so MCP (and other logger.*) lines never landed in main.log.
// Lazy + fail-open: the sink is a no-op until init() runs (HQ builds).
let _mainSinkProbed = false;
let _mainSink = null;
function _getMainSink() {
  if (_mainSinkProbed) return _mainSink;
  _mainSinkProbed = true;
  try {
    const sink = require("../main/log-sink");
    if (sink && typeof sink.write === "function") _mainSink = sink;
  } catch (_) {
    _mainSink = null;
  }
  return _mainSink;
}
function _toMainSink(level, out) {
  try {
    const sink = _getMainSink();
    if (sink) sink.write(String(level).toUpperCase(), [String(out).replace(/\n$/, "")]);
  } catch (_) {
    /* logging must never throw */
    _mainSink = null; // disable the mirror if the sink throws
  }
}

function log(level, msg, ...args) {
  let out;
  try {
    const prefix = `[${ts()}] [${level}]`;
    // [P3 LOG-POLLUTION FIX 2026-09-28] choke-point redaction:
    // error objects (AI_RetryError…) carry requestBodyValues = FULL prompt.
    // 59 such lines = 480KB of main.log (15.5%); audits grep'd 116 hits, 98% noise.
    // 1) requestBodyValues/requestBody -> `<redacted:N bytes>`  2) hard 2K arg cap.
    const MAX_ARG_CHARS = 2000;
    // Recursive: requestBodyValues can be NESTED (e.g. AI_RetryError.errors[0].requestBodyValues)
    const _redactDeep = (v, depth) => {
      if (depth > 6 || v === null || typeof v !== "object") return v;
      try {
        if (Array.isArray(v)) return v.map((x) => _redactDeep(x, depth + 1));
        const out = {};
        for (const k of Object.keys(v)) {
          if (k === "requestBodyValues" || k === "requestBody") {
            const size = typeof v[k] === "string" ? v[k].length : JSON.stringify(v[k]).length;
            out[k] = `<redacted:${size} bytes>`;
          } else {
            out[k] = _redactDeep(v[k], depth + 1);
          }
        }
        return out;
      } catch (_) {
        return "<unserializable>";
      }
    };
    const _redactArg = (a) => {
      try {
        let s = typeof a === "object" ? JSON.stringify(_redactDeep(a, 0)) : String(a);
        if (s && s.length > MAX_ARG_CHARS) {
          s = s.slice(0, MAX_ARG_CHARS) + `…<truncated ${s.length - MAX_ARG_CHARS} chars>`;
        }
        return s;
      } catch (_) {
        return "<unserializable>";
      }
    };
    if (args.length) {
      out = `${prefix} ${msg} ${args.map((a) => _redactArg(a)).join(" ")}\n`;
    } else {
      out = `${prefix} ${msg}\n`;
    }
  } catch (_) {
    // best-effort: arg redaction must never kill logging — degrade to placeholder
    out = `[${level}] <unserializable log args>\n`;
  }

  if (level === "error") {
    try {
      process.stderr.write(out);
    } catch (_) {
      /* best-effort: disk full — non-fatal, safe to ignore */
      _noteWriteFailure("stderr-error", _);
    }
  } else if (level === "warn") {
    try {
      process.stderr.write(out);
    } catch (_) {
      /* best-effort: disk full — non-fatal, safe to ignore */
      _noteWriteFailure("stderr-warn", _);
    }
  } else if (level === "info") {
    // info shows in debug mode or non-production
    if (isDebug() || !isProduction()) {
      try {
        process.stdout.write(out);
      } catch (_) {
        /* best-effort: disk full — non-fatal, safe to ignore */
        _noteWriteFailure("stdout-info", _);
      }
    }
  } else {
    // debug only shows when explicitly enabled
    if (isDebug()) {
      try {
        process.stdout.write(out);
      } catch (_) {
        /* best-effort: disk full — non-fatal, safe to ignore */
        _noteWriteFailure("stdout-debug", _);
      }
    }
  }
  // Mirror to main.log when this level was actually emitted (debug skipped —
  // it is only on when YOY_DEBUG, and main.log is the prod-facing log).
  try {
    const _infoEmitted = isDebug() || !isProduction();
    if (level === "error" || level === "warn" || (level === "info" && _infoEmitted)) {
      _toMainSink(level, out);
    }
  } catch (_) {
    /* logging must never throw */
    _noteWriteFailure("main-sink-mirror", _);
  }
}

// Main logger object
const logger = {
  debug: (msg, ...args) => log("debug", msg, ...args),
  info: (msg, ...args) => log("info", msg, ...args),
  warn: (msg, ...args) => log("warn", msg, ...args),
  error: (msg, ...args) => log("error", msg, ...args),

  // Create a scoped logger
  module: (scope) => ({
    debug: (msg, ...args) => log("debug", `[${scope}]`, msg, ...args),
    info: (msg, ...args) => log("info", `[${scope}]`, msg, ...args),
    warn: (msg, ...args) => log("warn", `[${scope}]`, msg, ...args),
    error: (msg, ...args) => log("error", `[${scope}]`, msg, ...args),
  }),

  // Raw passthrough (for cases where we need unformatted output)
  // Raw passthrough - same ENOSPC contract as log(): writing must never be fatal.
  raw: (msg, ...args) => {
    try {
      process.stdout.write(String(msg) + "\n");
    } catch (_) {
      console.error("[logger] raw passthrough failed:", _ && _.message);
    }
  },
};

module.exports = logger;
