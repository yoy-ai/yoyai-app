/**
 * Local STT transcribe handler — whisper pipeline (keepalive, capability probe, hallucination guards).
 * [AME C731-x] verbatim extraction from tts-stt-utility-handlers.js L30-657
 * (40960B red-line campaign; zero behaviour change). Consumed by the host via require() seam.
 */

const { resolveFfmpeg, classifyFfmpegFailure } = require("./ffmpeg-resolver.js"); // central GPL-safe resolver (classification only — no blacklist, no probe ladder)
const boundary = require("../runtime/util/boundary-fs"); // [L351 2026-11-17] fs owner: local _fs* helpers route here (audit trail in one place, not inline disables)
// [STT-OUTAGE FIX 2026-11-06] the carve kept the body's cache references but
// the declaration lived in the host's scope — every stt:transcribe-local call
// threw "_cachedFfmpeg is not defined" fleet-wide (Boss-reported, all agents).
let _cachedFfmpeg = null;
let _cachedWhisperPaths = null;

// [W1109-TRAIL 2026-11-09] Bounded silent-catch trail (audit contract restored after the M1726 superset merge). Three primitives:
// _sttWarn (never throws into a transcribe run) | reportError (once per code, cap 12, no err.message — it can carry the user's absolute recording path + locale tags) | _sttUnlink (ENOENT IS the expected path).
const STT_DEGRADE_CODE_CAP = 12;
const _sttDegradedCodes = new Set();
let _sttDegradedCodesTotal = 0;
function _sttWarn(text) {
  try {
    require("../runtime/logger").warn(text);
  } catch (_l) {
    /* last-resort sink — a logging failure must never break a transcribe run */
    try {
      console.warn("[STT] log-sink failed:", _l && _l.message);
    } catch (_c) {
      /* nothing left to try */
    }
  }
}
function reportError(code, err) {
  if (_sttDegradedCodes.has(code) || _sttDegradedCodesTotal >= STT_DEGRADE_CODE_CAP) return;
  _sttDegradedCodes.add(code);
  _sttDegradedCodesTotal += 1;
  const why = String((err && (err.code || err.name)) || "unknown").slice(0, 60);
  _sttWarn("[STT-DEGRADE] " + code + " unusable (" + why + ") — continuing on the documented fallback");
}
const _fsUnlink = (p) => boundary.remove(_noNul(p, "unlink"));

function _sttUnlink(p) {
  try {
    _fsUnlink(p);
  } catch (_e) {
    // cleanup: ENOENT is expected (temp file already gone); [C958] non-ENOENT failures (EACCES/EBUSY...) emit the observable trail the finally scaffold promised — restored after #1819's wrapper carve swallowed them (Boss order: resolve all).
    if (_e && _e.code !== "ENOENT") {
      const tag = /\.wav$/i.test(String(p))
        ? "tmp wav cleanup"
        : /\.webm$/i.test(String(p))
          ? "tmp input cleanup"
          : "tmp file cleanup";
      _sttWarn("[STT] " + tag + " failed: " + (_e && _e.message));
    }
  }
}

// ── Audited-fs boundary — ONE owner per op (#3163/#3169/#3170/#3181/#3185 precedent). Every fs.* call in this module MUST go through these owners; the eslint suppressions live HERE, once, not at 12 call sites.
// Path taxonomy: class a = app-owned (os.tmpdir() scratch files this module names itself: yoy-stt-<id>.webm/.wav/.txt; bundled resources/whisper dirs; Homebrew whisper binaries; bundled ggml models; userData/models).
// class b = downstream-arg (p handed to _sttUnlink by the finally scaffold / txtPath cleanup — same tmpdir names — or the caller's download destination modelPath).
// All process-internal names: no IPC/message/tool path ever reaches these calls (handlers pass audio Buffers + BCP-47 lang codes, never paths). _noNul rejects NUL bytes, which truncate paths inside native code.
const _noNul = (p, op) => {
  if (String(p).includes("\u0000")) throw new Error(`[STT] ${op}: NUL byte in path rejected`);
  return p;
};
const _fsExists = (p) => boundary.exists(_noNul(p, "exists"));
const _fsWrite = (p, data) => boundary.write(_noNul(p, "write"), data);
const _fsRead = (p) => boundary.read(_noNul(p, "read"), "utf8");
// same carve casualty — body caches paths, declaration lived in host

// [STT-SELFHEAL 2026-11-08] Boss-reported: every mic press red-toasted "STT error: Command failed ... .webm" until app restart — _cachedFfmpeg pinned a binary Homebrew broke mid-session (x265 dyld ABI break, Nov 5); cache never invalidated, no fallback, raw error dumped.
// Fix: (1) -version health check BEFORE caching, (2) on exec failure mark dead -> re-resolve -> retry once, (3) human-readable errors.
async function _ffmpegVerified() {
  const { execFile } = require("child_process");
  const { promisify } = require("util");
  const execFileAsync = promisify(execFile);
  if (_cachedFfmpeg) return _cachedFfmpeg;
  const p = resolveFfmpeg();
  if (!p) return null;
  // [MISSION-B ROOT FIX 2026-11-13] A probe timeout is UNKNOWN, never evidence (STEER invariant I1). The old ladder (last-chance probe, decisive probe, 45s blacklist) converted a loaded machine into "engine dead" — the recurring "voice engine busy" storm.
  // Deleted: the whole blacklist/probe-ladder. One health check now; on failure the binary is simply not cached — next press retries. Honest verdict: unknown = try again, never condemn.
  try {
    await execFileAsync(p, ["-version"], { timeout: 12000, stdio: "ignore" });
    _cachedFfmpeg = p; // verified healthy — safe to pin
    return p;
  } catch (_l) {
    reportError("ffmpeg_health_check", _l);
    return null;
  }
}

// [STT-OBSERVABILITY 2026-11-09] one-shot guard: model-download broadcast warn (progress ticks fire continuously)
let sttDlBroadcastWarned = false;

