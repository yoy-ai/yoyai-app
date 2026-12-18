/**
 * TTS (Text-to-Speech) IPC Handlers + State Management
 * Extracted from main.js - Wave 5
 * Handles: Kokoro, Native
 * Dependencies: app, ipcMain, loadConfig, path, fs, os
 */
const { app, ipcMain } = require("electron");
const path = require("path");
const fs = require("fs");
const os = require("os");
const { spawn, execSync, execFileSync } = require("child_process");
const { resolveFfmpeg } = require("../ipc/ffmpeg-resolver"); // single owner: ffmpeg tier list (debt beat, was inline require at the say site)
const packAware = require("../runtime/pack-aware"); // pack-safe paths for Python worker (ASAR-proof)
const { makeWarnOnce } = require("../tools/warn-once-owner"); // single owner: bounded warn-once trio (debt beat)

// Single owner: provider POST+JSON+Bearer fetch options (debt beat 2026-11-19).
// 4 hand-copies folded (openai/xai/together/minimax); ElevenLabs (xi-api-key)
// and Google (query-param key) carry different auth and are NOT this family.
const _postJson = (url, resolvedKey, payload) =>
  fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${resolvedKey}` },
    body: JSON.stringify(payload),
    signal: AbortSignal.timeout(30000),
  });

// Single owner for PowerShell literal quoting. PS double-quoted strings do NOT
// honour backslash escapes: a lone `"` truncates the command (parse error /
// cut-off speech) and `$` is interpolated. Single-quoted literals are inert,
// with '' standing for a literal quote — safe for " $ ` and \.
const _psqPS = (v) => "'" + String(v).replace(/'/g, "''") + "'";

// Bounded warn-once (debt C): these catches were fully silent — a missing temp
// wav/mp3 surfaced as a muted TTS reply with zero log trail. Budget 1 per site
// (a repeat only means the same file vanished again — no new information).
// Sink = the shared owner (src/tools/warn-once-owner.js). The local
// `_warnedTtsSites` map that used to live here was a verbatim copy of it.
// Sites call the closure product DIRECTLY: an intermediate passthrough wrapper
// made the silent-catch ratchet score 8 of these catches SILENT, because the
// audit credits closure products at the catch site and cannot follow a 2nd hop.
const _warnTts = makeWarnOnce("TTS");

// Single owner for the bounded detail: one truncation point for all 11 sinks.
const _ttsDetail = (v) => String(v).slice(0, 200);

// Single owner for temp-file cleanup. Unlink is best-effort (the file may already
// be gone after a failed exec), but a real failure must not vanish silently —
// one bounded warn per site instead of five hand-copied try/catch blocks.
function _unlinkQuiet(p, site) {
  try {
    fs.unlinkSync(p);
  } catch (e) {
    _warnTts(site + "_unlink", site + "_unlink" + ": " + _ttsDetail(p + " — " + (e && e.message)));
  }
}

// ── IPCHAN-01 — ONE exec-boundary failure class, recorded once ────────────────
// Every external process here crosses the same boundary; it kept failing in a
// new disguise that got its own note at the wound, so the fix was re-derived
// three times. The whole class is:
//   1. INTERPRETER — bare `python3`/`python` hits the Windows Store alias stub.
//      Owned by runtime/python-resolver.findPython().
//   2. QUOTING — PS single-quoted literals only; see _psqPS().
//   3. SCOPE — call the helper you destructured (a bare execFileSync threw
//      *inside* a catch; voice list came back empty).
// Symptom is always: works on one platform, no error anywhere.
// Single owner for unique temp paths. The same Date.now()+Math.random() shape was
// hand-copied at three sites (edge mp3 / native wav / native aiff); a copy that
// missed the suffix overwrote concurrent requests in 2026-09-17 → distortion.
// Collision safety now has exactly one definition.
function _tmpPath(dir, kind, ext) {
  return path.join(dir, `yoy-${kind}-tts-${Date.now()}-${Math.random().toString(36).slice(2, 8)}.${ext}`);
}

let _loadConfig = null;

// ── LOCAL TTS — two routes behind one channel (tts:kokoro-speak) ───────────────
//   Route 1: Kokoro — Python worker (kokoro-onnx), 9 languages / 54 voices
//   Route 2: OS Native Voice — Web Speech API, 50+ languages, always available
// Piper was retired (low quality); this header claimed it as Route 3 long after
// the code stopped using it, so readers kept "restoring" a removed engine.
// The worker (src/voice/kokoro-worker.py) also does language detection and
// MarkItDown conversion. Persistent: first call ~3-8s, then ~0.1-0.5s.
//
// Uses kokoro-onnx Python package via subprocess for full 9-language support.

// ── PyWorker — shared Python subprocess ──────────────────────────────────────────
let _pyW = null;
let _pyWReady = false;
const _pyWQueue = [];
let _pyWReqId = 0;
let _pyWPending = {};

// ── W1110: PyWorker lifecycle wiring ────────────────────────────────────────────
// Every listener attached to a spawned worker is recorded so teardown can
// removeListener() each one. Previously nothing was ever removed: the four
// closures stayed bound to the child for the life of the process, and the
// init-failure path (`_pyW = null`) orphaned a fully-loaded Python process that
// could never be killed again — the next call spawned a second worker on top.
let _pyWWiring = null; // { child, handlers: [[emitter, event, fn], …] }

function _bindPyWorker(child) {
  const wiring = { child, handlers: [] };
  _pyWWiring = wiring;
  return function on(emitter, event, fn) {
    if (!emitter || typeof emitter.on !== "function") return;
    emitter.on(event, fn);
    wiring.handlers.push([emitter, event, fn]);
  };
}

// settle-once teardown: idempotent, safe from inside an emitter callback.
function _detachPyWorker({ kill = false, pendingError = "worker_stopped" } = {}) {
  const wiring = _pyWWiring;
  _pyWWiring = null;
  if (wiring) {
    for (const [emitter, event, fn] of wiring.handlers) {
      try {
        emitter.removeListener(event, fn);
      } catch (e) {
        _warnTts("detach_removeListener", "detach_removeListener" + ": " + _ttsDetail(e && e.message));
      }
    }
    wiring.handlers.length = 0;
    if (kill) {
      try {
        wiring.child.kill("SIGTERM");
      } catch (e) {
        _warnTts("detach_kill", "detach_kill" + ": " + _ttsDetail(e && e.message));
      }
    }
  }
  // Take the pending map out of circulation first — anything that re-enters
  // during settlement then sees an empty map and cannot double-resolve.
  const pending = _pyWPending;
  _pyWPending = {};
  for (const id of Object.keys(pending)) {
    const entry = pending[id] || {};
    if (entry.timer) clearTimeout(entry.timer);
    if (typeof entry.resolve === "function") {
      entry.resolve({ success: false, error: pendingError });
    }
  }
  _pyWQueue.length = 0;
  _pyW = null;
  _pyWReady = false;
}

function _startPyWorker() {
  if (_pyW) return;
  // Defensive: never spawn a second worker while an older one is still wired.
  if (_pyWWiring) _detachPyWorker({ kill: true });
  // Pack-aware paths — Python cannot read inside app.asar (see src/runtime/pack-aware.js)
  const workerPath = packAware.voiceWorkerPath();
  // Check bundled resources first, then fall back to userData (models download on first use)
  const userModelDir = path.join(app.getPath("userData"), "kokoro-model");
  const modelDir = packAware.kokoroModelDir(userModelDir);
  // Piper removed — low quality. Kokoro + Native + Web Speech only.
  // Cross-platform Python resolver — bundled > venv > system (see src/runtime/python-resolver.js)
  const { findPython } = require("../runtime/python-resolver");
  const _pyInfo = findPython({
    requiredModules: ["kokoro_onnx", "numpy", "soundfile"], // p30: bundled python lacks these — falls through to provisioned venv
  });
  console.log("[PyWorker] Python:", _pyInfo.bin, "(source:", _pyInfo.source + ")");
  _pyW = spawn(_pyInfo.bin, ["-W", "ignore", workerPath], {
    env: {
      ...process.env,
      KOKORO_MODEL_DIR: modelDir,
    },
    stdio: ["pipe", "pipe", "pipe"],
    windowsHide: true,
  });

  const child = _pyW;
  // App-lifetime worker — the child handle and its three pipes must never pin the
  // event loop at quit (they used to keep the process alive until SIGKILL).
  try {
    if (typeof child.unref === "function") child.unref();
    for (const s of [child.stdin, child.stdout, child.stderr]) {
      if (s && typeof s.unref === "function") s.unref();
    }
  } catch (e) {
    _warnTts("pyworker_unref", "pyworker_unref" + ": " + _ttsDetail(e && e.message));
  }
  const on = _bindPyWorker(child);

  // W69: spawn() emits 'error' (ENOENT) asynchronously when the resolved Python
  // interpreter is missing. try/catch cannot see it, and an unhandled 'error'
  // event is an uncaught exception that kills the main process.
  on(child, "error", (e) => {
    console.error("[PyWorker] spawn error:", e && e.message);
  });

  let _buf = "";
  on(child.stdout, "data", (chunk) => {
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
            console.log("[PyWorker] Ready — voices:", msg.voiceCount, "piper:", msg.piper);
            const q = _pyWQueue.splice(0);
            for (const r of q) {
              try {
                child.stdin.write(JSON.stringify(r) + "\n");
              } catch (e) {
                _warnTts("pyworker_init_write", "pyworker_init_write" + ": " + _ttsDetail(e && e.message));
              }
            }
          } else {
            console.warn("[PyWorker] Init failed:", msg.error);
            // Was: `_pyW = null` alone. That dropped the only reference while the
            // fully-loaded Python process kept running with its stdout still bound
            // to this handler → the next call spawned a second worker and the first
            // became an orphan that could never be killed. Kill + detach instead.
            _detachPyWorker({ kill: true, pendingError: "worker_init_failed" });
          }
          continue;
        }
        const resolver = _pyWPending[msg.id];
        if (resolver) {
          clearTimeout(resolver.timer);
          delete _pyWPending[msg.id];
          // Worker returns { wavBase64 } — renderer expects { audio }
          const _resp = { ...msg };
          if (_resp.wavBase64) {
            _resp.audio = _resp.wavBase64;
            delete _resp.wavBase64;
          }
          resolver.resolve(_resp);
        }
      } catch (e) {
        console.warn(
          "[PyWorker] unparseable stdout line (worker protocol?):",
          String(line).slice(0, 200),
          e && e.message,
        );
      }
    }
  });
  on(child.stderr, "data", (d) => {
    const txt = d.toString().trim();
    if (txt && !txt.includes("UserWarning") && !txt.includes("warning")) {
      console.warn("[PyWorker]", txt);
    }
  });
  on(child, "exit", () => {
    console.warn("[PyWorker] Exited");
    // settle-once: removes all four listeners from the dead child, clears every
    // pending timeout, settles each promise exactly once, empties the queue.
    _detachPyWorker({ pendingError: "worker_exited" });
  });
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
    // A 30s in-flight TTS timeout must not hold the process open at quit.
    if (timer && typeof timer.unref === "function") timer.unref();
    _pyWPending[reqId] = { resolve, timer };
    const payload = JSON.stringify({ ...req, id: reqId }) + "\n";
    if (_pyWReady) {
      try {
        _pyW.stdin.write(payload);
      } catch (e) {
        // W131 (debt C): was fully silent — user heard nothing, log said nothing.
        _warnTts("pyworker_write_failed", "pyworker_write_failed" + ": " + _ttsDetail(e && e.message));
        clearTimeout(timer);
        delete _pyWPending[reqId];
        resolve({ success: false, error: "write_failed" });
      }
    } else {
      _pyWQueue.push({ ...req, id: reqId });
    }
  });
}

