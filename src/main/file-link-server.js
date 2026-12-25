/**
 * File Link Server — Universal File Delivery Phase 2
 * Localhost token-authenticated HTTP file server.
 *
 * Purpose: Chat Link (browser / phone) can fetch workspace files that YOY
 * tools produce. Desktop renderer already opens files via IPC; browsers on
 * other devices have no access to local paths — this server is the bridge.
 *
 * Security model (per research doc Phase 2 spec):
 *   - URL format: http://<lan-ip>:<port>/f/<token>/<encoded relative path>
 *   - Token: 48 hex chars, crypto.randomBytes, regenerated EVERY app start
 *     → restart rotates the token, all old links die (QA requirement)
 *   - Root confinement: only files under the workspace root may be served
 *   - Path traversal ("..") rejected at both URL and resolved-path level
 *   - Binds 127.0.0.1 by default; LAN (0.0.0.0) is opt-in via allowLan
 *   - No directory listing, no write operations, GET only
 *   - Content-Type set by extension; range requests NOT supported (simple,
 *     correct files; video seeking can be added later if ever needed)
 *   - Lazy single-token design: one shared token for all links. A per-file
 *     token map adds complexity without real security benefit here — the
 *     workspace owner is the only party who can start the app.
 */

"use strict";

const http = require("http");
const crypto = require("crypto");
const path = require("path");
const fs = require("fs");
const os = require("os");
const { makeWarnOnce } = require("../tools/warn-once-owner");

/** Map common extensions → MIME (browser rendering quality depends on this). */
const MIME = {
  png: "image/png",
  jpg: "image/jpeg",
  jpeg: "image/jpeg",
  gif: "image/gif",
  webp: "image/webp",
  svg: "image/svg+xml",
  bmp: "image/bmp",
  ico: "image/x-icon",
  mp3: "audio/mpeg",
  wav: "audio/wav",
  ogg: "audio/ogg",
  m4a: "audio/mp4",
  flac: "audio/flac",
  aac: "audio/aac",
  mp4: "video/mp4",
  webm: "video/webm",
  mov: "video/quicktime",
  pdf: "application/pdf",
  html: "text/html; charset=utf-8",
  txt: "text/plain; charset=utf-8",
  md: "text/markdown; charset=utf-8",
  csv: "text/csv; charset=utf-8",
  json: "application/json",
  zip: "application/zip",
  docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
  xlsx: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
  pptx: "application/vnd.openxmlformats-officedocument.presentationml.presentation",
  odt: "application/vnd.oasis.opendocument.text",
  ods: "application/vnd.oasis.opendocument.spreadsheet",
  odp: "application/vnd.oasis.opendocument.presentation",
};
const DEFAULT_MIME = "application/octet-stream";

// ── Diagnostic trail (W1110 A135) ──────────────────────────────────────────
// Every failure below used to be swallowed in place. They all sit on the
// "the file never arrives" path, which for the user is indistinguishable from
// "the tool never produced a file" — and left support with zero evidence.
// Counters are module-scope on purpose: a per-instance counter resets on
// restart() and would either spam every start or never warn at all.
const _linkFailures = {
  lanIp: 0,
  deadClose: 0,
  socketDestroy: 0,
  forceClose: 0,
  readStream: 0,
  response: 0,
};
// Shared owner; old name kept so sinks call the closure DIRECTLY (a wrapper = SILENT).
const _warnOnce = makeWarnOnce("FileLink");

/** Read code/message without trusting the error object shape. */
function _errCode(e) {
  return (e && (e.code || e.message)) || "unknown";
}

/** Test hook — resets the bounded trail so warn-once can be asserted. */
function __resetLinkDiagnostics() {
  for (const k of Object.keys(_linkFailures)) _linkFailures[k] = 0;
  _warnOnce.reset();
}