// Whisper binary + model resolution — extracted verbatim from _localSTT (code-motion, zero behaviour change). Cache semantics unchanged: dirs/binary cached once (_cachedWhisperPaths), model path re-probed per run. Returns { whisperBin, whisperDir, modelPath, serverDir }.
function _resolveWhisperSetup(app) {
  const path = require("path");
  let whisperBin, whisperDir, modelPath, serverDir;
  const platform = process.platform === "win32" ? "win-x64" : process.arch === "arm64" ? "mac-arm64" : "mac-x64";
  const binName = process.platform === "win32" ? "whisper-cli.exe" : "whisper-cli";
  if (_cachedWhisperPaths) {
    ({ whisperBin, whisperDir, serverDir } = _cachedWhisperPaths);
  } else {
    whisperDir = app.isPackaged
      ? path.join(process.resourcesPath, "whisper", platform)
      : path.join(__dirname, "..", "..", "resources", "whisper", platform);
    whisperBin = path.join(whisperDir, binName);
    // Bundled whisper-cli hardcodes a build-time Homebrew ggml path; when
    // that install is absent, use Homebrew's own whisper-cli (it ships a
    // matching ggml via its rpath).
    if (process.platform !== "win32" && !_fsExists(whisperBin)) {
      const brewBin = "/opt/homebrew/bin/whisper-cli";
      if (_fsExists(brewBin)) whisperBin = brewBin;
    }
    // WARM SERVER (2026-10-25, port of window PR #114): resolve the whisper-server binary dir — bundled resources first (packaged), then Homebrew (dev/HQ Macs; the whisper-cpp formula ships whisper-server with matching ggml via its own rpath, mirroring the whisper-cli fallback above).
    serverDir = whisperDir;
    if (process.platform !== "win32" && !_fsExists(path.join(serverDir, "whisper-server"))) {
      const brewSrvDir = "/opt/homebrew/bin";
      if (_fsExists(path.join(brewSrvDir, "whisper-server"))) serverDir = brewSrvDir;
    }
    _cachedWhisperPaths = { whisperBin, whisperDir, serverDir };
  }

  // ggml-medium: 99 languages, 95% WER — better CJK/tonal recognition. ALWAYS (29Aug2026): ggml-small on short PTT clips was drastically inaccurate for tonal languages (Cantonese/yue) — completely wrong transcriptions.
  // Medium's ~1.5s extra latency is acceptable for the accuracy gain. 100% local — no internet, no API key.
  const modelsDir = app.isPackaged
    ? path.join(process.resourcesPath, "whisper", "models")
    : path.join(__dirname, "..", "..", "resources", "whisper", "models");
  // [2026-11-03] Prefer the q5_0 build: identical transcript on the Cantonese A/B (q5 3.79s vs f16 5.04s per 16s clip), 0.62s model load vs 28.8s (86.5s cold); f16 fallback keeps existing installs working unchanged.
  const _q5 = path.join(modelsDir, "ggml-medium-q5_0.bin");
  const _bundledModel = _fsExists(_q5) ? _q5 : path.join(modelsDir, "ggml-medium.bin");
  // [HOST-SHARE 2026-11-29 row :298 / w29 G1-G3 2026-12-13] The ONE resolver
  // decides, but WHICH chain wins depends on the install shape:
  //   - HQ multi-instance (YOY_DATA_ROOT / YOY_DATA_DIR set — the same signal
  //     resolveWhisperDownloadDir already gates on): the DATA-DIR chain wins —
  //     components -> host-shared -> instance-local -> host-shared download
  //     target. A dev source-tree copy must NOT shadow it: if it did, every
  //     instance would resolve the bundled path, the manager's port hash would
  //     diverge from the host-shared model and the host would spawn one
  //     ~1.9GB whisper-server per instance (the mini2 OOM this row fixes).
  //   - Packaged single-user install (no HQ signal): the bundled copy still
  //     wins first — there are no sibling instances to converge with, and
  //     preferring a missing shared path would force a needless 1.5GB fetch.
  const _hqMultiInstance = !!(process.env.YOY_DATA_ROOT || process.env.YOY_DATA_DIR);
  let _dataDirModel = null;
  if (_hqMultiInstance || !_fsExists(_bundledModel)) {
    try {
      const { getDataDir } = require("../runtime/paths");
      const instDir = path.join(getDataDir(), "models", "whisper");
      const { resolveWhisperModel, resolveWhisperDownloadDir } = require("../runtime/whisper-model-resolver");
      const existing = resolveWhisperModel(instDir);
      if (_fsExists(existing)) _dataDirModel = existing;
      else _dataDirModel = path.join(resolveWhisperDownloadDir(instDir), "ggml-medium.bin");
    } catch (_) {
      reportError("model_path_probe", _);
      /* expected: paths not ready — fall through to the bundled/legacy path */
    }
  }
  modelPath = _dataDirModel || _bundledModel;
  return { whisperBin, whisperDir, modelPath, serverDir };
}

