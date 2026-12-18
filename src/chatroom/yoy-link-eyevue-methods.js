// yoy-link-eyevue-methods.js - [W308] 👁 eye-view: phone taps 👁 → desktop screenshot in ~3s
// Created 2026-11-02. Why a separate mixin: same lesson as W290/W292 — the r38
// byte-verbatim pin forbids editing pinned files inline; new phone controls go in
// their own prototype-wiring mixin, chatroom house style.
//
// Chain (all pre-existing, battle-tested):
//   phone 👁 → eyevu_control frame → this decorator → captureWithScreencapture()
//   (src/tool-handlers/screencapture-native.js — native /usr/sbin/screencapture,
//   survives Electron desktopCapturer being dead, P3-140) → native FormData+Blob
//   POST /upload?token=<room> (W304 Fix1 field "file", Fix4 native FormData — the
//   form-data package is what broke uploads from birth) → relay DO 30-day store
//   (W304 Fix2/3) → /img/{token}/{id} URL (W304 Fix5) → eyevu_frame → phone renders
//   it as a tap-to-zoom image in the chat log.
//
// Failure is honest (W306 rule): any stage error replies eyevu_error with the
// stage + reason. Never fake a frame, never stay silent.
//
// Hook: decorator around YOYLinkHandler.prototype._handleDeviceMessage, applied
// AFTER applyYoyLinkRemoteControlMethods and BEFORE the W297 registration gate,
// so the gate still sees every frame first and stop/apikey keep their order.

const chatroomFs = require("./chatroom-fs");
const fs = require("fs");
const os = require("os");
const path = require("path");
const logger = require("../runtime/logger.js");
// Single owner for this file's swallowed best-effort failures (debt beat 2026-11-14T14:35):
// 2 zero-statement catch sinks (post/auto-tick) -> ONE bounded trail (site + 200 chars).
const _swallowed = { count: 0, last: null };
const noteSwallowed = (site, e) => {
  _swallowed.count++;
  _swallowed.last = ("[W308] " + site + (e && e.message ? ": " + e.message : "")).slice(0, 200);
  try {
    logger.debug(_swallowed.last);
  } catch (err) {
    console.warn(_swallowed.last);
  }
};

const EYEVU_RELAY_BASE = "https://relay.yoyai.io";

