// ── Audio workers: shared PyWorker + Kokoro TTS subprocess ──────────────
// Extracted from src/main.js L1281-1818 (AME C167, 2026-10-21; baseline 53fbd491).
// Self-contained: state block, PID orphan protection, ipcMain handles
// (tts:kokoro-speak, tts:kokoro-status). No main.js locals — app injected via DI.
const path = require("path");
const os = require("os");
const boundary = require("../runtime/util/boundary-fs.js");
const packAware = require("../runtime/pack-aware");
const logger = require("../runtime/logger.js");
const kokoroCircuit = require("./kokoro-circuit");
const { getDataDir, getPath } = require("../runtime/paths");

// [win-sync w1138b] Persist a Kokoro wav so tool callers get a FILE they can reference, instead of megabytes of
// base64 riding into the model context (tool results are JSON.stringify'd straight into the prompt). Best-effort
// by design: a persist failure must never fail the speech itself — the renderer route still receives base64.
let _ttsPersistSeq = 0;
function _persistTtsAudio(base64, reqId, dataDirOverride) {
  try {
    const dir = getPath("generatedAudio", dataDirOverride || getDataDir());
    boundary.mkdirSync(dir, { recursive: true });
    const buf = Buffer.from(String(base64), "base64");
    // [win-sync w1138b+] seq suffix: two speeks in the SAME millisecond with the same reqId must not collide
    // (the Windows original used Date.now()-reqId only and could overwrite). Worth fixing rather than porting.
    const filePath = path.join(dir, `tts-${Date.now()}-${reqId}-${++_ttsPersistSeq}.wav`);
    boundary.writeFileSync(filePath, buf);
    return { filePath, bytes: buf.length };
  } catch (e) {
    logger.warn("[Kokoro] tts persist failed (audio still returned in-memory):", e && e.message);
    return null;
  }
}