// ── Handlers registered here: tts:native-*, tts:enhanced-speak ──────────

// ── Safe handler registration (guards against Electron double-register crash) ──
const _safeHandle = (channel, fn) => {
  try {
    ipcMain.handle(channel, fn);
    console.log("[TTS] ✅ registered:", channel);
  } catch (e) {
    console.warn("[TTS] already registered (skip):", channel);
  }
};

// ── Where the rest of the TTS channels are registered (single owner each) ──────
// tts:kokoro-speak + tts:kokoro-status → inline in main.js
// tts:detect-lang                     → ipc/tts-stt-utility-handlers.js
// Cloud TTS removed. All languages use Kokoro + Native + Web Speech.

// ── Native macOS TTS — Direct 'say' command for voices Chromium doesn't expose ────
// Chromium's Web Speech bridge doesn't list Sinji (Cantonese) and other system voices.
// This handler calls macOS 'say' directly, converts to WAV, and returns audio buffer.
// ═══════════════════════════════════════════════════════════════════════════
// CROSS-PLATFORM NATIVE TTS — macOS (say) + Windows (PowerShell SAPI)
// Bypasses Chromium's broken Web Speech bridge entirely.
// ═══════════════════════════════════════════════════════════════════════════

// Novelty/gimmick voices — EXCLUDED from ALL voice lists, ALL languages.
// This is the BACKEND blocklist (Piper/Kokoro listing). Must match the renderer blocklist.
const _NOVELTY_VOICES = new Set([
  // MacinTalk robot / alien / sound-effect voices
  "Albert",
  "Bad News",
  "Bahh",
  "Bells",
  "Boing",
  "Bubbles",
  "Cellos",
  "Cello",
  "Deranged",
  "Fred",
  "Good News",
  "Hysterical",
  "Jester",
  "Junior",
  "Kathy",
  "Laugh",
  "Organ",
  "Pipe Organ",
  "Princess",
  "Ralph",
  "Rocko",
  "Sandy",
  "Shelley",
  "Superstar",
  "Tinker Bell",
  "Trinoids",
  "Whisper",
  "Wobble",
  "Zarvox",
  // macOS "Other" category (expressive/character — not assistant-grade)
  "Reed",
  "Eddy",
  "Flo",
  "Grandma",
  "Grandpa",
  "Grandmom",
  // Generic/robotic system voices (not natural speech)
  "Tina",
  "Aru",
  "Ona",
  "Tarosa",
  "Tünde",
  "Vani",
  "Majed",
  "Montse",
  "Ioana",
  "Jacques",
]);