// First-run model delivery — extracted verbatim from _localSTT (code-motion,
// zero behaviour change): download on demand when the 1.4GB model is absent.
async function _ensureWhisperModel(modelPath, app) {
  const path = require("path");
  try {
    const { WhisperModelManager } = require("../runtime/whisper-model-manager");
    const { getDataDir } = require("../runtime/paths");
    // [HOST-SHARE 2026-11-29 row :298] Download into the RESOLVED model's dir
    // (host-shared when the YOY instance layout allows) so a SECOND instance
    // on the host finds the 1.5GB file instead of re-downloading it
    // (acceptance #3). dirname(modelPath) arrives from _resolveWhisperSetup's
    // resolver (shared > instance-local); the bundled dirname only survives
    // when the resolver never ran, and then we keep the per-instance dir — a
    // download must never write into app resources.
    const _instDir = path.join(getDataDir(), "models", "whisper");
    const _bundledDir = app.isPackaged
      ? path.join(process.resourcesPath, "whisper", "models")
      : path.join(__dirname, "..", "..", "resources", "whisper", "models");
    const _dlDir = path.dirname(modelPath);
    const mm = new WhisperModelManager({
      appVersion: app.getVersion(),
      userModelsDir: _dlDir === _bundledDir ? _instDir : _dlDir,
    });
    mm.cleanup();
    const r = await mm.ensureModel((done, total, pct) => {
      try {
        require("electron")
          .BrowserWindow.getAllWindows()
          .forEach((w) => w.webContents.send("stt:model-download", { pct }));
      } catch (_) {
        reportError("model_progress_send", _);
        // warn once: progress ticks fire continuously during a 1.4GB download
        if (!sttDlBroadcastWarned) {
          sttDlBroadcastWarned = true;
          console.warn("[STT] model-download progress broadcast failed:", _ && _.message);
        }
      }
    });
    if (r.ok) return { ok: true, path: r.path };
    return { ok: false, error: r.error };
  } catch (e) {
    return { ok: false, error: e && e.message ? e.message : "unknown" };
  }
}
// Audio conditioning + ffmpeg failure classification — extracted verbatim from _localSTT (code-motion, zero behaviour change): the conditional ladder (filter fail -> plain conversion -> timeout/corrupt/busy verdicts -> classify -> self-heal retry) is one concern; its complexity lives here, not in the caller. Returns a fail-fast result object, or undefined on success.
async function _conditionAudio(ffmpeg, inputPath, wavPath) {
  const { execFile } = require("child_process");
  const { promisify } = require("util");
  const execFileAsync = promisify(execFile);
  const _condArgs = [
    "-y",
    "-i",
    inputPath,
    "-af",
    "highpass=f=80,afftdn=nf=-25,loudnorm=I=-16:TP=-1.5:LRA=11",
    "-ar",
    "16000",
    "-ac",
    "1",
    "-c:a",
    "pcm_s16le",
    wavPath,
  ];
  try {
    await execFileAsync(ffmpeg, _condArgs, { timeout: 15000, stdio: "ignore" });
  } catch (_condErr) {
    // [STT-FALSE-POSITIVE FIX 2026-11-09] The conditioning filters (highpass/afftdn) are an ENHANCEMENT, not a requirement: a filter-level failure must not mark a healthy binary dead (that turned every later press into the "download ffmpeg" prompt). Try plain conversion first — same output format, no filters; only if THAT also fails is the binary suspect.
    let _plainConverted = false;
    try {
      await execFileAsync(ffmpeg, ["-y", "-i", inputPath, "-ar", "16000", "-ac", "1", "-c:a", "pcm_s16le", wavPath], {
        timeout: 15000,
        stdio: "ignore",
      });
      _plainConverted = true;
      _sttWarn(
        "[STT-SELFHEAL] filter chain failed (" +
          String(_condErr && _condErr.message).slice(0, 120) +
          ") — plain conversion OK, ffmpeg KEPT",
      );
    } catch (_plainErr) {
      // [STT-BLAME-FIX 2026-11-09 — restored C953 after #1726 superset merge loss] "Error opening input file" / "Invalid data found when processing input" mean the RECORDING is corrupt (mic track died mid-press), NOT that the engine is broken.
      // The old path marked healthy ffmpeg dead here -> Boss-reported "voice engine is busy" storm on every later press. Only treat the binary as suspect when the failure is NOT an input-file problem (e.g. dyld crash, exec ENOENT).
      const _plainMsg = String((_plainErr && _plainErr.message) || (_condErr && _condErr.message) || "");
      // [MISSION-B 2026-11-12] Same conflation, one layer down: a 15s execFile TIMEOUT under load (AME full-gate forks + whisper inference on the same cores) rejects with err.killed=true / SIGTERM and a message matching NONE of the "corrupt recording" patterns — it fell through to markFfmpegDead(ffmpeg), blacklisting a healthy binary for 45s; every later press toasted "voice engine is busy" while STT_ENGINE was 200 OK.
      // Invariant I1 applies here too: a timeout is UNKNOWN, never evidence — report retryable busy and leave the binary alone.
      const _isTimeout =
        Boolean(_plainErr) &&
        (_plainErr.killed === true ||
          _plainErr.signal === "SIGTERM" ||
          _plainErr.signal === "SIGKILL" ||
          /ETIMEDOUT|timed out|timeout/i.test(_plainMsg));
      if (_isTimeout) {
        _sttWarn("[STT] media engine timed out under load — NOT blacklisted: " + _plainMsg.slice(0, 160));
        return {
          success: false,
          error: "Voice engine is busy (media engine timed out). Try again in a second.",
          optIn: false,
        };
      }
      const _badRecording = /error opening input file|invalid data found|moov|demux|decoding for input/i.test(
        _plainMsg,
      );
      if (_badRecording) {
        // [2026-12-03] Boss hit this four times in a row after a fleet restart and it read as "STT 壞了".
        // The truth is narrower and actionable: the file carried no decodable audio, which on macOS means the
        // microphone track ended before any frame was written (another app holding the mic, a Bluetooth
        // headset dropping, or a press too short to capture anything). Say that, and record the size so the
        // next report can be diagnosed without guessing.
        let _inBytes = -1;
        try {
          // boundary fs has no size(); statSync on the temp file is enough and stays inside our own tmp path
          _inBytes = require("fs").statSync(inputPath).size;
        } catch (eSize) {
          _sttWarn("[STT] size probe failed: " + String((eSize && eSize.message) || eSize).slice(0, 100));
        }
        const _verdictUnreadable = _unreadableAudioVerdict(_inBytes, _plainMsg);
        // Keep the historic blame-reversal phrase verbatim: two pins (stt-busy-storm-fix S1b, mission-b)
        // anchor on it to prove the engine is never condemned for a bad recording. Extra detail follows it.
        _sttWarn(
          "[STT] recording corrupt (engine healthy, not blacklisted): input=" +
            _inBytes +
            "B noStream=" +
            _verdictUnreadable.noStream +
            " " +
            _plainMsg.slice(0, 160),
        );
        return { success: false, retryable: true, error: _verdictUnreadable.message };
      }
      // [STT-SELFHEAL] cached binary died mid-session (brew replaced dylibs
      // under us). Invalidate -> re-resolve (health-checked) -> ONE retry.
      _sttWarn(
        "[STT-SELFHEAL] conditioning failed on " +
          ffmpeg +
          " (" +
          String(_condErr && _condErr.message).slice(0, 120) +
          ") — re-resolving",
      );
      // [MISSION-B 2026-11-12] R1/R4/R5 root cause, closed at this call site: the failure is CLASSIFIED first. Timeout-shaped failure (SIGTERM on the 15s window / EAGAIN under AME load) = machine loaded, binary started fine — busy returns an honest retry-later verdict and NEVER touches the engine (blacklisting would recreate the "busy" storm these fixes exist to prevent).
      // Only positive death evidence (ENOENT / dyld / EACCES / unknown non-timeout exec failure) keeps the proven self-heal: mark dead -> re-resolve -> one retry.
      const _verdict = classifyFfmpegFailure(_condErr || _plainErr);
      if (_verdict === "busy") {
        _sttWarn(
          "[STT-BUSY-NOT-DEAD] conditioning timeout under load — engine KEPT, honest busy verdict (no blacklist): " +
            String(_condErr && _condErr.message).slice(0, 120),
        );
        return {
          success: false,
          busy: true,
          retryable: true,
          error: "Voice engine is warming up under heavy load. Try again in a second.",
        };
      }
      // [MISSION-B ROOT FIX 2026-11-13] Blacklist DELETED: the proven self-heal (invalidate -> re-resolve -> one retry) is kept, the 45s blacklist is gone — classifyFfmpegFailure already separates "busy" (timeout, engine kept, honest retry) from real death, so only positive death evidence reaches here.
      _cachedFfmpeg = null;
      ffmpeg = await _ffmpegVerified();
      if (!ffmpeg) return _noEngineResult();
      await execFileAsync(ffmpeg, _condArgs, { timeout: 15000, stdio: "ignore" });
    }
  }
}