class FileLinkServer {
  constructor(opts = {}) {
    this.root = path.resolve(opts.root || path.join(os.homedir(), "YOY"));
    this.token = crypto.randomBytes(24).toString("hex"); // 48 hex — rotates every start
    this._tokenIssuedAt = Date.now();
    // Token TTL: a leaked link dies on its own instead of living until quit.
    this.tokenTtlMs = Number.isFinite(opts.tokenTtlMs) ? opts.tokenTtlMs : 12 * 60 * 60 * 1000;
    // Bind loopback by default. Reaching the LAN (phones on the same WiFi) is an
    // explicit opt-in — 0.0.0.0 turns every file under the root reachable by
    // anyone on the network who can guess or steal the one shared token.
    this.allowLan = opts.allowLan === true;
    this.bindHost = opts.bindHost || (this.allowLan ? "0.0.0.0" : "127.0.0.1");
    this.port = 0; // 0 = ephemeral, assigned on listen
    this.host = null; // LAN IP resolved after listen
    this.server = null;
    this._log = typeof opts.log === "function" ? opts.log : () => {};
    this._sessions = new Map(); // req socket → true (for force-destroy on stop)
    // ── Lifecycle guards (settle-once / install-once) ──────────────────────
    // http.Server is a long-lived handle: a second start() must NOT create a
    // second server (the previous one would stay listening forever with no
    // way to close it — observed: EADDRINUSE on #2 orphaned #1, and stop()
    // then operated on the dead replacement, so the port never closed).
    this._startPromise = null; // in-flight start
    this._startInfo = null; // resolved { port, host, token } — idempotent start
    this._stopPromise = null; // in-flight / settled stop (settle-once)
    this._stopTimer = null; // 300ms safety-net handle (must be cleared)
  }

  /** Start listening. Resolves { port, host, token } when ready. */
  start() {
    // install-once: repeated start() on the SAME instance resolves with the
    // already-live info instead of building a second server (see ctor note).
    if (this._startInfo) return Promise.resolve(this._startInfo);
    if (this._startPromise) return this._startPromise;
    // A settled stop() means "restart": drop the stale promise so the new
    // attempt is the one that settles.
    this._stopPromise = null;
    this._startPromise = new Promise((resolve, reject) => {
      try {
        this.server = http.createServer((req, res) => this._handle(req, res));
        this.server.on("connection", (s) => {
          this._sessions.set(s, true);
          s.on("close", () => this._sessions.delete(s));
        });
        this.server.on("error", (e) => {
          this._log(`[FileLink] server error: ${e.message}`);
          // Failed listen leaves a non-listening server assigned; clear it so
          // stop()/restart() never mistake it for the live one.
          if (!this._startInfo) {
            const dead = this.server;
            this.server = null;
            this._startPromise = null;
            try {
              if (dead && dead.close) {
                // Async close failure = listening fd leaked with no trace.
                dead.close((closeErr) => {
                  if (!closeErr) return;
                  _linkFailures.deadClose += 1;
                  _warnOnce("deadClose", `deadClose: close() after failed listen: ${_errCode(closeErr)}`);
                });
              }
            } catch (e2) {
              _linkFailures.deadClose += 1;
              _warnOnce("deadClose", `deadClose: close() after failed listen threw: ${_errCode(e2)}`);
            }
          }
          reject(e);
        });
        // Loopback by default; 0.0.0.0 only when allowLan was explicitly set.
        this.server.listen(this.port || 0, this.bindHost, () => {
          this.port = this.server.address().port;
          this.host = this.allowLan ? this._lanIp() : "127.0.0.1";
          this._log(`[FileLink] listening on ${this.host}:${this.port} (root: ${this.root})`);
          this._startInfo = { port: this.port, host: this.host, token: this.token };
          resolve(this._startInfo);
        });
      } catch (e) {
        this.server = null;
        this._startPromise = null;
        reject(e);
      }
    });
    return this._startPromise;
  }