function _wavToAudio64(wavPath) {
  try {
    const b64 = Buffer.from(fs.readFileSync(wavPath)).toString("base64");
    _unlinkQuiet(wavPath, "wav");
    return b64;
  } catch (e) {
    // W132 (debt C): was `return ""` — a vanished/corrupt temp wav produced a
    // silent mute with no log trail. Bounded once-per-site warn, behavior unchanged.
    _warnTts("wav_read_failed", "wav_read_failed" + ": " + _ttsDetail(wavPath + " — " + (e && e.message)));
    return "";
  }
}

const { edgeVoiceForLang: _edgeVoiceForLang } = require("./tts-edge-route");

// ── Native Speak: macOS `say` or Windows SAPI ──────────────────────────────
// MP3 → base64 helper (Edge neural output is MP3; renderer <audio> plays both WAV+MP3)
function _mp3ToB64(p) {
  try {
    return fs.readFileSync(p).toString("base64");
  } catch (e) {
    // W133 (debt C): was `return null` — Edge neural failures were invisible.
    _warnTts("mp3_read_failed", "mp3_read_failed" + ": " + _ttsDetail(p + " — " + (e && e.message)));
    return null;
  }
}
// ── Edge Neural (edge_tts) helpers — cross-platform Cantonese neural voices ────
// 2026-09-23 (Boss): Cantonese gets MORE voices on BOTH Mac and Windows,
// and Sinji is PRESERVED — explicit native::Sinji is never hijacked by Edge.
// Auto-rescue (voice undefined + Cantonese lang) still prefers neural, then falls back to OS voice.
const _EDGE_YUE_VOICES = ["zh-HK-HiuMaanNeural", "zh-HK-HiuGaaiNeural", "zh-HK-WanLungNeural"];
let _edgePyCache = ""; // "" = unknown, null = unavailable (re-probe), "python3"/"python" = usable
let _edgeInstallKicked = false;
function _edgePython() {
  if (_edgePyCache && _edgePyCache !== null) return _edgePyCache;
  const _cands = []; // rule 1: resolver-sourced interpreter first, bare names last
  try {
    const { findPython } = require("../runtime/python-resolver");
    const _pi = findPython({ requiredModules: ["edge_tts"] }); // p30: must be an interpreter that actually has edge_tts
    if (_pi && _pi.bin) _cands.push(_pi.bin);
  } catch (e) {
    _warnTts("edge_resolver_probe", "edge_resolver_probe" + ": " + _ttsDetail(e && e.message));
  }
  _cands.push("python3", "python");
  for (const py of _cands) {
    try {
      execFileSync(py, ["-c", "import edge_tts"], { timeout: 5000, stdio: "ignore", windowsHide: true });
      _edgePyCache = py;
      return py;
    } catch (e) {
      _warnTts("edge_probe_" + py, "edge_probe_" + py + ": " + _ttsDetail(e && e.message));
    }
  }
  // One-time silent background install so the neural option appears on next picker refresh.
  if (!_edgeInstallKicked) {
    _edgeInstallKicked = true;
    for (const pip of ["pip3", "pip"]) {
      try {
        const p = spawn(pip, ["install", "--user", "--quiet", "edge-tts"], {
          detached: true,
          stdio: "ignore",
          windowsHide: true,
        });
        // W69: detached+unref does NOT suppress 'error' — a missing pip still
        // emits ENOENT asynchronously and would crash the main process.
        p.on("error", () => {
          /* best-effort install; absence of pip is expected */
        });
        p.unref();
        break;
      } catch (e) {
        _warnTts("edge_install_" + pip, "edge_install_" + pip + ": " + _ttsDetail(e && e.message));
      }
    }
  }
  _edgePyCache = null; // unavailable THIS check — re-probed next call (install may land)
  return null;
}
// Synthesize via `python -m edge_tts`. Returns {success, audio(mp3 b64), engine} or null.
function _speakEdgeNeural(text, edgeVoice, speed) {
  const py = _edgePython();
  if (!py) return null;
  const mp3Path = _tmpPath(os.tmpdir(), "edge", "mp3");
  const args = ["-m", "edge_tts", "--voice", edgeVoice, "--text", text, "--write-media", mp3Path];
  if (speed && speed !== 1.0) {
    const pct = Math.round((speed - 1) * 100);
    args.push("--rate", `${pct >= 0 ? "+" : ""}${pct}%`);
  }
  try {
    execFileSync(py, args, { timeout: 20000, stdio: "ignore", windowsHide: true });
    if (!fs.existsSync(mp3Path) || fs.statSync(mp3Path).size < 500) return null;
    const audio = _mp3ToB64(mp3Path); // read BEFORE unlink — 2026-09-17 bug deleted file first → audio:null
    _unlinkQuiet(mp3Path, "mp3");
    return { success: true, audio, platform: process.platform, engine: "edge-neural", voice: edgeVoice };
  } catch (_) {
    _unlinkQuiet(mp3Path, "mp3");
    return null;
  }
}