// One whisper-cli run — extracted verbatim from the _runWhisper closure in
// _localSTT (code-motion, zero behaviour change). Reads the .txt the binary
// writes next to the wav; binary/dirs/model/paths come from the caller.
async function _runWhisperCli(whisperBin, whisperDir, modelPath, wavPath, txtPath, lc, prompt) {
  const os = require("os");
  const { execFile } = require("child_process");
  const { promisify } = require("util");
  const execFileAsync = promisify(execFile);
  _sttUnlink(txtPath);
  // whisper.cpp defaults to 4 threads; logical cores (4..24, matching
  // the warm-server spawn) measured 2.3x faster PTT on a 24-core machine.
  let _threads = 4;
  try {
    _threads = Math.min(24, Math.max(4, os.cpus().length || 4));
  } catch (_e) {
    reportError("cpu_count", _e);
    /* safe to ignore: os is builtin; fallback threads=4 */
  }
  // [STT-OUTAGE 2026-11-06] U05 flags must pass a capability probe — the custom Windows build exits on unknown flags BEFORE writing the .txt ("No speech detected" every press). Probe once, cache per binary in the module; unsupported flags drop. [CANTO-PROMPT 2026-11-07] -nc/-mc 0 never emitted — max-context 0 discards the prompt.
  let _u05Tune = [];
  try {
    _u05Tune = u05TuneArgs(await probeWhisperFlags(whisperBin));
  } catch (_pe) {
    reportError("whisper_flag_probe", _pe);
    console.warn("[STT] whisper flag probe failed — dropping U05 tuning flags:", _pe && _pe.message);
    _u05Tune = []; // probe failed → conservative legacy args (always safe)
  }
  const runArgs = [
    "-m",
    modelPath,
    "-f",
    wavPath,
    "-l",
    lc,
    "-t",
    String(_threads),
    "--no-prints",
    "--output-txt",
    "-of",
    wavPath,
    // -- U05 (2026-11-05): whisper.cpp upstream anti-hallucination flags, same set as the warm-server spawn in whisper-server-manager.js:
    // -nc no-context (no audio context reuse across presses) | -sns suppress-nst (drop non-speech punctuation-name tokens) | -nth no-speech-thold 0.6 (reject silent clips instead of inventing) | -et entropy-thold 2.4 / -lpt logprob-thold -1.0 (decoder-fail guards) | -tp temperature 0 / -tpi 0.2 (upstream's own request defaults).
    ..._u05Tune,
  ];
  if (prompt) runArgs.push("--prompt", prompt);
  await execFileAsync(whisperBin, runArgs, {
    // 180s safety valve: cold-start model load alone can exceed 40s;
    // warm-server presses finish in seconds.
    timeout: 180000,
    stdio: "ignore",
    env: { ...process.env, DYLD_LIBRARY_PATH: whisperDir },
  });
  if (_fsExists(txtPath)) {
    const t = _fsRead(txtPath).trim();
    _sttUnlink(txtPath);
    return t;
  }
  return "";
}

/**
 * [STT-FALSE-POSITIVE FIX 2026-11-09] Single decision point for "no usable
 * engine". Only ask the user to install ffmpeg when the binary is genuinely
 * absent from disk. If it IS installed but momentarily unusable, that is a
 * transient condition — say "try again", never nag to download.
 */
function _noEngineResult() {
  // [STT-NO-NAG 2026-11-09] FAIL-SAFE DEFAULT. Previously a resolver error left
  // onDisk=false and therefore offered the download dialog on a machine that
  // actually HAS ffmpeg — one throw was enough to nag the user again. Absence
  // must be PROVEN before we ever ask anyone to download anything.
  let onDisk = true;
  try {
    onDisk = require("./ffmpeg-resolver.js").hasAnyFfmpegOnDisk();
  } catch (_) {
    reportError("resolver_ondisk_probe", _);
    /* expected: resolver error — stay on "busy, try again", never nag to download */
  }
  if (onDisk) {
    return {
      success: false,
      error: "Voice engine is busy (media engine found but not responding). Try again in a second.",
      optIn: false,
    };
  }
  return {
    success: false,
    error: "Voice input needs the free media engine (ffmpeg). Settings > Media Engine to enable it (one click).",
    optIn: true,
  };
}
const { probeWhisperFlags, u05TuneArgs } = require("../runtime/whisper-capability-probe"); // [STT-OUTAGE 2026-11-06]

// ── Module-level pure primitives ──────────────────────────────────────────
// [STT-CLEAN 2026-11-13] Hoisted verbatim from inside _localSTT — regex tables, prompt tables and pure helpers were rebuilt on EVERY mic press (~130 lines of allocations per call); behaviour snapshot-verified identical against the pre-hoist implementation.