  /** Graceful stop — destroys open sockets so app quit is not blocked. */
  stop() {
    // settle-once: concurrent/repeated stop() shares one promise and one teardown.
    if (this._stopPromise) return this._stopPromise;
    this._startPromise = null;
    this._startInfo = null;
    const server = this.server;
    if (!server) {
      this._stopPromise = Promise.resolve();
      return this._stopPromise;
    }
    this._stopPromise = new Promise((resolve) => {
      let settled = false;
      const finish = () => {
        if (settled) return;
        settled = true;
        // Clear the safety-net timer: leaving it alive keeps the event loop
        // busy for 300ms after a clean close on every stop()/restart().
        if (this._stopTimer) {
          clearTimeout(this._stopTimer);
          this._stopTimer = null;
        }
        this._sessions.clear(); // drop socket refs of the closed server
        if (this.server === server) this.server = null;
        resolve();
      };
      try {
        for (const s of this._sessions.keys()) {
          try {
            s.destroy();
          } catch (e2) {
            // Socket already gone is normal; anything else means stop() left a
            // live socket that can hold the port past quit.
            _linkFailures.socketDestroy += 1;
            _warnOnce("socketDestroy", `socketDestroy: stop(): socket destroy failed (${_errCode(e2)})`);
          }
        }
      } catch (e) {
        _linkFailures.socketDestroy += 1;
        _warnOnce("socketDestroy", `socketDestroy: stop(): session sweep failed (${_errCode(e)})`);
      }
      server.close(() => finish());
      // Safety net: close callback can hang on keep-alive sockets
      this._stopTimer = setTimeout(() => {
        try {
          if (server.closeAllConnections) server.closeAllConnections();
        } catch (e) {
          // Node < 18.2 cannot force-close: the keep-alive sockets survive, so
          // the port can outlive quit. Silently falling through here is exactly
          // why "port still open after restart" had no trail.
          _linkFailures.forceClose += 1;
          _warnOnce("forceClose", `forceClose: closeAllConnections() failed (${_errCode(e)})`);
        }
        finish();
      }, 300);
      if (this._stopTimer.unref) this._stopTimer.unref();
    });
    return this._stopPromise;
  }

  /** Build a fetch URL for an absolute or workspace-relative path. */
  buildUrl(filePath) {
    const rel = this._toRelative(filePath);
    if (rel === null) return null;
    const enc = rel.split("/").map(encodeURIComponent).join("/");
    return `http://${this.host || "127.0.0.1"}:${this.port}/f/${this.token}/${enc}`;
  }

  /** True when filePath (abs or relative) resolves inside the workspace root. */
  isServable(filePath) {
    return this._toRelative(filePath) !== null;
  }

  _toRelative(filePath) {
    if (!filePath || typeof filePath !== "string") return null;
    if (filePath.includes("..")) return null;
    const abs = path.isAbsolute(filePath) ? path.resolve(filePath) : path.resolve(this.root, filePath);
    const rel = path.relative(this.root, abs);
    if (!rel || rel === ".." || rel.startsWith(`..${path.sep}`) || path.isAbsolute(rel)) return null;
    return rel.split(path.sep).join("/");
  }