// Single owner for the "no OS voice" escape hatch. Both branches used to carry
// their own copy, so a change to one left the other silently behind.
function _edgeFallbackFor(text, lang, speed) {
  const v = _edgeVoiceForLang(lang);
  return v ? _speakEdgeNeural(text, v, speed) : null;
}

function _noEngineResult() {
  return { success: false, error: "tts_failed", message: "No TTS engine available for this voice" };
}

// ── macOS native `say` arm of tts:native-speak (behaviour-identical) ──
// Extracted 2026-11-16 (debt beat): the handler mixed picker-downgrade,
// auto-rescue, espeak-map, macOS and Windows routing in one 38-complexity
// body. This arm owns the say → ffmpeg → wav pipeline (Edge fallback on
// failure) and always returns either the success object or a fallback.
function _nativeDarwinSpeak(text, voice, speed, lang, tmpDir, wavPath) {
  const aiffPath = _tmpPath(tmpDir, "native", "aiff");
  const args = ["-v", voice];
  if (speed) args.push("-r", String(Math.round(180 * speed)));
  args.push("-o", aiffPath, text);
  let _sayOk = true;
  try {
    execFileSync("say", args, { timeout: 15000, stdio: "ignore", windowsHide: true });
  } catch (_e) {
    console.warn(
      "[TTS] macOS 'say' failed (voice=" + voice + ") — falling back to Edge neural:",
      _e && _e.message,
    );
    _sayOk = false;
  }
  if (_sayOk) {
    // ffmpeg resolution owned by src/ipc/ffmpeg-resolver.js — one tier list
    // (bundled → opt-in/user → system → PATH) plus a real -version health
    // probe and back-off. This copy only existsSync()'d four fixed paths and
    // shelled `which`, so a dead Homebrew binary (dyld abort) looked healthy.
    const ffmpeg = require("../ipc/ffmpeg-resolver").resolveFfmpeg();
    if (ffmpeg) {
      execFileSync(ffmpeg, ["-y", "-i", aiffPath, "-ar", "22050", "-ac", "1", "-c:a", "pcm_s16le", wavPath], {
        timeout: 10000,
        stdio: "ignore",
        windowsHide: true,
      });
      _unlinkQuiet(aiffPath, "aiff");
      return { success: true, audio: _wavToAudio64(wavPath), platform: "darwin", engine: "say" };
    }
  }
  return _edgeFallbackFor(text, lang, speed) || _noEngineResult();
}