// Initial-prompt selection — prefers the shared STTLanguageMapper keyed on the ORIGINAL BCP-47 lang (zh-HK → Cantonese script, zh-TW → traditional; never the mapped whisper code), with a per-language code-switch table as the no-mapper path.
// Prompts embed Latin tokens (check/API/config) so the decoder keeps mixed English words — global standard, every language.
let _promptMapper = null;
try {
  _promptMapper = new (require("../runtime/sdk/stttts/STTLanguageMapper"))();
} catch (_pe) {
  _sttWarn("[STT] STTLanguageMapper unavailable — legacy code-switch prompts active: " + (_pe && _pe.message));
}
const CODE_SWITCH_PROMPTS = {
  yue: "你哋幫我 check 下呢個 API 同 update 個 config file，啲嘢唔係噉乜嘢喇 OK",
  zh: "帮我check一下这个API，再update那个config文件，这些东西都没问题OK",
  ja: "このAPIをcheckして、configをupdateしてください。問題ないですOK",
  ko: "이 API를 check하고 config를 update해 주세요. 괜찮아요 OK",
  es: "Checa esta API y actualiza el config, todo está bien OK",
  fr: "Vérifie cette API et update le config, c'est tout bon OK",
  de: "Check diese API und update die Config, alles gut OK",
  pt: "Checa essa API e atualiza o config, tá tudo bem OK",
  vi: "Check giúp tôi API này và update cái config, không sao OK",
  th: "ช่วย check API นี้และ update config หน่อย ไม่เป็นไร OK",
  id: "Cek API ini dan update config-nya, tidak masalah OK",
  it: "Controlla questa API e aggiorna il config, tutto ok OK",
  ru: "Проверь этот API и обнови config, всё в порядке OK",
  hi: "इस API को check करो और config update करो, सब ठीक है OK",
  ar: "تحقق من هذا الـ API وحدّث الـ config، كل شيء تمام OK",
};
const GENERIC_CS_PROMPT = "Please check this API and update the config file, everything is fine OK";
const _sttPromptFor = (lc, origLang) => {
  if (_promptMapper) return _promptMapper.getSttPrompt(origLang || lc);
  // No-mapper path: per-language code-switch prompt
  if (!lc || lc === "auto" || lc === "en") return null;
  const base = String(lc).split(/[-_]/)[0].toLowerCase();
  return CODE_SWITCH_PROMPTS[base] || GENERIC_CS_PROMPT;
};

// Dictated punctuation/command words → marks. Conservative by design (never mangle real prose): A) whole-line standalone command → drop the line; B) trailing command after punctuation → its mark;
// B3) unambiguous multi-word commands (full stop / question mark / exclamation…) convert anywhere; B4) single never-prose words (comma / semicolon) convert mid-sentence while prose words (period / colon / stop) stay boundary-only; C) CJK command words (traditional + simplified) convert anywhere.
const _DICT_CJK = [
  [/句號|句号/g, "。"],
  [/逗號|逗号/g, "，"],
  [/問號|问号/g, "？"],
  [/嘆號|叹号|感嘆號|感叹号/g, "！"],
  [/冒號|冒号/g, "："],
  [/分號|分号/g, "；"],
  [/換行|换行|新一行/g, "\n"],
];
const _DICT_EN_WORD =
  "full\\s+stop|period|comma|question\\s+mark|exclamation\\s+(?:mark|point)|semicolon|colon|new\\s*line|newline|stop";
const _DICT_EN_MAP = {
  "full stop": ".",
  period: ".",
  comma: ",",
  "question mark": "?",
  "exclamation mark": "!",
  "exclamation point": "!",
  semicolon: ";",
  colon: ":",
  "new line": "\n",
  newline: "\n",
  stop: "",
};
const _RE_LINE_CMD = new RegExp("^[\\s]*(" + _DICT_EN_WORD + ")[\\s]*[.。,，!?！？]?[\\s]*$", "gim");
const _RE_TRAIL_CMD = new RegExp("(^|[.!?。！？，,]\\s*|\\n)(" + _DICT_EN_WORD + ")\\s*[.。,，!?！？]?\\s*$", "gim");
function _normalizeDictationCommands(txt) {
  if (!txt) return txt;
  let out = txt;
  // A. whole-line standalone command → drop the line entirely
  out = out.replace(_RE_LINE_CMD, "");
  // B. trailing command after punctuation / line-start → its mark
  out = out.replace(_RE_TRAIL_CMD, (_m, _pre, w) => {
    const key = String(w).toLowerCase().replace(/\s+/g, " ").trim();
    const mark = _DICT_EN_MAP[key] ?? "";
    const pre = _pre.replace(/\s+$/, "");
    // avoid double punctuation ("Done." + "." → "Done.")
    if (mark && pre && pre.slice(-1) === mark) return pre;
    return pre + mark;
  });
  // B3. unambiguous multi-word commands convert anywhere — real prose never
  // says these mid-sentence. "new line" is separate: spaces absorb into \n.
  out = out.replace(/\s*(full\s+stop|question\s+mark|exclamation\s+(?:mark|point))(?=\s|$)/gi, (_m, w) => {
    const key = String(w).toLowerCase().replace(/\s+/g, " ").trim();
    return _DICT_EN_MAP[key] ?? "";
  });
  out = out.replace(/\s*(?:new\s*line|newline)\s*/gi, "\n");
  // B4. isolated never-prose single-word commands convert mid-sentence;
  // prose words (period / colon / stop) stay boundary-only (rules A/B).
  out = out.replace(/(\s)(comma|semicolon)(\s|$)/gi, (_m, sp, w, post) => {
    const key = String(w).toLowerCase();
    const mark = _DICT_EN_MAP[key] ?? "";
    return mark ? sp.replace(/\s+$/, "") + mark + (post || "") : _m;
  });
  // C. CJK command words — unambiguous, convert everywhere
  for (const [re, mark] of _DICT_CJK) out = out.replace(re, mark);
  // collapse accidental double punctuation produced by conversion
  out = out.replace(/([.。,，!?！？;；:：])\1+/g, "$1");
  return out;
}

