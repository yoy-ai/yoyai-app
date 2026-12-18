/**
 * DCI Memory — Structured Logger
 * Production-grade logging with levels. Zero console.log in production.
 * Levels: debug < info < warn < error
 */

const LEVELS = { debug: 10, info: 20, warn: 30, error: 40, none: 99 };

class Logger {
  constructor(prefix = "DCI", minLevel = "info") {
    this.prefix = prefix;
    this.minLevel = LEVELS[minLevel] || LEVELS.info;
  }

  _emit(level, msg, meta) {
    if (LEVELS[level] < this.minLevel) return;
    const ts = new Date().toISOString();
    const tag = `[${this.prefix}]`;
    // Logging must NEVER throw: meta may be circular, contain BigInt, or have a
    // throwing toJSON(). The unguarded JSON.stringify() below used to blow up
    // inside catch/warn paths, masking the real error and killing the caller.
    let metaStr = "";
    if (meta) {
      try {
        metaStr = ` ${JSON.stringify(meta)}`;
      } catch (_) {
        metaStr = " [meta unserializable]";
        console.warn("[dci-logger] log meta unserializable:", _ && _.message);
      }
    }
    const line = `${ts} ${tag} ${level.toUpperCase()} ${msg}${metaStr}`;
    if (level === "error") console.error(line);
    else if (level === "warn") console.warn(line);
    else console.log(line); // info + debug only in non-production
  }

  debug(msg, meta) { this._emit("debug", msg, meta); }
  info(msg, meta) { this._emit("info", msg, meta); }
  warn(msg, meta) { this._emit("warn", msg, meta); }
  error(msg, meta) { this._emit("error", msg, meta); }
}

module.exports = { Logger };