_safeHandle("tts:native-speak", async (_event, { text, voice, speed, lang }) => {
  if (!text?.trim()) return { success: false, error: "no_text" };
  const tmpDir = os.tmpdir();
  const wavPath = _tmpPath(tmpDir, "native", "wav");

  // ── P2 (2026-09-23, Boss): Cantonese voice options on BOTH platforms ──
  // Sinji stays the REAL voice when explicitly selected — no silent Edge hijack.
  //   • voice = "edge::<id>" → explicit Edge neural (picker option)
  //   • Cantonese + no explicit voice → auto-rescue neural first
  //   • explicit OS voice (Sinji etc.) → legacy routes, untouched
  const _isCantoneseLang = /zh[-_]hk|yue/i.test(lang || "");
  const _edgeVoiceMatch = /^edge::(.+)$/.exec(voice || "");

  // 1) Explicit Edge neural voice selected in picker (edge::zh-HK-HiuMaanNeural …)
  if (_edgeVoiceMatch) {
    const r = _speakEdgeNeural(text, _edgeVoiceMatch[1], speed);
    if (r) return r;
    // edge missing → graceful downgrade to OS Cantonese voice (Sinji on macOS)
    if (process.platform === "darwin") voice = "Sinji";
    else voice = undefined; // Windows SAPI default
  }

  // 2) Auto-rescue: Cantonese + NO explicit voice (or espeak fallback) → prefer neural.
  //    Explicit OS voice (Sinji etc.) is NEVER hijacked.
  if (_isCantoneseLang && (!voice || voice === "espeak-auto")) {
    const r = _speakEdgeNeural(text, _EDGE_YUE_VOICES[0], speed);
    if (r) return r;
  }

  try {
    // ── Legacy "espeak-auto" / "espeak::auto" → Edge neural by language ──
    // espeak-ng removed: no binary ever shipped → guaranteed silence.
    if (voice === "espeak-auto" || voice === "espeak::auto") {
      const _ev = _edgeVoiceForLang(lang);
      if (_ev) {
        const r = _speakEdgeNeural(text, _ev, speed);
        if (r) return r;
      }
    }
    if (process.platform === "darwin") {
      const _mac = _nativeDarwinSpeak(text, voice || "Sinji", speed, lang, tmpDir, wavPath);
      if (_mac) return _mac;
    } else if (process.platform === "win32") {
      // ── Windows: use PowerShell SAPI.SpVoice ──
      let _sapiOk = true;
      try {
        const _psq = _psqPS; // rule 2: single-quoted PS literals only
        const psScript = `
          Add-Type -AssemblyName System.Speech
          $synth = New-Object System.Speech.Synthesis.SpeechSynthesizer
          $synth.SelectVoice(${_psq(voice || "Microsoft Zira Desktop")})
          $synth.Rate = ${speed ? Math.round((speed - 1) * 2) : 0}
          $synth.SetOutputToWaveFile(${_psq(wavPath)})
          $synth.Speak(${_psq(text)})
          $synth.Dispose()
        `;
        execFileSync("powershell", ["-NoProfile", "-Command", psScript], {
          timeout: 15000,
          stdio: "ignore",
          windowsHide: true,
        });
      } catch (_e) {
        console.warn(
          "[TTS] Windows SAPI failed (voice=" +
            (voice || "Microsoft Zira Desktop") +
            ") — falling back to Edge neural:",
          _e && _e.message,
        );
        _sapiOk = false;
      }
      if (!_sapiOk) return _edgeFallbackFor(text, lang, speed) || _noEngineResult();
    } else {
      return { success: false, error: "unsupported_platform" };
    }
    const buf = fs.readFileSync(wavPath);
    _unlinkQuiet(wavPath, "wav");
    return { success: true, audio: Buffer.from(buf).toString("base64") };
  } catch (e) {
    return { success: false, error: e.message };
  }
});