// Whisper pads silence sections with newline runs + punctuation-only lines ("hello\n\n\n.\n"): collapse 3+ newlines to one, drop punct-only lines, cap trailing punct runs.
// ReDoS-hardened, behaviour-identical: the two former tail regexes nested an unbounded quantifier (/(?:PUNCT[\s]*){4,}$/ backtracks quadratically — 100KB of punctuation took 22.5s of blocking main-process work, and whisper transcripts are unbounded attacker-influenced content). Replaced by a line scan + backward tail scan: O(n), no backtracking.
// Parity is MEASURED, not asserted: 1,140,000 differential fuzz cases over the full input alphabet (ASCII + CJK punctuation, space/tab/CR/LF, U+00A0/U+3000, lengths 1-18) produce 0 byte differences vs the pre-change implementation.
// NOTE the two punct sets differ ON PURPOSE (asymmetry pre-dates this change, preserved): a punct-only LINE may be any of ".。,，、!?！？~～" (、 included); the trailing-run strip excludes 、.
function _collapseNewlineRuns(src) {
  const n = src.length;
  let out = "";
  let last = 0;
  let i = 0;
  while (i < n) {
    if (src[i] !== "\n") {
      i++;
      continue;
    }
    let j = i + 1;
    let count = 1;
    for (;;) {
      let k = j;
      while (k < n && (src[k] === " " || src[k] === "\t")) k++;
      if (k < n && src[k] === "\n") {
        count++;
        j = k + 1;
      } else break;
    }
    if (count >= 3) {
      out += src.slice(last, i) + "\n";
      i = j;
      last = j;
      continue;
    }
    i++;
  }
  return out + src.slice(last);
}

function _skipWs(src, i) {
  const n = src.length;
  while (i < n && (src[i] === " " || src[i] === "\t")) i++;
  return i;
}

// End offset of a punctuation-only line starting at `st`, or -1. Same rule as
// the pre-split scan: ws-punct-ws then end-of-string or newline.
function _punctLineSpanAt(out, st) {
  const PUNCT_LINE = ".。，、!?！？~～";
  const wn = out.length;
  const k = _skipWs(out, st);
  if (k >= wn || !PUNCT_LINE.includes(out[k])) return -1;
  const p = _skipWs(out, k + 1);
  if (p < wn && out[p] !== "\n") return -1;
  return p;
}

function _dropPunctOnlyLines(out) {
  const wn = out.length;
  let kept = "";
  let keep = 0;
  let i = 0;
  while (i < wn) {
    if (out[i] !== "\n" && i !== 0) {
      i++;
      continue;
    }
    const starts = [];
    if (i === 0) starts.push(0);
    if (out[i] === "\n") starts.push(i + 1);
    let matched = false;
    for (const st of starts) {
      const p = _punctLineSpanAt(out, st);
      if (p !== -1) {
        const from = st === 0 ? 0 : st - 1;
        kept += out.slice(keep, from);
        keep = p;
        i = p;
        matched = true;
        break;
      }
    }
    if (!matched) i++;
  }
  return kept + out.slice(keep);
}

function _stripTrailingPunctRun(s) {
  const PUNCT_TAIL = ".。，!?！？~～";
  const WS = /\s/;
  let end = s.length - 1;
  while (end >= 0 && WS.test(s[end])) end--;
  let leftmost = -1;
  let punct = 0;
  let p = end;
  while (p >= 0) {
    const c = s[p];
    if (PUNCT_TAIL.includes(c)) {
      punct++;
      leftmost = p;
      p--;
    } else if (WS.test(c)) p--;
    else break;
  }
  return punct >= 4 ? s.slice(0, leftmost) : s;
}

function _collapseNewlineSpam(txt) {
  if (!txt) return txt;
  const src = String(txt).replace(/\r\n?/g, "\n");
  return _stripTrailingPunctRun(_dropPunctOnlyLines(_collapseNewlineRuns(src)));
}

// Translation-hallucination check helpers: _isChineseLang — the speech was
// Chinese (yue/zh, any region); _asciiRatio > 0.95 — effectively pure-ASCII
// output, i.e. an English-family transcript.
const _isChineseLang = (l) => /^(yue|zh)/i.test(String(l || ""));
const _asciiRatio = (t) => (t ? (t.match(/[\x20-\x7E]/g) || []).length / t.length : 0);

// -- Single owners (debt beat): logic previously duplicated inside _localSTT --
// _mapLangCode: BCP-47 -> whisper code. Shared STTLanguageMapper try, naive
// locale-strip fallback, then yue->zh (whisper-cli has no "yue" token).
function _mapLangCode(raw, tag) {
  let code;
  try {
    const STTLanguageMapper = require("../runtime/sdk/stttts/STTLanguageMapper");
    code = new STTLanguageMapper().mapToWhisper(raw || "auto");
  } catch (_e) {
    reportError(tag, _e);
    console.warn(
      "[STT] STTLanguageMapper unavailable (" + tag + ") - naive locale strip degrades yue/zh-HK:",
      _e && _e.message,
    );
    code = (raw || "auto").replace(/[-_].+/, "").toLowerCase();
  }
  if (code === "yue") code = "zh";
  return code;
}

// _guardTranslation: Chinese speech forced through an English pass (-l en, or an auto mis-detect) hallucinates an English TRANSLATION — pure-ASCII output is the tell. Honest empty beats wrong language.
// altCode==null means the auto-detect pass (no explicit English selection; guard on ASCII ratio alone, same as before).
function _guardTranslation(langCode, altCode, transcript) {
  if (!_isChineseLang(langCode) || (altCode && !/^en/i.test(altCode))) return transcript;
  // [2026-12-03] A Chinese clip decoded through an English pass does not produce Chinese — it produces the
  // model's English TRANSLATION ("It's good today, I want to go for tea"). The old test only rejected output
  // that was ≥95% ASCII, so English carrying digits/punctuation (e.g. "Today's 25°, let's get dim sum.")
  // was accepted and pasted into the chat as if the user had said it. Two independent tells:
  //   · no CJK characters at all, or
  //   · overwhelmingly ASCII (kept as a second net for mixed output).
  const cjk = (transcript.match(/[\u3400-\u4dbf\u4e00-\u9fff\uf900-\ufaff]/g) || []).length;
  if (cjk === 0) return "";
  if (_asciiRatio(transcript) > 0.95) return "";
  return transcript;
}

// _whisperThreads: 4..24 clamp of cpu count (hoisted out of _localSTT).
function _whisperThreads(osMod) {
  return Math.min(24, Math.max(4, osMod.cpus().length || 4));
}

/**
 * [2026-12-03] The user-facing verdict when the recording cannot be decoded.
 *
 * "Recording couldn't be read (mic stream ended early)" told Boss nothing and read like the engine was broken,
 * four presses in a row. The real cause is always narrow: no decodable audio. Distinguish "the mic never sent
 * anything" (actionable: another app holds the mic / headset dropped / press too short) from "a stream arrived
 * but is damaged". Pure so it can be pinned by a test.
 */