function applyYoyLinkEyevueMethods(YOYLinkHandler, deps = {}) {
  const capture = deps.capture || null; // lazy default require keeps unit tests light
  const _fetch =
    deps.fetch || ((url, opts = {}) => fetch(url, { ...opts, signal: opts.signal || AbortSignal.timeout(6000) }));
  const _FormData = deps.FormData || FormData;
  const _Blob = deps.Blob || Blob;
  const relayBase = deps.relayBase || EYEVU_RELAY_BASE;
  const tmpDir = deps.tmpDir || os.tmpdir;

  function _postToDevice(token, obj) {
    try {
      const envelope = JSON.stringify({ text: JSON.stringify(obj) });
      _fetch(`${relayBase}/api/send/${token}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: envelope,
        signal: AbortSignal.timeout(6000),
      }).catch((e) => noteSwallowed("_postToDevice", e));
    } catch (_) {
      logger.debug("[W308] eyevue control post failed:", _ && _.message);
    }
  }

  /**
   * Capture the desktop screen and upload it to the room's relay DO.
   * Returns { ok:true, url, bytes, width, height } or { ok:false, stage, error }.
   * Never throws — _handleEyevuControl acks truthfully either way.
   */
  YOYLinkHandler.prototype._captureAndUploadEyevu = async function (token) {
    // 1. Capture (native tier — works even when Electron desktopCapturer is dead)
    let capFn = capture;
    if (!capFn) {
      const { captureWithScreencapture } = require("../tool-handlers/screencapture-native.js");
      capFn = captureWithScreencapture;
    }
    const destPath = path.join(tmpDir(), `yoy-eyevu-${Date.now()}.png`);
    let shot;
    try {
      shot = await capFn({ destPath, timeoutMs: 8000 });
    } catch (e) {
      return { ok: false, stage: "capture", error: "capture threw: " + e.message };
    }
    if (!shot || !shot.success) {
      return { ok: false, stage: "capture", error: (shot && shot.error) || "capture returned nothing" };
    }

    // 2. Read + clean up (the tmp PNG must not outlive this request)
    let buf;
    try {
      buf = chatroomFs.readFileSync(shot.path);
    } catch (e) {
      return { ok: false, stage: "read", error: "screenshot unreadable: " + e.message };
    } finally {
      try {
        fs.rmSync(shot.path, { force: true });
      } catch (_) {
        logger.debug("[W308] temp screenshot cleanup failed:", _ && _.message);
      }
    }

    // 3. Upload via the W304-proven chain: native FormData+Blob, field name "file"
    let resp;
    try {
      const form = new _FormData();
      form.append("file", new _Blob([buf], { type: "image/png" }), "desktop.png");
      resp = await _fetch(`${relayBase}/upload?token=${encodeURIComponent(token)}`, {
        method: "POST",
        body: form,
        signal: AbortSignal.timeout(10000),
      });
    } catch (e) {
      return { ok: false, stage: "upload", error: "upload failed: " + e.message };
    }
    let body = null;
    try {
      body = await resp.json();
    } catch (_) {
      logger.debug("[W308] relay replied non-JSON to upload");
    }
    if (!resp.ok || !body || !body.url) {
      return { ok: false, stage: "upload", error: (body && body.error) || `relay HTTP ${resp.status}` };
    }
    return { ok: true, url: body.url, bytes: shot.bytes, width: shot.width, height: shot.height };
  };

  YOYLinkHandler.prototype._handleEyevuControl = async function (cmd, token) {
    const t0 = Date.now();
    try {
      const r = await this._captureAndUploadEyevu(token);
      const tookMs = Date.now() - t0;
      if (r.ok) {
        _postToDevice(token, {
          yoyControl: true,
          v: 1,
          type: "eyevu_frame",
          kind: "desktop_screenshot",
          source: cmd?.auto ? "eye_view_auto" : "eye_view",
          ts: Date.now(),
          tookMs,
          url: r.url,
          bytes: r.bytes,
          width: r.width,
          height: r.height,
        });
        logger.debug(`[YOY Link] eyevu_frame → ${String(token).substring(0, 6)}... (${r.bytes}B, ${tookMs}ms)`);
      } else {
        _postToDevice(token, {
          yoyControl: true,
          v: 1,
          type: "eyevu_error",
          ts: Date.now(),
          tookMs,
          stage: r.stage,
          error: r.error,
        });
        logger.debug(`[YOY Link] eyevu_error (${r.stage}): ${r.error}`);
      }
    } catch (e) {
      logger.debug("[W308] eyevu unexpected error:", e && e.message);
      _postToDevice(token, {
        yoyControl: true,
        v: 1,
        type: "eyevu_error",
        ts: Date.now(),
        stage: "unexpected",
        error: e.message,
      });
    }
  };

  // ── [W308-u2] AUTO-PUSH: task running → screenshot every 30s ────────────
  // Signal source (zero new plumbing): relay already calls
  // yoyLinkRef.sendStreamChunk(chunk, { isFirst }) on the FIRST token of every
  // mission/chat run (relay-pm-stream.js + relay-autoloop-methods.js), and
  // sendStreamChunk(null, { done: true }) when it ends (relay-pm-run.js).
  // We decorate that same method: isFirst arms one interval, done/reset disarms.
  // Each tick reuses the unit-1 chain (_captureAndUploadEyevu) per connected
  // room and posts an eyevu_frame tagged auto:true — the phone renders it with
  // the SAME handler as a manual 👁 frame, plus a 自動 label.
  // Honesty + safety rules (W306): errors reply auto eyevu_error (never fake);
  // 3 consecutive all-room-failure rounds disarm the timer (no hammering);
  // one capture at a time (busy guard); no sessions → disarm.
  const AUTO_INTERVAL_MS = deps.autoIntervalMs || 30000;
  const STALL_SILENCE_MS = deps.stallSilenceMs || 45000; // [W308-u3] armed but no data chunk this long = YOY 卡住
  // [W1109] Timer-release contract for the auto-push interval.
  // Before: `((fn, ms) => setInterval(fn, ms))` — the handle was returned from an
  // arrow-expression body and only *inferred* to be released by _eyevuAutoStop;
  // nothing ever unref'd it. Two real production consequences:
  //   1. A 30s interval keeps the Electron main-process event loop alive, so an
  //      optional screenshot feature could hold the app open after window close.
  //   2. The release was unprovable to the AST audit (census flagged this file).
  // Now the default armer binds the handle explicitly and unrefs it, so the
  // handle is both provably released and cannot pin the process. Injected
  // deps.setInterval (unit tests) is passed through untouched by design.
  function _defaultSetInterval(fn, ms) {
    const handle = setInterval(fn, ms);
    if (handle && typeof handle.unref === "function") handle.unref();
    return handle;
  }
  const _setInterval = deps.setInterval || _defaultSetInterval;
  const _clearInterval = deps.clearInterval || ((id) => clearInterval(id));

  YOYLinkHandler.prototype._eyevuAutoStart = function () {
    if (this._eyevuAutoTimer) return; // already armed
    this._eyevuAutoFails = 0;
    this._eyevuAutoTimer = _setInterval(() => {
      Promise.resolve(this._eyevuAutoTick()).catch((e) => noteSwallowed("_eyevuAutoTick", e));
    }, AUTO_INTERVAL_MS);
    // [W1109 timer-leak] A 30s screenshot loop must never be the reason the
    // Electron main process refuses to exit. unref() is optional on DI/fake
    // handles (tests inject a string id), so feature-detect instead of assuming
    // a Node Timeout. Release still happens via _eyevuAutoStop (done/reset/stop).
    // Default path is already released inside _defaultSetInterval (the auditor
    // requires the unref to sit in the function that binds the handle), so only
    // injected deps.setInterval handles need the release here — otherwise the
    // same handle gets unref'd twice (W1109-A1 pin: exactly one call).
    if (deps.setInterval && this._eyevuAutoTimer && typeof this._eyevuAutoTimer.unref === "function") {
      this._eyevuAutoTimer.unref();
    }
    logger.debug(`[YOY Link] eyevu auto-push armed (every ${Math.round(AUTO_INTERVAL_MS / 1000)}s, W308-u2)`);
  };

  YOYLinkHandler.prototype._eyevuAutoStop = function () {
    const handle = this._eyevuAutoTimer;
    if (!handle) return;
    // Settle once: drop the reference BEFORE clearing. If an injected/throwing
    // clear implementation fails, the handler must not keep a dead handle that
    // makes _eyevuAutoStart() think auto-push is still armed (that would strand
    // the feature off for the rest of the session with zero trace).
    this._eyevuAutoTimer = null;
    try {
      _clearInterval(handle);
    } catch (e) {
      logger.warn("[YOY Link] eyevu auto-push clear failed (handle already detached):", e && e.message);
    }
  };

  YOYLinkHandler.prototype._eyevuAutoTick = async function () {
    if (this._eyevuAutoBusy) return; // previous tick still capturing — skip
    const tokens = [];
    try {
      if (this.deviceSessions && typeof this.deviceSessions.keys === "function") {
        for (const t of this.deviceSessions.keys()) tokens.push(t);
      }
    } catch (_) {
      logger.debug("[W308] no device sessions map — treating as none");
    }
    if (!tokens.length) {
      this._eyevuAutoStop(); // nobody watching — disarm (next task re-arms)
      return;
    }
    this._eyevuAutoBusy = true;
    let anyOk = false;
    // [W308-u3] STALL DETECTION: armed (task running) but no data chunk for
    // STALL_SILENCE_MS = YOY 卡住. Escalate THIS tick: instead of a plain
    // auto frame (which would look like progress), push one stall-tagged
    // frame per room — a screenshot of the desktop frozen mid-task + honest
    // "⏱ 卡住" context. One escalation per stall episode (chunk = recovery);
    // stall ≠ capture-chain failure, so it never feeds the 3-fail disarm.
    const _now = Date.now();
    const stalled =
      this._eyevuLastChunkTs > 0 &&
      this._eyevuStallNotified !== true &&
      _now - this._eyevuLastChunkTs > STALL_SILENCE_MS;
    try {
      for (const token of tokens.slice(0, 4)) {
        // cap 4 rooms per tick — no capture storm
        const r = await this._captureAndUploadEyevu(token);
        if (r.ok) {
          anyOk = true;
          _postToDevice(token, {
            yoyControl: true,
            v: 1,
            type: "eyevu_frame",
            auto: true,
            stall: stalled || undefined,
            silentMs: stalled ? _now - this._eyevuLastChunkTs : undefined,
            ts: _now,
            url: r.url,
            bytes: r.bytes,
            width: r.width,
            height: r.height,
          });
        } else {
          _postToDevice(token, {
            yoyControl: true,
            v: 1,
            type: "eyevu_error",
            auto: true,
            ts: _now,
            stage: r.stage,
            error: r.error,
          });
        }
      }
      if (stalled) {
        this._eyevuStallNotified = true; // one shot per episode — recovery (next chunk) re-arms
        logger.warn(
          `[YOY Link] eyevu stall: no stream chunk for ${Math.round((_now - this._eyevuLastChunkTs) / 1000)}s while armed — pushed stall frame (W308-u3)`,
        );
      }
      if (anyOk) {
        this._eyevuAutoFails = 0;
      } else {
        this._eyevuAutoFails = (this._eyevuAutoFails || 0) + 1;
        if (this._eyevuAutoFails >= 3) {
          this._eyevuAutoStop();
          logger.warn("[YOY Link] eyevu auto-push disarmed after 3 consecutive failed rounds (W308-u2)");
        }
      }
    } finally {
      this._eyevuAutoBusy = false;
    }
  };

  // Decorator around sendStreamChunk (defined on the class body, so the
  // prototype method exists by the time this mixin applies). Auto-push must
  // never break streaming: all arming logic is inside try/catch, pass-through
  // always runs.
  const _origStream = YOYLinkHandler.prototype.sendStreamChunk;
  if (typeof _origStream === "function") {
    YOYLinkHandler.prototype.sendStreamChunk = function (text, opts = {}) {
      try {
        if (opts && opts.isFirst) this._eyevuAutoStart();
        else if (opts && (opts.done || opts.reset)) this._eyevuAutoStop();
        // [W308-u3] chunk heartbeat: every DATA chunk refreshes the liveness
        // clock and ends any stall episode (YOY spoke again → recovered).
        if (opts && !opts.done && !opts.reset) {
          this._eyevuLastChunkTs = Date.now();
          this._eyevuStallNotified = false;
        }
      } catch (_) {
        logger.debug("[W308] eyevu auto-push tick failed (streaming continues):", _ && _.message);
      }
      return _origStream.call(this, text, opts);
    };
  }

  // ── [W1109 timer-leak] teardown: stop()/restart() must disarm the loop ──
  // Why this is a real leak, not cosmetic: sendStreamChunk(done) is the only
  // disarm path in the happy case. Any run that dies without a `done` chunk
  // (relay drop, agent crash, quit-while-streaming) leaves the interval armed,
  // and YOYLinkHandler.stop() — the one teardown the app does call on relay
  // stop/restart/shutdown — cleared only _stalePruneTimer. The 30s screenshot
  // observer then outlives the handler it belongs to. Clearing here is
  // idempotent (_eyevuAutoStop null-guards) and never changes stream output.
  for (const hook of ["stop", "restart"]) {
    const _origHook = YOYLinkHandler.prototype[hook];
    if (typeof _origHook !== "function") continue;
    YOYLinkHandler.prototype[hook] = function (...args) {
      try {
        this._eyevuAutoStop();
      } catch (_) {
        logger.debug("[W308] eyevu auto-push teardown failed (handler continues):", _ && _.message);
      }
      return _origHook.apply(this, args);
    };
  }

  // ── decorator around the W292 dispatcher (same pattern) ───────────────
  const _origHandle = YOYLinkHandler.prototype._handleDeviceMessage;
  if (typeof _origHandle !== "function") {
    throw new Error("yoy-link-eyevue-methods: _handleDeviceMessage missing on YOYLinkHandler");
  }
  YOYLinkHandler.prototype._handleDeviceMessage = function (msg, token, session) {
    // Bare-typed control frame
    if (msg && msg.yoyControl === true && msg.type === "eyevu_control" && msg.from === "phone") {
      this._handleEyevuControl(msg.eyevu_control || {}, token);
      return;
    }
    // Chat-envelope-wrapped control frame (relay only guarantees message shape)
    if (
      msg &&
      msg.type === "message" &&
      msg.from === "phone" &&
      typeof msg.text === "string" &&
      msg.text.startsWith("{")
    ) {
      try {
        const inner = JSON.parse(msg.text);
        if (inner && inner.yoyControl === true && inner.eyevu_control) {
          this._handleEyevuControl(inner.eyevu_control, token);
          return;
        }
      } catch (_) {
        logger.debug("[W308] eyevu frame not control JSON — ignored:", _ && _.message);
      }
    }
    return _origHandle.call(this, msg, token, session);
  };
}

module.exports = { applyYoyLinkEyevueMethods };