// ── List Native Voices: macOS `say -v ?` or Windows SAPI ───────────────────
_safeHandle("tts:native-voices", async () => {
  try {
    if (process.platform === "darwin") {
      // ── macOS: parse `say -v ?` output ──
      const output = execSync("say -v '?'", { timeout: 5000, encoding: "utf-8", windowsHide: true });
      const voices = [];
      for (const line of output.split("\n")) {
        const m = line.match(/^(\S+)\s+(\S+)\s+#\s+(.+)$/);
        if (m && !_NOVELTY_VOICES.has(m[1])) {
          voices.push({ name: m[1], lang: m[2], sample: m[3].trim() });
        }
      }
      return { success: true, voices, platform: "darwin" };
    } else if (process.platform === "win32") {
      // ── Windows: enumerate SAPI voices via PowerShell ──
      // Rule 3 in action below: execFileSync is destructured before use. The PS
      // separator is a BACKTICK-n (backslash-n is literal in PS), and output is
      // forced to UTF-8 so non-ASCII voice descriptions survive.
      const psScript = `
        [Console]::OutputEncoding = [System.Text.Encoding]::UTF8
        Add-Type -AssemblyName System.Speech
        $synth = New-Object System.Speech.Synthesis.SpeechSynthesizer
        $voices = $synth.GetInstalledVoices()
        $results = @()
        foreach ($v in $voices) {
          $info = $v.VoiceInfo
          $culture = $info.Culture.Name -replace '_', '-'
          $results += "$($info.Name)|$culture|$($info.Description)"
        }
        $synth.Dispose()
        Write-Output $results
      `;
      const output = execFileSync("powershell", ["-NoProfile", "-Command", psScript], {
        timeout: 10000,
        encoding: "utf-8",
        windowsHide: true,
      });
      const voices = [];
      for (const line of output.trim().split("\n")) {
        const parts = line.split("|");
        if (parts.length >= 2) {
          voices.push({ name: parts[0], lang: parts[1], sample: parts[2] || "" });
        }
      }
      return { success: true, voices, platform: "win32" };
    }
    return { success: false, voices: [], platform: process.platform };
  } catch (e) {
    return { success: false, voices: [], error: e.message };
  }
});

// ── Enhanced-TTS provider calls: ONE owner for every remote engine ──
// Extracted 2026-11-16 (debt beat): the tts:enhanced-speak handler carried
// six near-identical provider branches inline (complexity 71 > 30 cap).
// Each branch below is byte-identical to its original; the handler now
// routes through this single owner. Returns the audio Buffer, or
// _PROVIDER_UNSUPPORTED when the provider name is not supported.
const _PROVIDER_UNSUPPORTED = Symbol("provider-unsupported");

// ── single owner: every cloud TTS provider's non-2xx branch (6 former copies) ──
// Envelope keys, key ORDER and the 100-char error-body bound are identical to the
// copies this replaces — only the provider label differed, so it became a param.
// A fresh object is built per call, so no caller can mutate another's envelope.
const _providerHttpError = async (res, provider) => {
  const errBody = await res.text().catch(() => "");
  return { success: false, error: "api_error", message: `${provider} error ${res.status}: ${errBody.slice(0, 100)}` };
};
// Extracted from tts:enhanced-speak (debt beat 2026-11-16): byte-identical branch,
// handler-local _model/_voice/_speed renamed to params, audioBuffer= becomes return.
async function _enhAudioElevenlabs({ text, resolvedKey, speed, voice, model }) {
  if (!resolvedKey) return { success: false, error: "no_api_key", message: "ElevenLabs API key required" };
  const voiceId = voice !== "default" ? voice : "21m00Tcm4TlvDq8ikWAM";
  // CRITICAL FIX: Validate model is an ElevenLabs model
  const _elevenModels = ["eleven_", "eleven-multilingual", "eleven-v3", "eleven_flash", "eleven_turbo"];
  const mdl = model && _elevenModels.some((k) => model.toLowerCase().includes(k)) ? model : "eleven_multilingual_v2";
  const res = await fetch(`https://api.elevenlabs.io/v1/text-to-speech/${voiceId}`, {
    method: "POST",
    headers: { Accept: "audio/mpeg", "Content-Type": "application/json", "xi-api-key": resolvedKey },
    body: JSON.stringify({
      text: text.slice(0, 5000),
      model_id: mdl,
      voice_settings: { stability: 0.5, similarity_boost: 0.8, speed: speed },
    }),
    signal: AbortSignal.timeout(30000),
  });
  if (!res.ok) return _providerHttpError(res, "ElevenLabs");
  return Buffer.from(await res.arrayBuffer());
}

// Extracted from tts:enhanced-speak (debt beat 2026-11-16): byte-identical branch,
// handler-local _model/_voice/_speed renamed to params, audioBuffer= becomes return.
async function _enhAudioOpenai({ text, resolvedKey, speed, voice, model }) {
  if (!resolvedKey) return { success: false, error: "no_api_key", message: "OpenAI API key required" };
  // CRITICAL FIX: Validate model is a TTS model, not a chat model
  const _openaiTtsModels = ["tts-1", "gpt-4o-mini-tts", "tts-1-hd"];
  const mdl = model && _openaiTtsModels.some((k) => model.toLowerCase().includes(k)) ? model : "gpt-4o-mini-tts";
  const ttsVoice = voice !== "default" ? voice : "alloy";
  const res = await _postJson("https://api.openai.com/v1/audio/speech", resolvedKey, {
    model: mdl,
    input: text.slice(0, 4096),
    voice: ttsVoice,
    speed: speed,
    response_format: "wav",
  });
  if (!res.ok) return _providerHttpError(res, "OpenAI");
  return Buffer.from(await res.arrayBuffer());
}

// Extracted from tts:enhanced-speak (debt beat 2026-11-16): byte-identical branch,
// handler-local _model/_voice/_speed renamed to params, audioBuffer= becomes return.
async function _enhAudioGoogle({ text, resolvedKey, speed, voice, model }) {
  if (!resolvedKey) return { success: false, error: "no_api_key", message: "Google API key required" };
  // CRITICAL FIX: Validate model is a Google TTS model
  const _googleTtsModels = [
    "tts",
    "gemini-3.1-flash-tts-preview",
    "gemini-2.5-pro-preview-tts",
    "gemini-2.5-flash-preview-tts",
  ];
  const mdl =
    model && _googleTtsModels.some((k) => model.toLowerCase().includes(k)) ? model : "gemini-2.5-flash-preview-tts";
  const res = await fetch(
    `https://generativelanguage.googleapis.com/v1beta/models/${mdl}:generateContent?key=${resolvedKey}`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        contents: [{ parts: [{ text: text.slice(0, 4000) }] }],
        generationConfig: {
          responseModalities: ["AUDIO"],
          speechConfig: {
            voiceConfig: { prebuiltVoiceConfig: { voiceName: voice !== "default" ? voice : "Aoede" } },
          },
        },
      }),
      signal: AbortSignal.timeout(30000),
    },
  );
  if (!res.ok) return _providerHttpError(res, "Google");
  const data = await res.json();
  const audioB64 = data?.candidates?.[0]?.content?.parts?.[0]?.inlineData?.data;
  if (!audioB64) return { success: false, error: "no_audio", message: "Google TTS returned no audio" };
  return Buffer.from(audioB64, "base64");
}