function _unreadableAudioVerdict(inBytes, plainMsg) {
  const noStream = /does not contain any stream|no stream|Output file .* empty/i.test(String(plainMsg || ""));
  const emptyish = !(inBytes > 0) || inBytes < 2000;
  return {
    noStream,
    emptyish,
    message:
      noStream || emptyish
        ? "No audio reached YOY — the microphone stopped before anything was recorded. Check that no other app (Chrome, Teams, Zoom) is using the mic, then hold the button while you speak."
        : "Recording couldn't be read (the microphone stream ended early). Please try again.",
  };
}

// _isRecordingHusk: gate on the in-memory payload (the exact bytes about
// to hit disk) - real speech clips are thousands of bytes; <200B is a husk.
function _isRecordingHusk(b) {
  return !b || !b.length || b.length < 200;
}

// _probeMeanVolume: silence-gate measurement. Returns mean_volume dB, or
// null when the probe itself fails (non-fatal - let whisper decide).
async function _probeMeanVolume(execFileAsync, ffmpeg, wavPath) {
  try {
    const vol = await execFileAsync(ffmpeg, ["-i", wavPath, "-af", "volumedetect", "-f", "null", "-"], {
      timeout: 8000,
      stdio: "pipe",
    });
    const m = /mean_volume:\s*(-?[\d.]+)\s*dB/.exec(vol.stderr || "");
    return m ? parseFloat(m[1]) : null;
  } catch (_v) {
    reportError("noengine_diag", _v);
    return null;
  }
}