  _handle(req, res) {
    const send = (code, body, extraHeaders = {}) => {
      res.writeHead(code, {
        "Content-Type": "text/plain; charset=utf-8",
        "Cache-Control": "no-store",
        ...extraHeaders,
      });
      res.end(code === 200 ? body : `${code} ${body}`);
    };

    // GET only
    if (req.method !== "GET") return send(405, "Method Not Allowed");

    const url = new URL(req.url, `http://${req.headers.host || "localhost"}`);
    if (url.pathname === "/health") return send(200, "ok");

    // /f/<token>/<path...>
    const m = url.pathname.match(/^\/f\/([0-9a-f]{48})\/(.+)$/);
    if (!m) return send(404, "Not Found");
    if (!this._tokenOk(m[1])) return send(403, "Forbidden");

    let rel;
    try {
      rel = decodeURIComponent(m[2]).replace(/\\/g, "/").replace(/^\/+/, "");
    } catch (_e) {
      // Malformed %-encoding throws URIError. Reject the request: an
      // uncaught throw here reaches uncaughtException and kills the app.
      return send(400, "Bad Request");
    }
    if (!rel || rel.includes("..")) return send(403, "Forbidden");

    const abs = path.resolve(this.root, rel);
    const finalRel = path.relative(this.root, abs);
    if (finalRel.startsWith("..") || path.isAbsolute(finalRel)) return send(403, "Forbidden");
    if (this._isRootItself(finalRel)) return send(403, "Forbidden");

    // Symlink escape check (stat follows links)
    // Symlink containment: stat/realpath BOTH follow links, so a symlink that
    // lives inside the root but points outside it would otherwise be served.
    // Resolve the real path and re-confine it against the real root.
    let st;
    let realAbs;
    let realRoot;
    try {
      realRoot = fs.realpathSync(this.root);
      realAbs = fs.realpathSync(abs);
      st = fs.statSync(realAbs);
    } catch (_e) {
      return send(404, "Not Found");
    }
    if (!st.isFile()) return send(404, "Not Found");
    const realRel = path.relative(realRoot, realAbs);
    if (!realRel || realRel.startsWith("..") || path.isAbsolute(realRel)) return send(403, "Forbidden");

    const ext = (path.extname(abs).slice(1) || "").toLowerCase();
    res.writeHead(200, {
      "Content-Type": MIME[ext] || DEFAULT_MIME,
      "Content-Length": st.size,
      "Cache-Control": "no-store",
      "Content-Disposition": `inline; filename*=UTF-8''${encodeURIComponent(path.basename(abs))}`,
    });
    const stream = fs.createReadStream(realAbs);
    // File vanished / permission changed between stat and open. Headers are
    // already sent, so the client gets a truncated 200 with no body — before
    // this, "Chat Link 開唔到圖" arrived with nothing in the log at all.
    stream.on("error", (err) => {
      _linkFailures.readStream += 1;
      _warnOnce("readStream", `readStream: read failed for ${rel} (${_errCode(err)})`);
      try {
        res.destroy();
      } catch (e2) {
        _linkFailures.socketDestroy += 1;
        _warnOnce("socketDestroy", `socketDestroy: res.destroy() after read error failed (${_errCode(e2)})`);
      }
    });
    // Client hung up mid-transfer (phone locked, tab closed). Without a
    // listener, ServerResponse 'error' (EPIPE/ECONNRESET) has no handler and
    // becomes an uncaught exception in the main process.
    res.on("error", (err) => {
      _linkFailures.response += 1;
      _warnOnce("response", `response: response stream error for ${rel} (${_errCode(err)})`);
      try {
        stream.destroy();
      } catch (e2) {
        _linkFailures.socketDestroy += 1;
        _warnOnce("socketDestroy", `socketDestroy: stream.destroy() after response error failed (${_errCode(e2)})`);
      }
    });
    stream.pipe(res);
  }

  /** Constant-time token check + TTL expiry (a leaked link dies on its own). */
  _tokenOk(candidate) {
    if (typeof candidate !== "string" || candidate.length !== this.token.length) return false;
    let a;
    let b;
    try {
      a = Buffer.from(candidate, "hex");
      b = Buffer.from(this.token, "hex");
    } catch (_e) {
      return false;
    }
    if (a.length === 0 || a.length !== b.length) return false;
    if (!crypto.timingSafeEqual(a, b)) return false;
    if (this.tokenTtlMs > 0 && Date.now() - this._tokenIssuedAt > this.tokenTtlMs) {
      this._rotateToken();
      return false;
    }
    return true;
  }

  /** Rotate the token in place; every previously issued link dies. */
  _rotateToken() {
    this.token = crypto.randomBytes(24).toString("hex");
    this._tokenIssuedAt = Date.now();
    if (this._startInfo) this._startInfo.token = this.token;
  }

  _isRootItself(rel) {
    return rel === "";
  }

  _lanIp() {
    try {
      const ifs = os.networkInterfaces();
      for (const name of Object.keys(ifs)) {
        for (const i of ifs[name] || []) {
          // Prefer the main LAN interface: IPv4, non-internal
          if (i.family === "IPv4" && !i.internal) return i.address;
        }
      }
    } catch (e) {
      // Falling back to loopback silently made every link unusable from a phone
      // while still logging a healthy-looking "listening on 127.0.0.1".
      _linkFailures.lanIp += 1;
      _warnOnce("lanIp", `lanIp: networkInterfaces() failed (${_errCode(e)})`);
    }
    return "127.0.0.1";
  }
}

module.exports = { FileLinkServer, __resetLinkDiagnostics, _linkFailures };