// Extracted from tts:enhanced-speak (debt beat 2026-11-16): byte-identical branch,
// handler-local _model/_voice/_speed renamed to params, audioBuffer= becomes return.
async function _enhAudioXai({ text, resolvedKey, speed, voice, model }) {
  if (!resolvedKey) return { success: false, error: "no_api_key", message: "xAI API key required" };
  const mdl = model || "grok-tts-1";
  const res = await _postJson("https://api.x.ai/v1/audio/speech", resolvedKey, {
    model: mdl,
    input: text.slice(0, 4096),
    voice: voice !== "default" ? voice : "default",
    speed: speed,
  });
  if (!res.ok) return _providerHttpError(res, "xAI");
  return Buffer.from(await res.arrayBuffer());
}

// Extracted from tts:enhanced-speak (debt beat 2026-11-16): byte-identical branch,
// handler-local _model/_voice/_speed renamed to params, audioBuffer= becomes return.
async function _enhAudioTogether({ text, resolvedKey, speed, voice, model }) {
  if (!resolvedKey) return { success: false, error: "no_api_key", message: "Together AI API key required" };
  const mdl = model || "cartesia/sonic-2";
  const res = await _postJson("https://api.together.xyz/v1/audio/speech", resolvedKey, {
    model: mdl,
    input: text.slice(0, 4096),
    voice: voice !== "default" ? voice : "default",
    speed: speed,
  });
  if (!res.ok) return _providerHttpError(res, "Together AI");
  return Buffer.from(await res.arrayBuffer());
}