async function _localSTT({ audioBuffer, lang, langAlt }) {
  const path = require("path");
  const os = require("os");
  const { execFile, execFileSync, execSync } = require("child_process");
  const { promisify } = require("util");
  const execFileAsync = promisify(execFile);
  const { app } = require("electron");

  const tmpDir = os.tmpdir();
  const _sttId = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
  const inputPath = path.join(tmpDir, `yoy-stt-${_sttId}.webm`);
  const wavPath = path.join(tmpDir, `yoy-stt-${_sttId}.wav`);

  try {
    _fsWrite(inputPath, Buffer.from(audioBuffer));

    // [STT-BLAME-FIX 2026-11-09 — restored C953 after #1726 superset merge loss] Boss-reported "voice engine is busy (not responding)" storm on Grace: a broken recording (mic track died mid-press -> header-only/corrupt webm) made ffmpeg fail "Error opening input file" — the OLD code blamed the ENGINE: markFfmpegDead() on a perfectly healthy binary -> 45s back-off -> "busy" toast on every later press. The engine was never at fault.
    // Gate on the in-memory payload (the exact bytes about to hit disk): real speech clips are thousands of bytes; <200B is a husk. Fail honestly WITHOUT ever touching the engine.
    if (_isRecordingHusk(audioBuffer)) {
      return {
        success: false,
        error: "Recording didn't capture audio (mic stream ended early). Please try speaking again.",
      };
    }

    // Convert to 16kHz mono WAV (whisper-cli input format)
    // ffmpeg: module-level cache + one-shot health verify (_ffmpegVerified).
    let ffmpeg = await _ffmpegVerified();
    if (!ffmpeg) return _noEngineResult();

    // Async execFile only (sync froze the whole app). Audio conditioning:
    // highpass removes AC hum/rumble, afftdn steady noise (fan/AC/room) —
    // E2E-verified accuracy-neutral 2026-11-06.
    const _condOut = await _conditionAudio(ffmpeg, inputPath, wavPath);
    if (_condOut) return _condOut;

    // ── FIX (22Aug2026 v2): silence detection ─────────────────────────────
    // Whisper fed a (near-)silent recording does NOT return empty — it hallucinates plausible text (repeated words, stray punctuation, fake sentences). Silence gate (single owner _probeMeanVolume): mean_volume < -40dB ≈ no speech (typical speech -15..-30dB) — probe BEFORE loading the 1.4GB whisper model: saves latency AND keeps hallucinated garbage from the user.
    const _meanVol = await _probeMeanVolume(execFileAsync, ffmpeg, wavPath);
    if (_meanVol !== null && _meanVol < -40) {
      return { success: true, transcript: "", silenceDetected: true };
    }

    // Resolve whisper-cli binary + model from bundled resources.
    // (body extracted verbatim to module level — code-motion, zero behaviour
    // change; keeps _localSTT under the complexity cap)
    let whisperBin, whisperDir, modelPath, serverDir;
    // (dead platform/binName ternary chains removed - _resolveWhisperSetup(app) owns platform resolution)
    ({ whisperBin, whisperDir, modelPath, serverDir } = _resolveWhisperSetup(app));
    if (!_fsExists(whisperBin)) return { success: false, error: "whisper-cli binary not found" };
    if (!_fsExists(modelPath)) {
      // FIRST-RUN MODEL DELIVERY (20Sep2026): installer ships without the
      // 1.4GB model (GitHub 2GB asset limit). Download on demand — dual
      // channel GitHub Release / China mirror, resumable, atomic.
      const _dl = await _ensureWhisperModel(modelPath, app);
      if (_dl.ok) modelPath = _dl.path;
      else
        return {
          success: false,
          error: `Voice model download failed: ${_dl.error}. Check connection and try again.`,
          downloadFailed: true,
        };
    }
    if (!_fsExists(modelPath)) return { success: false, error: "whisper model not found" };

    // ── CRITICAL FIX (22Aug2026): STTLanguageMapper instead of regex strip ── the old regex "zh-HK".replace(/[-_].+/, "") → "zh" (Mandarin) made Whisper listen to Cantonese with a Mandarin model → totally wrong output.
    // STTLanguageMapper maps BCP-47 → Whisper codes correctly: "zh-HK" → "yue" (ggml-medium natively supports yue, ISO 639-3 Cantonese). Single owner _mapLangCode (mapper try + naive-strip fallback + yue->zh since whisper-cli has no "yue" token; initial --prompt bias keyed on the ORIGINAL BCP-47 lang via _sttPromptFor) — previously duplicated in the primary and alt passes.
    const langCode = _mapLangCode(lang, "lang_mapper");
    const txtPath = wavPath + ".txt";
    _sttUnlink(txtPath); // clean up stale output if any

    // ── Hallucination guard ─────────────────────────────────────────────
    // Whisper fed audio it cannot recognise (e.g. Cantonese → English model) "hallucinates" subtitle boilerplate ("字幕由Amara.org社区提供" / "please subscribe" / "thank you for watching") — detected and treated as EMPTY so the retry/fallback can fire. [STT-r8 2026-11-07] ghost patterns MOVED to the shared module runtime/sdk/stttts/stt-ghost-guard.js (consumed by dictation, attachment/file STT and video whisper alike; Boss reported ghosts recurring on non-dictation paths 07Nov2026 — the r1-r7 patterns only ever lived here; one source of truth, stale copies gone).
    const {
      stripTrailingGarbage: _stripTrailingGarbageShared,
      isGhostText: _isGhostTextShared,
    } = require("../runtime/sdk/stttts/stt-ghost-guard");
    // ── FIX (22Aug2026 v2): trailing-garbage patterns ──────────────────────
    // Whisper on a pure-silence tail appends hallucinated repeats + stray punctuation AFTER a valid sentence ("Let me verify the relay config. is is is is is ... ?? .]]]]… ??????") — mixed patterns NOT caught by the full-text patterns above (which only match when the WHOLE text is garbage); strip the tail. [STT-r8] shared implementation (was duplicated here verbatim).
    const _stripTrailingGarbage = _stripTrailingGarbageShared;
    // Dictated punctuation/command-word junk + newline spam: normalised by the module-level pure helpers (_normalizeDictationCommands, _collapseNewlineSpam) — regex tables built once at load, not per press. [STT-r8] shared implementation (was duplicated here verbatim).
    const _isHallucination = _isGhostTextShared;

    // Run whisper for a language code → transcript. Always async (1.4GB model); the prompt is a per-run argument so Cantonese bias never leaks into the alt-language pass.
    const _runWhisper = async (lc, prompt) =>
      _runWhisperCli(whisperBin, whisperDir, modelPath, wavPath, txtPath, lc, prompt);

    // ── WARM SERVER PATH (2026-10-25, port of window PR #114) ──────────────
    // Shared resident whisper-server per MACHINE: model loads once, each PTT press is pure inference (measured 7s for a 30s clip vs 48s cold CLI). Multi-instance safe — all YOY instances on the machine reuse the same server (health-check reuse; only the spawner owns the idle kill). Falls back to CLI when unavailable; Mac: Homebrew whisper-server via serverDir fallback; <16GB-RAM machines skip.
    const _srv = require("../runtime/whisper-server-manager").whisperServerManager;
    const _sttT0 = Date.now();
    const _srvReady = await _srv.ensureReady({
      whisperBin,
      whisperDir: serverDir,
      modelPath,
      threads: _whisperThreads(os),
    });

    const _transcribeOnce = async (lc, prompt) => {
      if (_srvReady) {
        const t = await _srv.transcribe({ wavPath, lang: lc, prompt });
        if (t !== null) return t; // null → server failed → CLI fallback
      }
      return _runWhisper(lc, prompt);
    };

    let transcript = await _transcribeOnce(
      langCode === "auto" ? "auto" : langCode,
      _sttPromptFor(langCode === "auto" ? null : langCode, lang),
    );

    // Retry with secondary language if primary produced empty OR hallucinated text
    // Note: retry uses the ALT language's own bias — no Cantonese prompt leak.
    if ((!transcript || _isHallucination(transcript)) && langAlt) {
      const altCode = _mapLangCode(langAlt, "lang_mapper_alt");
      transcript = _guardTranslation(
        langCode,
        altCode,
        await _transcribeOnce(altCode, _sttPromptFor(altCode, langAlt)),
      );
    }

    // Third strike: ONE unbiased auto-detect pass when primary AND alt both
    // failed (empty OR hallucinated — hallucinations are non-empty strings,
    // so a bare !transcript test would never reach this recovery).
    if ((!transcript || _isHallucination(transcript)) && langCode !== "auto") {
      transcript = await _transcribeOnce("auto", null);
      if (_isHallucination(transcript)) transcript = "";
      // Same translation guard (single owner): auto mis-detecting Chinese
      // audio as English would hallucinate an English translation.
      transcript = _guardTranslation(langCode, null, transcript);
    }

    // Final guard: if we still only have hallucinated text, return empty
    if (_isHallucination(transcript)) transcript = "";

    // Polish pass (single guard): strip tail garbage ("...config. is is is ??"
    // -> "...config."), then dictated command words + newline spam
    // (module-level normalisers).
    if (transcript) {
      transcript = _stripTrailingGarbage(transcript).trim();
      transcript = _normalizeDictationCommands(transcript);
      transcript = _collapseNewlineSpam(transcript).trim();
    }

    return {
      success: true,
      transcript,
      sttPath: _srvReady ? "warm" : "cli",
      sttMs: Date.now() - _sttT0,
    };
  } catch (e) {
    // [STT-CAPTURE 2026-11-07] Boss-reported intermittent "STT error: Command failed..." —
    // full error + stack logged so the next occurrence is captured verbatim.
    _sttWarn("[STT] transcribe failed: " + (e && e.message) + " | stack: " + String(e && e.stack).slice(0, 600));
    // [STT-SELFHEAL] never surface raw "Command failed: ... .webm -af highpass..."
    // dumps — map exec failures to actionable, human-readable text.
    const _raw = e?.message || "STT failed";
    const _friendly = /Command failed/i.test(_raw)
      ? "Voice engine failed while processing your recording and has been auto-recovered. Please try again — if it persists, check Settings > Media Engine."
      : _raw;
    return { success: false, error: _friendly.slice(0, 300) };
  } finally {
    _sttUnlink(inputPath);
    _sttUnlink(wavPath);
  }
}

module.exports = {
  localSTT: _localSTT,
  _ffmpegVerified,
  __testables: {
    _mapLangCode,
    _isRecordingHusk,
    _probeMeanVolume,
    _guardTranslation,
    _unreadableAudioVerdict,
    _normalizeDictationCommands,
    _collapseNewlineSpam,
    _collapseNewlineRuns,
    _dropPunctOnlyLines,
    _stripTrailingPunctRun,
    _sttPromptFor,
    _isChineseLang,
    _asciiRatio,
    _resolveWhisperSetup,
    _ensureWhisperModel,
    _conditionAudio,
    _runWhisperCli,
  },
};