function registerAudioWorkers(ipcMain, { app }) {
  // ── PyWorker — shared Python subprocess ────
  let _pyW = null;
  let _pyWReady = false;
  const _pyWQueue = [];
  let _pyWReqId = 0;
  let _pyWPending = {};

  // ── PID-file orphan protection — one owner for both workers ─────────────
  // PyWorker and Kokoro each carried a private ~60-line copy of the identical
  // lifecycle: read a pid → sweep garbage/stale entries → SIGTERM → 2s SIGKILL
  // escalation → unlink → write on spawn → remove on quit. The copies had
  // already drifted (only Kokoro logged a successful write, the catch bindings
  // used different names), so a fix in one was never a fix in the other. Every
  // fs touch on a pid file now lives here; call sites only name their file.
  function _awPidFileOwner(label, fileName, fallbackName) {
    const file = (() => {
      try {
        return path.join(app.getPath("userData"), fileName);
      } catch (e) {
        console.warn(`[${label}] userData path unavailable — PID file falling back to tmpdir:`, e && e.message);
        return path.join(os.tmpdir(), fallbackName);
      }
    })();
    function unlink(why) {
      try {
        boundary.remove(file);
      } catch (e) {
        console.warn(`[${label}] ${why} unlink failed:`, e && e.message);
      }
    }
    return {
      file,
      // Signal 0 = existence check (doesn't actually kill)
      killOrphan() {
        try {
          if (!boundary.exists(file)) return;
          const pid = parseInt(boundary.read(file, "utf8").trim(), 10);
          if (Number.isNaN(pid) || pid <= 0) {
            unlink("garbage PID file");
            logger.debug(`[${label}] Garbage PID file removed`);
            return;
          }
          try {
            process.kill(pid, 0);
          } catch {
            unlink("stale PID file");
            logger.debug(`[${label}] Stale PID file removed (process`, pid, "not found)");
            return;
          }
          console.warn(`[${label}] ⚠️ Orphaned worker found (PID`, pid, ") — killing it");
          try {
            process.kill(pid, "SIGTERM");
            // Grace period then force kill
            setTimeout(() => {
              try {
                process.kill(pid, 0);
                process.kill(pid, "SIGKILL");
              } catch {
                console.debug(`[${label}] SIGKILL escalation skipped — orphan`, pid, "already dead");
              }
              unlink("PID file unlink after kill");
            }, 2000);
          } catch (e) {
            console.warn(`[${label}] Failed to kill orphan:`, e && e.message);
          }
        } catch (e) {
          console.warn(`[${label}] Orphan check error:`, e && e.message);
        }
      },
      write(pid) {
        try {
          boundary.write(file, String(pid), "utf8");
          logger.debug(`[${label}] PID file written:`, pid);
        } catch (e) {
          console.warn(`[${label}] PID file write failed — orphan protection degraded:`, e && e.message);
        }
      },
      remove() {
        try {
          if (boundary.exists(file)) boundary.remove(file);
        } catch (e) {
          console.warn(`[${label}] PID file remove failed:`, e && e.message);
        }
      },
    };
  }

  const _pyWPid = _awPidFileOwner("PyWorker", ".pyworker.pid", "yoy-pyworker.pid");

  // Kill orphan from previous session on startup
  _pyWPid.killOrphan();

  // ── W1110-A26 PyWorker lifecycle ────────────────────────────────────────
  // Every listener attached to the child is a named handle stored in
  // _pyWWiring so _detachPyWorker() removes it exactly once. Without a single
  // detach point each respawn stacked a fresh closure set on top of the previous
  // (already dead) child: listeners were never released and the old closures
  // kept _buf plus its whole chunk history alive forever.
  let _pyWWiring = null; // { child, onError, onStdout, onStderr, onExit }

  // ── W1110 teardown degraded trail (bounded, de-duplicated, code-only) ──
  // WHY: a detach/clear/kill failure is a leak the next respawn compounds on,
  // so each one leaves one bounded trail line. Messages are never logged (user
  // paths); only the code is kept. The trail itself must never throw.
  const _AW_TRAIL_CAP = 6;
  const _awTrailSeen = new Set();
  let _awTrailCount = 0;
  const _awDegraded = {
    report(prefix, site, err) {
      try {
        if (_awTrailCount >= _AW_TRAIL_CAP) return;
        const code = (err && (err.code || err.name)) || "unknown";
        const key = prefix + ":" + site + ":" + String(code);
        if (_awTrailSeen.has(key)) return;
        _awTrailSeen.add(key);
        _awTrailCount++;
        console.warn("[" + prefix + "] teardown guard degraded —", site, "(" + String(code) + ")");
      } catch (_) {
        return;
      }
    },
  };

  function _detachPyWorker() {
    const w = _pyWWiring;
    if (!w) return null;
    _pyWWiring = null;
    const { child, onError, onStdout, onStderr, onExit } = w;
    try {
      child.removeListener("error", onError);
    } catch (e) {
      _awDegraded.report("PyWorker", "detach.error", e);
    }
    try {
      child.removeListener("exit", onExit);
    } catch (e) {
      _awDegraded.report("PyWorker", "detach.exit", e);
    }
    try {
      if (child.stdout) child.stdout.removeListener("data", onStdout);
    } catch (e) {
      _awDegraded.report("PyWorker", "detach.stdout", e);
    }
    try {
      if (child.stderr) child.stderr.removeListener("data", onStderr);
    } catch (e) {
      _awDegraded.report("PyWorker", "detach.stderr", e);
    }
    return child;
  }

  // Settle-once teardown: detach → null → drain pending/queue → optional kill.
  // Idempotent — a second call finds the wiring already null and is a no-op, so
  // an 'exit' arriving after shutdown cannot settle the same promise twice.
  function _teardownPyWorker(reason, opts = {}) {
    const wired = _pyWWiring;
    const current = _pyW;
    if (!wired && !current) return null;
    const child = _detachPyWorker() || current;
    _pyW = null;
    _pyWReady = false;
    const pending = _pyWPending;
    _pyWPending = {};
    for (const p of Object.values(pending)) {
      try {
        clearTimeout(p.timer);
      } catch (e) {
        _awDegraded.report("PyWorker", "drain.clearTimeout", e);
      }
      try {
        p.resolve({ success: false, error: reason });
      } catch (e) {
        _awDegraded.report("PyWorker", "drain.resolve", e);
      }
    }
    // Queued ids also live in _pyWPending (their timer starts at call time), so
    // they were settled above. Clearing the array stops the next worker from
    // replaying stale ids whose resolvers no longer exist.
    _pyWQueue.length = 0;
    if (opts.kill !== false && child && child.pid && child.exitCode === null && !child.killed) {
      try {
        child.kill("SIGTERM");
      } catch (e) {
        _awDegraded.report("PyWorker", "kill.SIGTERM", e);
      }
    }
    return child;
  }

  // Guarded stdin write — the stdout handler used to dereference the mutable
  // _pyW, so a late line arriving after the exit branch nulled it threw an
  // uncaught TypeError inside the main process.
  function _writeChild(child, line) {
    try {
      if (!child || child.destroyed || child.exitCode !== null) return false;
      if (!child.stdin || child.stdin.destroyed) return false;
      child.stdin.write(line);
      return true;
    } catch (e) {
      console.debug("[AudioWorkers] stdin write skipped:", e && e.message);
      return false;
    }
  }

  function _startPyWorker() {
    if (_pyW) return;
    const { spawn } = require("child_process");
    // Pack-aware paths — Python cannot read inside app.asar (see src/runtime/pack-aware.js)
    const workerPath = packAware.voiceWorkerPath();
    const userModelDir = path.join(app.getPath("userData"), "kokoro-model");
    const modelDir = packAware.kokoroModelDir(userModelDir);
    const piperDir = packAware.piperVoicesDir();
    // Cross-platform Python resolver — bundled > venv > system (see src/runtime/python-resolver.js)
    const { findPython } = require("../runtime/python-resolver");
    const _pyInfo = findPython();
    logger.debug("[PyWorker] Python:", _pyInfo.bin, "(source:", _pyInfo.source + ")");
    _pyW = spawn(_pyInfo.bin, ["-W", "ignore", workerPath], {
      windowsHide: true,
      cwd: packAware.workerCwd(getDataDir()),
      env: {
        ...process.env,
        KOKORO_MODEL_DIR: modelDir,
        PIPER_VOICES_DIR: piperDir,
      },
      stdio: ["pipe", "pipe", "pipe"],
    });

    const child = _pyW;
    let _buf = "";

    const onError = (e) => {
      console.error("[PyWorker] spawn error:", e && e.message);
    };

    const onStdout = (chunk) => {
      _buf += chunk.toString();
      const lines = _buf.split("\n");
      _buf = lines.pop();
      for (const line of lines) {
        if (!line.trim()) continue;
        try {
          const msg = JSON.parse(line);
          if (msg.id === "init") {
            if (msg.ready) {
              _pyWReady = true;
              logger.debug("[PyWorker] Ready — voices:", msg.voiceCount, "piper:", msg.piper);
              const q = _pyWQueue.splice(0);
              for (const r of q) _writeChild(child, JSON.stringify(r) + "\n");
            } else {
              console.warn("[PyWorker] Init failed:", msg.error);
              // Orphan fix: the Python process is still alive with the model
              // loaded, but the only reference was about to be dropped — the
              // next call would spawn a second worker and leak the first one
              // for the rest of the session.
              _teardownPyWorker(msg.error || "init_failed");
            }
            continue;
          }
          const resolver = _pyWPending[msg.id];
          if (resolver) {
            clearTimeout(resolver.timer);
            delete _pyWPending[msg.id];
            const _resp = { ...msg };
            if (_resp.wavBase64) {
              _resp.audio = _resp.wavBase64;
              delete _resp.wavBase64;
            }
            // one persist site covers BOTH speak routes: the renderer keeps its base64, tool callers get a path
            if (_resp.audio) {
              const persisted = _persistTtsAudio(_resp.audio, msg.id);
              if (persisted) {
                _resp.filePath = persisted.filePath;
                _resp.bytes = persisted.bytes;
              }
            }
            resolver.resolve(_resp);
          }
        } catch (e) {
          // Non-JSON stdout line (e.g. Python banner/warning) — debug trail only
          console.debug("[PyWorker] non-JSON stdout line ignored:", String(line).slice(0, 120));
        }
      }
    };

    const onStderr = (d) => {
      const txt = d.toString().trim();
      if (txt && !txt.includes("UserWarning") && !txt.includes("warning")) {
        console.warn("[PyWorker]", txt);
      }
    };

    const onExit = () => {
      console.warn("[PyWorker] Exited");
      _pyWPid.remove(); // Clean up PID file on graceful exit
      _teardownPyWorker("worker_exited", { kill: false });
    };

    // W69: missing Python -> async ENOENT 'error' event -> uncaught exception.
    _pyWWiring = { child, onError, onStdout, onStderr, onExit };
    child.on("error", onError);
    _pyWPid.write(child.pid); // Track PID for orphan detection
    child.stdout.on("data", onStdout);
    child.stderr.on("data", onStderr);
    child.on("exit", onExit);
  }

  function _pyWorkerCall(req, timeoutMs = 30000) {
    if (!_pyW) _startPyWorker();
    // STABILITY: Cap queue at 20 entries — reject overflow to prevent unbounded growth
    if (_pyWQueue.length >= 20) {
      return Promise.resolve({ success: false, error: "worker_queue_full" });
    }
    const reqId = String(++_pyWReqId);
    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        delete _pyWPending[reqId];
        resolve({ success: false, error: "timeout" });
      }, timeoutMs);
      // An in-flight synthesis request must not pin the event loop for 30s.
      if (timer.unref) timer.unref();
      _pyWPending[reqId] = { resolve, timer };
      const payload = JSON.stringify({ ...req, id: reqId }) + "\n";
      if (_pyWReady && _writeChild(_pyW, payload)) {
        // write accepted — the response (or the timeout) settles this promise
      } else if (_pyWReady) {
        clearTimeout(timer);
        delete _pyWPending[reqId];
        resolve({ success: false, error: "write_failed" });
      } else {
        _pyWQueue.push({ ...req, id: reqId });
      }
    });
  }

  const { setWorkerFn: _mdSetWorkerFn } = require("../runtime/file-agent/markitdown-normaliser"); // shared Python worker wiring

  // ── KOKORO TTS — Python worker subprocess (kokoro-onnx, Apache 2.0) ────
  // Uses kokoro-onnx Python package for full 9-language support.
  // for all 9 languages (EN, EN-GB, JA, ZH, ES, FR, HI, IT, PT-BR).
  // Model: kokoro-v1.0.onnx + voices-v1.0.bin (~82MB total) in userData/kokoro-model/
  // Speed: ~1-2s per sentence on Apple Silicon CPU.

  let _kokoroWorker = null; // child_process
  let _kokoroReady = false;
  let _kokoroLoading = false;
  let _kokoroReqId = 0;
  const _kokoroQueue = []; // queued requests while worker starts
  let _kokoPending = {}; // reqId → { resolve, timer }
  let _kokoroRestarts = 0; // crash restart counter
  let _kokoroStableTimer = null; // timer to reset restart counter after stable run
  let _kokoroQuitting = false; // set true on app before-quit — suppresses restart

  // ── PID-based orphan protection ────
  // Prevents zombie Kokoro workers from crashed YOY instances accumulating in memory.
  // On startup: check PID file → kill orphan → spawn new → write PID.
  // On quit: kill worker → delete PID file.
  const _kokoroPid = _awPidFileOwner("Kokoro", ".kokoro-worker.pid", "yoy-kokoro-worker.pid");

  // ── W1110-A26 Kokoro worker lifecycle (same contract as the PyWorker above)
  let _kokoroWiring = null; // { child, onError, onStdout, onStderr, onClose }
  let _kokoroRestartTimer = null; // pending auto-restart backoff handle

  function _detachKokoroWorker() {
    const w = _kokoroWiring;
    if (!w) return null;
    _kokoroWiring = null;
    const { child, onError, onStdout, onStderr, onClose } = w;
    try {
      child.removeListener("error", onError);
    } catch (e) {
      _awDegraded.report("Kokoro", "detach.error", e);
    }
    try {
      child.removeListener("close", onClose);
    } catch (e) {
      _awDegraded.report("Kokoro", "detach.close", e);
    }
    try {
      if (child.stdout) child.stdout.removeListener("data", onStdout);
    } catch (e) {
      _awDegraded.report("Kokoro", "detach.stdout", e);
    }
    try {
      if (child.stderr) child.stderr.removeListener("data", onStderr);
    } catch (e) {
      _awDegraded.report("Kokoro", "detach.stderr", e);
    }
    return child;
  }

  // Settle-once teardown: detach → null → clear timers → drain pending/queue →
  // optional kill. Idempotent, so a 'close' landing after shutdown cannot settle
  // the same promise twice nor restart a worker during quit.
  function _teardownKokoroWorker(reason, opts = {}) {
    const wired = _kokoroWiring;
    const current = _kokoroWorker;
    if (!wired && !current) return null;
    const child = _detachKokoroWorker() || current;
    _kokoroWorker = null;
    _kokoroReady = false;
    _kokoroLoading = false;
    _mdSetWorkerFn(null); // unregister shared worker — normaliser falls back to subprocess
    if (_kokoroStableTimer) {
      clearTimeout(_kokoroStableTimer);
      _kokoroStableTimer = null;
    }
    if (_kokoroRestartTimer) {
      clearTimeout(_kokoroRestartTimer);
      _kokoroRestartTimer = null;
    }
    const pending = _kokoPending;
    _kokoPending = {};
    for (const p of Object.values(pending)) {
      try {
        clearTimeout(p.timer);
      } catch (e) {
        _awDegraded.report("Kokoro", "drain.clearTimeout", e);
      }
      try {
        p.resolve({ success: false, error: reason });
      } catch (e) {
        _awDegraded.report("Kokoro", "drain.resolve", e);
      }
    }
    _kokoroQueue.length = 0;
    if (opts.kill !== false && child && child.pid && child.exitCode === null && !child.killed) {
      try {
        child.kill("SIGTERM");
      } catch (e) {
        _awDegraded.report("Kokoro", "kill.SIGTERM", e);
      }
    }
    return child;
  }

  function _startKokoroWorker() {
    if (_kokoroWorker) return;
    // Circuit open (a permanent init failure earlier this session) — do not spawn a worker that
    // can only fail again. Without this, every TTS request re-spawned Kokoro and re-logged the same
    // permanent failure: a retry storm that never converged.
    if (kokoroCircuit.isBlocked()) return;
    _kokoroPid.killOrphan(); // Kill any zombie worker from a crashed previous session
    const { spawn } = require("child_process");
    const path = require("path");
    const { app } = require("electron");

    // Pack-aware paths — Python cannot read inside app.asar (see src/runtime/pack-aware.js)
    const workerPath = packAware.voiceWorkerPath();
    const userModelDir = path.join(app.getPath("userData"), "kokoro-model");
    const modelDir = packAware.kokoroModelDir(userModelDir);
    // KOKORO_VENV: must be set via environment or config — NO hardcoded dev paths
    const venvLib = process.env.KOKORO_VENV || "";

    // Cross-platform Python resolver — bundled > venv > system
    const { findPython: _findPy } = require("../runtime/python-resolver");
    const pythonBin = _findPy().bin;
    logger.debug("[Kokoro] Python:", pythonBin);
    _kokoroWorker = spawn(pythonBin, [workerPath], {
      windowsHide: true,
      cwd: packAware.workerCwd(getDataDir()),
      env: {
        ...process.env,
        KOKORO_MODEL_DIR: modelDir,
        KOKORO_VENV: venvLib,
        PYTHONUNBUFFERED: "1", // ensures stdout lines flush immediately
      },
      stdio: ["pipe", "pipe", "pipe"],
    });

    const child = _kokoroWorker;
    let _buf = "";

    // Single 'error' handler. It used to be registered twice (one logged only,
    // a second nulled the worker without draining pending) — two listeners on
    // one child, neither ever removed.
    const onError = (e) => {
      console.error("[Kokoro worker] spawn error:", e && e.message);
      _teardownKokoroWorker("worker_error");
    };

    const onStdout = (chunk) => {
      _buf += chunk.toString();
      const lines = _buf.split("\n");
      _buf = lines.pop();
      for (const line of lines) {
        if (!line.trim()) continue;
        try {
          const msg = JSON.parse(line);
          if (msg.id === "init") {
            if (msg.ready) {
              _kokoroReady = true;
              _kokoroLoading = false;
              const vc = msg.voiceCount || 54;
              const mdTag = msg.markitdown ? " + MarkItDown" : "";
              // [P3-35 2026-10-27] misakiZh/Ja are null until the first zh/ja
              // request probes them (lazy on purpose — eager import costs RAM at
              // idle), so "missing" was a lie that sent me hunting a broken
              // install twice. Only report MISSING when it is actually false.
              const _misakiTag = (flag, name) =>
                flag === true
                  ? ` + misaki[${name}]`
                  : flag === false
                    ? ` ⚠️ misaki[${name}] missing`
                    : ` (misaki[${name}] lazy)`;
              const zhTag = _misakiTag(msg.misakiZh, "zh");
              const jaTag = _misakiTag(msg.misakiJa, "ja");
              logger.debug(`[Kokoro] ✅ Python worker ready — ${vc} voices, 9 languages${mdTag}${zhTag}${jaTag}`);
              // Wire markitdown-normaliser to use this worker for document normalisation
              if (msg.markitdown) {
                _mdSetWorkerFn((filePath) => _normaliseViaWorker(filePath));
                logger.debug("[Kokoro] 📄 MarkItDown routed via shared Python worker");
              }
              const q = _kokoroQueue.splice(0);
              for (const r of q) _writeChild(child, JSON.stringify(r) + "\n");
            } else {
              _kokoroLoading = false;
              kokoroCircuit.recordFailure(msg.error);
              if (kokoroCircuit.shouldLogOnce()) {
                // Once per session: a missing model folder is an install problem,
                // not a per-request error. Silence the retry storm.
                console.error("[Kokoro] ❌ Worker init failed — local voice disabled for this session:", msg.error);
              }
              // Orphan fix: the worker is alive with the model resident but its
              // only reference was being dropped — teardown settles every
              // waiting caller and reaps the process instead of leaking it.
              _teardownKokoroWorker(msg.error || "init_failed");
            }
            continue;
          }
          const p = _kokoPending[msg.id];
          if (p) {
            clearTimeout(p.timer);
            // Worker returns { wavBase64 } — renderer expects { audio }
            const _resp = { ...msg };
            if (_resp.wavBase64) {
              _resp.audio = _resp.wavBase64;
              delete _resp.wavBase64;
            }
            p.resolve(_resp);
            delete _kokoPending[msg.id];
          }
        } catch (e) {
          // Non-JSON stdout line (e.g. Python banner/warning) — debug trail only
          console.debug("[Kokoro] non-JSON stdout line ignored:", String(line).slice(0, 120));
        }
      }
    };

    const onStderr = (d) => {
      const s = d.toString().trim();
      if (s && !s.includes("ExperimentalWarning")) console.warn("[Kokoro worker]", s.slice(0, 200));
    };

    const onClose = (code) => {
      // Detach first so this closure cannot fire twice, then decide on restart.
      _teardownKokoroWorker("worker_exited", { kill: false });
      if (_kokoroQuitting || code === 0) {
        logger.debug("[Kokoro] Worker stopped cleanly.");
        _kokoroPid.remove();
        return;
      }
      _kokoroRestarts++;
      if (_kokoroRestarts > 5) {
        console.error("[Kokoro] ❌ Worker crashed 5+ times — giving up auto-restart.");
        return;
      }
      // Backoff: 5s → 10s → 20s → 30s → 30s (capped)
      const delay = Math.min(5000 * 2 ** (_kokoroRestarts - 1), 30000);
      console.warn(
        `[Kokoro] Worker exited (code ${code}). Restarting in ${delay / 1000}s (attempt ${_kokoroRestarts}/5)…`,
      );
      _kokoroRestartTimer = setTimeout(() => {
        _kokoroRestartTimer = null;
        if (!_kokoroQuitting) _startKokoroWorker();
      }, delay);
      if (_kokoroRestartTimer?.unref) _kokoroRestartTimer.unref();
    };

    _kokoroWiring = { child, onError, onStdout, onStderr, onClose };
    child.on("error", onError);
    _kokoroPid.write(child.pid); // Track PID for orphan detection
    child.stdout.on("data", onStdout);
    child.stderr.on("data", onStderr);
    child.on("close", onClose);

    // Reset crash counter after 60s of stable operation
    _kokoroStableTimer = setTimeout(() => {
      _kokoroRestarts = 0;
    }, 60000);
    if (_kokoroStableTimer?.unref) _kokoroStableTimer.unref();
  }

  // ── Kokoro TTS: speak + status IPC ────
  // Map voice prefix → eSpeak-NG lang code (must match VOICE_LANG_MAP in kokoro-worker.py)
  const _KOKORO_VOICE_LANG = {
    a: "en-us",
    b: "en-gb",
    e: "es",
    f: "fr-fr",
    h: "hi",
    i: "it",
    j: "ja",
    p: "pt",
    z: "cmn",
  };

  // ── MarkItDown via shared Python worker ────
  // Sends a markitdown request to the already-running Python worker and returns
  // { success, markdown? } or { success: false, error }.
  // Called by markitdown-normaliser.js when setWorkerFn has been wired up.
  async function _normaliseViaWorker(filePath) {
    if (!_kokoroWorker || !_kokoroReady) {
      return { success: false, error: "worker-not-ready" };
    }
    const reqId = String(++_kokoroReqId);
    const req = { id: reqId, action: "markitdown", filePath };

    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        delete _kokoPending[reqId];
        resolve({ success: false, error: "markitdown_timeout_45s" });
      }, 45000); // PDFs can be slow — allow longer than TTS

      _kokoPending[reqId] = { resolve, timer };

      if (_kokoroWorker) {
        _writeChild(_kokoroWorker, JSON.stringify(req) + "\n");
      } else {
        clearTimeout(timer);
        delete _kokoPending[reqId];
        resolve({ success: false, error: "worker-not-running" });
      }
    });
  }

  ipcMain.handle("tts:kokoro-speak", async (_event, { text, voice, speed, lang }) => {
    if (!text?.trim()) return { success: false, error: "no_text" };
    const _circuit = kokoroCircuit.blockedInfo();
    if (_circuit.blocked) {
      return {
        success: false,
        error: "kokoro_unavailable",
        reason: _circuit.reason,
        retryAfterMs: _circuit.retryAfterMs,
      };
    }
    if (!_kokoroWorker) _startKokoroWorker();

    const safeVoice = voice || "af_bella";
    // Renderer passes explicit eSpeak lang for Chinese variants (yue/cmn).
    // Fall back to voice-prefix map when not provided.
    const safeLang = lang || _KOKORO_VOICE_LANG[safeVoice[0]] || "en-us";
    // [P2 2026-08-23] Emotional voice — scale requested speed by current mood.
    // Neutral = 1.0 (no change). Sad → slightly slower, excited → slightly faster.
    // Fail-safe: engine errors fall back to plain speed.
    let _emoSpeed = 1.0;
    try {
      const EmotionalEngine = require("../runtime/sdk/memory/emotional-engine.js");
      const vp = EmotionalEngine.getVoiceParams();
      _emoSpeed = vp && typeof vp.speed === "number" && !isNaN(vp.speed) ? vp.speed : 1.0;
    } catch (e) {
      // Fail-safe by design (neutral speed) — trail only, comment promised this
      console.debug("[Kokoro] emotional-engine unavailable — neutral speed:", e && e.message);
    }
    const reqId = String(++_kokoroReqId);
    const req = {
      id: reqId,
      text,
      voice: safeVoice,
      lang: safeLang,
      speed: Math.max(0.6, Math.min(1.2, (speed || 0.85) * _emoSpeed)),
    };

    return new Promise((resolve) => {
      const timer = setTimeout(() => {
        delete _kokoPending[reqId];
        resolve({ success: false, error: "timeout_30s" });
      }, 30000);

      _kokoPending[reqId] = { resolve, timer };
      if (_kokoroReady) {
        _writeChild(_kokoroWorker, JSON.stringify(req) + "\n");
      } else {
        _kokoroQueue.push(req);
      }
    });
  });

  // [Tools Fix 2026-09-15] Bridge Kokoro speak to global so the LLM `tts` tool
  // (tool-executor.js) can reach main-process TTS without ipcRenderer.
  // The tts tool had a definition but zero execution path ("Unknown tool: tts").
  if (typeof global !== "undefined") {
    global.yoyKokoroSpeak = async ({ text, voice, speed, lang }) => {
      if (!text?.trim()) return { success: false, error: "no_text" };
      const _circuit = kokoroCircuit.blockedInfo();
      if (_circuit.blocked) {
        return {
          success: false,
          error: "kokoro_unavailable",
          reason: _circuit.reason,
          retryAfterMs: _circuit.retryAfterMs,
        };
      }
      if (!_kokoroWorker) _startKokoroWorker();
      const safeVoice = voice || "af_bella";
      const safeLang = lang || _KOKORO_VOICE_LANG[safeVoice[0]] || "en-us";
      const reqId = String(++_kokoroReqId);
      const req = {
        id: reqId,
        text,
        voice: safeVoice,
        lang: safeLang,
        speed: Math.max(0.6, Math.min(1.2, speed || 0.85)),
      };
      return new Promise((resolve) => {
        const timer = setTimeout(() => {
          delete _kokoPending[reqId];
          resolve({ success: false, error: "timeout_30s" });
        }, 30000);
        _kokoPending[reqId] = { resolve, timer };
        if (_kokoroReady) {
          _writeChild(_kokoroWorker, JSON.stringify(req) + "\n");
        } else {
          _kokoroQueue.push(req);
        }
      });
    };
  }

  ipcMain.handle("tts:kokoro-status", async () => {
    return { ready: _kokoroReady, loading: _kokoroLoading };
  });

  return {
    _pyWorkerCall, // feeds ipc/tts-stt-utility-handlers register({ _pyWorkerCall })
    startKokoroWorker: _startKokoroWorker,
    isKokoroAlive: () => !!_kokoroWorker && !_kokoroQuitting,
    shutdownAudioWorkers: () => {
      // Idempotent dual quit-path (before-quit cleanup + will-quit belt-and-braces).
      _kokoroQuitting = true;
      // A pending backoff restart would resurrect a worker during quit.
      if (_kokoroRestartTimer) {
        clearTimeout(_kokoroRestartTimer);
        _kokoroRestartTimer = null;
      }
      const _kill = (label, proc, pidOwner) => {
        try {
          // .killed flips true the moment kill() is *called*, so the old
          // `!proc.killed` SIGKILL escalation could never fire — a worker that
          // ignored SIGTERM survived the quit. Escalate on the real exit state.
          if (proc && proc.exitCode === null && !proc.killed) {
            proc.kill("SIGTERM");
            const t = setTimeout(() => {
              try {
                if (proc.exitCode === null) proc.kill("SIGKILL");
              } catch (e) {
                console.debug("[AudioWorkers] " + label + " SIGKILL escalation skipped:", e && e.message);
              }
            }, 2000);
            if (t.unref) t.unref(); // never hold the event loop open just to escalate
          }
        } catch (e) {
          console.warn("[AudioWorkers] " + label + " kill error:", e && e.message);
        }
        if (pidOwner) pidOwner.remove(); // #3168 contract: pid-file fs lives only in _awPidFileOwner
      };
      // Settle-once first (detach + drain) so no callback can fire mid-kill.
      const _kokoroProc = _teardownKokoroWorker("app_quit", { kill: false });
      const _pyProc = _teardownPyWorker("app_quit", { kill: false });
      _kill("Kokoro", _kokoroProc, _kokoroPid);
      _kill("PyWorker", _pyProc, _pyWPid);
    },
  };
}

// [win-sync w1138b] additive export: tests drive the persist helper directly
module.exports = { registerAudioWorkers, _persistTtsAudio };