// Extracted from tts:enhanced-speak (debt beat 2026-11-16): byte-identical branch,
// handler-local _model/_voice/_speed renamed to params, audioBuffer= becomes return.
async function _enhAudioMinimax({ text, resolvedKey, speed, voice, model }) {
  if (!resolvedKey) return { success: false, error: "no_api_key", message: "MiniMax API key required" };
  // CRITICAL FIX: Validate model is a MiniMax TTS model
  const _minimaxModels = ["speech-", "speech-01", "speech-02"];
  const mdl = model && _minimaxModels.some((k) => model.toLowerCase().includes(k)) ? model : "speech-02-hd";
  const res = await _postJson("https://api.minimax.chat/v1/t2a_v2", resolvedKey, {
    model: mdl,
    text: text.slice(0, 5000),
    stream: false,
    voice_setting: { voice_id: voice !== "default" ? voice : "male-qn-qingse", speed: speed },
    audio_setting: { sample_rate: 32000, bitrate: 128000, format: "mp3", channel: 1 },
  });
  if (!res.ok) return _providerHttpError(res, "MiniMax");
  const data = await res.json();
  const audioB64 = data?.data?.audio;
  if (!audioB64) return { success: false, error: "no_audio", message: "MiniMax returned no audio" };
  return Buffer.from(audioB64, "base64");
}

// Dispatch: ONE owner for every enhanced provider call (was six inline branches, complexity 71).
const _ENHANCED_PROVIDERS = {
  elevenlabs: _enhAudioElevenlabs,
  openai: _enhAudioOpenai,
  google: _enhAudioGoogle,
  xai: _enhAudioXai,
  together: _enhAudioTogether,
  minimax: _enhAudioMinimax,
};
async function _enhancedProviderAudio(provider, opts) {
  const fn = _ENHANCED_PROVIDERS[provider];
  if (!fn) return _PROVIDER_UNSUPPORTED;
  return fn(opts);
}

_safeHandle("tts:enhanced-speak", async (_event, { text, voice, speed, provider, model, apiKey, lang }) => {
  if (!text?.trim()) return { success: false, error: "no_text" };
  if (!provider) return { success: false, error: "no_provider" };

  // Resolve API key: passed param → saved enhancement key → saved API tab key
  const config = _loadConfig();
  let resolvedKey = apiKey || "";

  if (!resolvedKey && config.apiKeys && Array.isArray(config.apiKeys)) {
    const savedKey = config.apiKeys.find((k) => k.provider === provider && k.key);
    if (savedKey) resolvedKey = savedKey.key;
  }
  if (!resolvedKey) {
    const enhancedTts = config.enhanced?.tts;
    if (enhancedTts?.apiKey) resolvedKey = enhancedTts.apiKey;
  }

  try {
    let audioBuffer = null;
    const _speed = speed || 1.0;
    const _voice = voice || "default";
    const _model = model || "";

    const _prov = await _enhancedProviderAudio(provider, {
      text,
      resolvedKey,
      speed: _speed,
      voice: _voice,
      model: _model,
    });
    if (_prov === _PROVIDER_UNSUPPORTED) {
      return { success: false, error: "unsupported_provider", message: `TTS provider '${provider}' not supported` };
    }
    audioBuffer = _prov;

    if (!audioBuffer || audioBuffer.length < 100) {
      return { success: false, error: "no_audio", message: "Provider returned empty audio" };
    }

    const isMp3 = provider === "elevenlabs" || provider === "minimax";
    const mimeType = isMp3 ? "audio/mpeg" : "audio/wav";
    const b64 = audioBuffer.toString("base64");
    return { success: true, audio: `data:${mimeType};base64,${b64}` };
  } catch (err) {
    return { success: false, error: "exception", message: err.message };
  }
});

function registerTTSHandlers({ loadConfig }) {
  _loadConfig = loadConfig;
}

function cleanupTTS() {
  // settle-once teardown: kill the worker AND remove its listeners + clear every
  // pending 30s timeout. Before this, cleanup only killed the child — the four
  // listeners stayed bound and pending timers kept the loop open past quit.
  _detachPyWorker({ kill: true, pendingError: "app_shutdown" });
}

module.exports = {
  registerTTSHandlers,
  cleanupTTS,
  // Test seam (W1110). The PyWorker lifecycle in this module is not reachable
  // from any IPC handler here (the wired `_pyWorkerCall` is audio-workers'), so
  // its settle-once invariants cannot be pinned without a seam and would silently
  // rot. Read-only state accessor, no mutation surface.
  __test__: {
    _startPyWorker,
    _pyWorkerCall,
    _detachPyWorker,
    state: () => ({
      worker: _pyW,
      ready: _pyWReady,
      queue: _pyWQueue.length,
      pending: Object.keys(_pyWPending).length,
      handlers: _pyWWiring ? _pyWWiring.handlers.length : 0,
    }),
  },
};
