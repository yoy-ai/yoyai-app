/**
 * TTS/STT/Utility IPC Handlers
 * Extracted from main.js - handles Piper TTS, language detection, STT, and OG link preview
 */

// [2026-11-14 debt] 5 sinks recorded nothing — a failed prewarm looked like
// one that never ran. One bounded owner instead of 5 silent bodies.
const SWALLOW_TRAIL_MAX = 200;
function _sttWarn(site, err) {
  const detail = (err && err.message) || String(err == null ? "" : err);
  console.warn(`[STT:${site}] swallowed: ${String(detail).slice(0, SWALLOW_TRAIL_MAX)}`);
}

// [2026-11-16 debt] 7 prewarm existsSync probes -> one bounded owner: app-owned constructed paths only, read-only, NUL-guarded (safe-path #3092).
const boundary = require("../runtime/util/boundary-fs");
const _fsExists = (p) => typeof p === "string" && !p.includes("\0") && boundary.exists(p);

function register(ipcMain, deps) {
  const { _pyWorkerCall } = deps;

  // ── Piper TTS — Route 3 (baseline fallback, 15 bundled ONNX models) ──────────────
  ipcMain.handle("tts:piper-speak", async (_event, { text, modelKey }) => {
    if (!text?.trim()) return { success: true };
    return _pyWorkerCall({ action: "piper_tts", text, modelKey: modelKey || "en_US-lessac-low" }, 20000);
  });

  // ── Language detection — Python langdetect via PyWorker ───────────────────────────
  ipcMain.handle("tts:detect-lang", async (_event, { text }) => {
    if (!text?.trim()) return { success: false };
    return _pyWorkerCall({ action: "detect_lang", text }, 10000);
  });

  // ── LOCAL STT — Whisper.cpp (MIT license) ─────────────────────────────────────
  const _localSTT = require("./stt-local-transcribe.js").localSTT;

  // [STT-SINGLE-FLIGHT 2026-11-09] Serialize live and final Whisper requests.
  let _sttTail = Promise.resolve();
  let _sttPending = 0;
  const STT_QUEUE_LIMIT = 1;
  const STT_MAX_MS = 120000;
  const _withTimeout = (promise, ms) =>
    Promise.race([
      promise,
      new Promise((_, reject) => {
        const timer = setTimeout(() => {
          const e = new Error("STT engine timed out");
          e.code = "STT_TIMEOUT";
          reject(e);
        }, ms);
        timer.unref?.();
      }),
    ]);
  ipcMain.handle("stt:transcribe-local", async (_event, args) => {
    if (_sttPending >= STT_QUEUE_LIMIT + 1) {
      return {
        success: false,
        busy: true,
        retryable: true,
        error: "Voice input is finishing the previous clip — please try again.",
      };
    }
    _sttPending += 1;
    const run = _sttTail.then(async () => {
      try {
        return await _withTimeout(_localSTT(args), STT_MAX_MS);
      } catch (error) {
        if (error?.code === "STT_TIMEOUT") {
          console.warn("[STT-SINGLE-FLIGHT] timeout recovered");
          return {
            success: false,
            busy: true,
            retryable: true,
            error: "Voice input timed out safely — please try again.",
          };
        }
        throw error;
      } finally {
        _sttPending = Math.max(0, _sttPending - 1);
      }
    });
    _sttTail = run.catch((e) => _sttWarn("stt-single-flight-tail", e));
    return run;
  });

  // ── LINK PREVIEW ── carved out to ./fetch-og-handler.js (C640) ──
  require("./fetch-og-handler.js").register(ipcMain);

  // ── STT PREWARM (2026-10-25, port of window dad8dde1 — Boss speed directive)
  // Cold-start of the shared whisper-server takes ~44s (1.5GB ggml-medium
  // load). Users paid that on their FIRST PTT press after every app
  // launch/restart. Prewarm fire-and-forget at registration: by the time the
  // user speaks, the model is resident and a press is pure inference (~7s
  // for 30s audio). Skip when: binary/model missing (no point).
  // Mac deltas vs window port: model may live in {userData}/models/whisper
  // (first-run download path); whisper-server may come from Homebrew.
  setTimeout(() => {
    try {
      const { app } = require("electron");
      const path = require("path");
      const platform = process.platform === "win32" ? "win-x64" : process.arch === "arm64" ? "mac-arm64" : "mac-x64";
      const srvBin = process.platform === "win32" ? "whisper-server.exe" : "whisper-server";
      const _res = (...segs) =>
        app.isPackaged
          ? path.join(process.resourcesPath, ...segs)
          : path.join(__dirname, "..", "..", "resources", ...segs);
      const bundledDir = _res("whisper", platform);
      let serverDir = bundledDir;
      if (process.platform !== "win32" && !_fsExists(path.join(serverDir, srvBin))) {
        const brewSrvDir = "/opt/homebrew/bin";
        if (_fsExists(path.join(brewSrvDir, srvBin))) serverDir = brewSrvDir;
      }
      const modelsDir = _res("whisper", "models");
      const _q5w = path.join(modelsDir, "ggml-medium-q5_0.bin");
      let modelPath = _fsExists(_q5w) ? _q5w : path.join(modelsDir, "ggml-medium.bin");
      // [HOST-SHARE 2026-11-29 row :298] resolve through the ONE resolver so
      // prewarm warms the SAME port the transcribe path will use. Without
      // this, prewarm and _localSTT could derive DIFFERENT model paths →
      // different port hashes → two servers (the OOM shape).
      if (!_fsExists(modelPath)) {
        try {
          const { getDataDir } = require("../runtime/paths");
          const instDir = path.join(getDataDir(), "models", "whisper");
          const { resolveWhisperModel, resolveWhisperDownloadDir } = require("../runtime/whisper-model-resolver");
          const existing = resolveWhisperModel(instDir);
          if (_fsExists(existing)) modelPath = existing;
          else modelPath = path.join(resolveWhisperDownloadDir(instDir), "ggml-medium.bin");
        } catch (e) {
          _sttWarn("prewarm-optional-paths", e); // optional: keep bundled model path
        }
      }
      if (!_fsExists(path.join(serverDir, srvBin)) || !_fsExists(modelPath)) return; // prewarm pointless
      const { whisperServerManager } = require("../runtime/whisper-server-manager");
      const _whisperOpts = {
        whisperBin: path.join(serverDir, srvBin),
        whisperDir: serverDir,
        modelPath,
        threads: Math.min(24, Math.max(4, require("os").cpus().length || 4)),
      };
      // [p26-u001] Re-arm watchdog: the manager kills the shared server after
      // IDLE_KILL_MS (8h). Before this, nothing revived it until the next press,
      // so the first utterance of the day paid a measured 16.2s cold start
      // ("I speak and wait a minute before text appears"). The watchdog re-warms
      // within 5 minutes of any idle-kill or unexpected death.
      try {
        whisperServerManager.startPrewarmWatchdog(_whisperOpts);
      } catch (e) {
        _sttWarn("prewarm-watchdog", e); // keep-alive is best-effort — never blocks STT
      }
      whisperServerManager
        .ensureReady(_whisperOpts)
        .then((ok) => {
          console.log(`[STT:prewarm] whisper-server ${ok ? "resident" : "unavailable"} (idle-kill 8h)`);
          // [2026-11-03] One retry: a transient spawn loss (AV scan lock, port race) used to strand the session on the cold CLI path — the "wait a minute" symptom.
          if (!ok) {
            setTimeout(() => {
              whisperServerManager
                .ensureReady(_whisperOpts)
                .then((ok2) => console.log(`[STT:prewarm] retry ${ok2 ? "resident" : "unavailable"}`))
                .catch((e) => _sttWarn("prewarm-retry", e));
            }, 5000).unref?.();
          }
        })
        .catch((e) => console.warn("[STT:prewarm] skipped:", e?.message || e));
    } catch (e) {
      _sttWarn("prewarm-boot", e); // prewarm is best-effort — never blocks boot
    }
  }, 8000).unref?.();
}

module.exports = { register };
