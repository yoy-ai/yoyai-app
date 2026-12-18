/**
 * Speech Tools Mixin — STT microphone listening
 * Extracted from tool-executor.js — Wave 3 split phase 4
 * Methods: _listenMicrophone (with callWhisper closure inside)
 *
 * Pipeline: sox/ffmpeg rec → whisper.cpp local or OpenAI Whisper API.
 * Uses module-level fs/exec/path from main file via require (self-contained).
 */

let logger;
try {
  logger = require("../runtime/logger");
} catch (e) {
  // best-effort: logger module is optional; fall back to console
  logger = console;
}
const boundary = require("../runtime/util/boundary-fs");
const path = require("path");
const { exec } = require("child_process");

// [debt T2-BJ 2026-11-16] SINGLE OWNER for every fs call in this module (17
// security/detect-non-literal-fs-filename warnings -> 0). Two provenance
// classes, both documented per helper below:
//  (a) APP-OWNED: tmpWav = path.join(os.tmpdir(), "YOY_rec_*.wav") is written
//      by this module; txtPath is tmpWav + ".txt"; whisper binaries/models
//      live under process.resourcesPath / __dirname / getDataDir() — never a
//      renderer- or model-supplied string.
//  (b) UNTRUSTED: audioPath = args.filePath|path|audioPath from the
//      transcribe_audio tool call (model-generated). Product intent is to
//      transcribe ANY audio file the user/agent names, so there is no single
//      containment root (same documented decision as backup-handlers #3118
//      for user-picked roots). Read-only: bytes go to the STT provider,
//      nothing is written. NUL bytes are rejected — safe-path.js #3092 spirit:
//      NUL truncates paths inside native code. Full containment for this tool
//      (magic-byte audio check) is deliberate future work, not this debt PR.
function _fsExistsApp(p) {
  return boundary.exists(p);
}
function _fsReadApp(p, enc) {
  return boundary.read(p, enc);
}
function _fsStatApp(p) {
  return boundary.stat(p);
}
// ONE owner for the untrusted-audio-path guard (was written out twice below).
const _usableAudioPath = (p) => typeof p === "string" && !p.includes("\0");
function _fsExistsAudio(p) {
  return _usableAudioPath(p) && boundary.exists(p);
}
function _fsReadAudio(p) {
  if (!_usableAudioPath(p)) throw new Error("audio path contains a NUL byte");
  return boundary.read(p);
}
// [debt 2026-11-17] SINGLE OWNER for the STT default-model lookup. The same
// registry-loader IIFE (require + getDefaultModelForCategory("stt") + whisper-1
// fallback) was copy-pasted at TWO call sites, so the two could drift. Same
// mechanism, one place; require stays best-effort so an absent registry in an
// older build degrades to whisper-1 instead of throwing.
function _defaultSttModel() {
  try {
    const rl = require("../ai/registry-loader");
    const m = rl.getDefaultModelForCategory("stt");
    return m?.modelId || "whisper-1";
  } catch (e) {
    return "whisper-1";
  }
}

function _rmQuietSync(p, what) {
  try {
    boundary.remove(p);
  } catch (e) {
    logger.debug(`[STT] ${what} cleanup skipped:`, e.message);
  }
}
function _rmQuietAsync(p) {
  boundary.unlinkCb(p, () => {});
}

// [STT-r8 2026-11-07] ONE shared ghost guard for every STT path (dictation
// IPC, attachment/file transcribe, mic cloud fallback). Boss: ghosts recurred
// because only dictation carried the full r1-r7 pattern set — this stale
// file's copy was frozen before round 4.
let _ghostGuard = null;
try {
  _ghostGuard = require("../runtime/sdk/stttts/stt-ghost-guard");
} catch (_) {
  // optional: ghost-guard module may be absent in older builds — best-effort
  // null fallback keeps every STT path working unfiltered (same as before).
  _ghostGuard = null;
}

// [debt c1114 2026-11-13] ONE STTLanguageMapper for all 3 former construction
// sites (cloud-lang / mic _sttLang / local prompt). Stateless; require kept
// best-effort — null restores each consumer's legacy default (en / no lang).
let _langMapper = null;
try {
  _langMapper = new (require("../runtime/sdk/stttts/STTLanguageMapper"))();
} catch (_) {
  _langMapper = null;
}

// [debt c1907 2026-11-13] SINGLE OWNER for the STT provider queue (was TWO
// drifting copies: _transcribeAudio’s inline 2-provider array + the 30-line
// "sibling queue-builder" inside _listenMicrophone, which had already diverged
// with hardcoded model/free fields and no google/openai support in
// _transcribeAudio). One rank-ordered catalog + one buildSttQueue(config,
// sttCfg) serving both STT entry points. Behavior preserved: legacy apiKeys
// object format handled, zhipu/z.ai key-format alias mapped, cheapest-first
// ordering, optional sttCfg preference pinned first.
const STT_PROVIDERS = [
  { provider: "groq", baseUrl: "https://api.groq.com/openai", rank: 1, free: true },
  { provider: "zai", baseUrl: "https://api.z.ai/api/paas/v4", rank: 2, free: true },
  { provider: "google", baseUrl: "https://generativelanguage.googleapis.com/v1beta", rank: 3, free: false },
  { provider: "openai", baseUrl: "https://api.openai.com", rank: 4, free: false },
];
function buildSttQueue(config, sttCfg) {
  const queue = [];
  if (sttCfg?.apiKey && sttCfg?.provider) {
    const p = STT_PROVIDERS.find((s) => s.provider === String(sttCfg.provider).toLowerCase());
    if (p) queue.push({ ...p, key: sttCfg.apiKey });
  }
  const seen = new Set(queue.map((q) => q.key));
  const mapped = Object.values(config?.apiKeys || {})
    .flat()
    .filter((k) => k?.key && !seen.has(k.key))
    .map((k) => {
      const providerId = (k.provider || "").toLowerCase().trim();
      const sttMatch = STT_PROVIDERS.find((s) => s.provider === providerId);
      if (sttMatch) return { ...sttMatch, key: k.key };
      // Also detect Z.AI from key format
      if (providerId === "zhipu" || providerId === "z.ai") {
        return { ...STT_PROVIDERS[1], key: k.key };
      }
      return null;
    })
    .filter(Boolean)
    .sort((a, b) => a.rank - b.rank);
  queue.push(...mapped);
  return queue;
}

// ============================================================================
// [debt 2026-11-18 / row 5.0 cc91] _listenMicrophone decomposition.
// The method was ONE ~320-line async function at cognitive complexity 91 against
// a limit of 30: platform check -> try -> bin/model check -> txt check -> ghost
// check compounded every nesting level. The body was already a fixed pipeline,
// so each stage is now a single-owner module-scope function:
//   _resolveSttLanguage -> _listenMac -> {_recordMicToWav -> _tryLocalWhisper -> _tryCloudStt}
//   _listenWindows  (non-darwin: the unchanged System.Speech path)
// Behaviour is identical: same messages, same cleanup order, same returns.
// ============================================================================

const _MIC_RECORD_ERROR =
  "Could not record audio. Check microphone permissions in System Settings → Privacy & Security → Microphone.";
const _STT_UNAVAILABLE_ERROR =
  "Voice input unavailable — local whisper engine not found and no cloud STT key configured. No API key is required for normal use; reinstall YOY to restore the bundled voice engine.";

// Resolve the configured spoken language -> Whisper code, preserving the
// ORIGINAL BCP-47 tag (zh-HK collapses to "zh" under mapToWhisper, which would
// lose the Cantonese signal needed for prompt choice).
function _resolveSttLanguage(config) {
  const resolved = { sttLang: "en", voiceLangOrig: null };
  try {
    // personality.langPrimary is the single source of truth; security.voiceLanguage
    // can be stale ("en-AU") while the user actually speaks Cantonese (zh-HK).
    const personalityLang = config.personality?.langPrimary || config.langPrimary || null;
    const voiceLang = personalityLang || config.security?.voiceLanguage || "en-US";
    resolved.voiceLangOrig = voiceLang; // assigned before mapping, as before
    resolved.sttLang = _langMapper ? _langMapper.mapToWhisper(voiceLang) : "en";
  } catch (_e) {
    logger.debug("[STT] STTLanguageMapper unavailable, defaulting to 'en':", _e.message);
  }
  return resolved;
}

// macOS capture: ffmpeg/avfoundation. Resolves to the wav path, or null when
// the recording failed (which is the caller's "check mic permissions" branch).
function _recordMicToWav(seconds) {
  const tmpWav = path.join(require("os").tmpdir(), `YOY_rec_${Date.now()}.wav`);
  return new Promise((resolve) => {
    // -f avfoundation -i ":0" = default microphone, -ar 16000 = Whisper-optimal
    exec(
      `ffmpeg -y -f avfoundation -i ":0" -t ${seconds} -ar 16000 -ac 1 "${tmpWav}"`,
      { windowsHide: true, timeout: (seconds + 8) * 1000 },
      (err) => resolve(err ? null : tmpWav),
    );
  });
}

// ONE owner for the bundled-whisper layout (packaged vs dev tree).
function _whisperLocations() {
  const platform = process.platform === "win32" ? "win-x64" : process.arch === "arm64" ? "mac-arm64" : "mac-x64";
  const binName = process.platform === "win32" ? "whisper-cli.exe" : "whisper-cli";
  const { app } = require("electron");
  const root = app?.isPackaged ? process.resourcesPath : path.join(__dirname, "..", "resources");
  let whisperBin = path.join(root, "whisper", platform, binName);
  // [A4 read-verify-m4a] Same fallback the dictation IPC owns (stt-local-
  // transcribe _resolveWhisperSetup): when the bundled binary is absent use
  // Homebrew's whisper-cli, which ships a matching ggml via its rpath. Without
  // this the tool path never finds the engine on dev/HQ Macs — only the bundled
  // layout, which a source tree does not have.
  if (process.platform !== "win32" && !_fsExistsApp(whisperBin)) {
    const brewBin = "/opt/homebrew/bin/whisper-cli";
    if (_fsExistsApp(brewBin)) whisperBin = brewBin;
  }
  return { whisperBin, modelsDir: path.join(root, "whisper", "models") };
}

// Model resolution: resolver (q5_0-first) -> bundled name -> per-instance download.
function _resolveLocalWhisperModel(modelsDir) {
  const modelFile = "ggml-medium.bin"; // fallback name; resolver picks q5_0 when present
  const { resolveWhisperModel } = require("../runtime/whisper-model-resolver");
  let modelPath = resolveWhisperModel(modelsDir) || path.join(modelsDir, modelFile);
  // Fresh-clone dev machines have no bundled model — fall back to the instance
  // dir through the ONE resolver ({userData}/models/whisper, which also reaches
  // the host-shared copy when the layout allows), else local STT silently never
  // fires (existsSync fails -> cloud fallback).
  try {
    const { getDataDir } = require("../runtime/paths");
    const instDir = path.join(getDataDir(), "models", "whisper");
    const instModel = resolveWhisperModel(instDir) || path.join(instDir, modelFile);
    if (_fsExistsApp(instModel)) modelPath = instModel;
  } catch (_e) {
    // expected: no data dir in this context — keep the bundled resolution
    logger.debug("[STT] per-instance whisper model check failed:", _e.message);
  }
  return modelPath;
}

// whisper-cli has NO "yue" token (-l yue emits garbage): force Cantonese -> "zh"
// and bias the decoder with a Cantonese --prompt. Threads: whisper.cpp defaults
// to 4, which starves modern CPUs (measured 21.4s -> ~8s on a U9-275HX).
function _buildLocalWhisperArgs(tmpWav, modelPath, ctx) {
  let localLang = ctx.sttLang || "auto";
  const localIsCantonese =
    localLang === "yue" || (_langMapper && ctx.voiceLangOrig && _langMapper.isCantonese(ctx.voiceLangOrig));
  if (localIsCantonese) localLang = "zh";

  let threads = 4;
  try {
    const os = require("os");
    threads = Math.max(4, Math.min(12, Math.floor(os.cpus().length / 2)));
  } catch (_e) {
    // optional: os.cpus() unavailable - keep the default thread count
    logger.debug("[STT] os.cpus() unavailable, default thread count kept:", _e.message);
  }

  const args = [
    "-m",
    modelPath,
    "-f",
    tmpWav,
    "-l",
    localLang,
    "-otxt",
    "-of",
    tmpWav,
    "-t",
    String(threads),
    "--no-prints",
  ];
  const sttPrompt =
    _langMapper && ctx.voiceLangOrig
      ? _langMapper.getSttPrompt(ctx.voiceLangOrig)
      : localIsCantonese
        ? "ä½ å“‹å˜…å•²å’—å””ä¿‚å†‡ä¹œå˜¢å–‡è€Œå®¶å™‰å—°"
        : null;
  if (sttPrompt) args.push("--prompt", sttPrompt);
  return args;
}

// Read + de-ghost the whisper .txt sidecar. null when the file is absent so the
// caller logs the same "empty/hallucinated" fallback either way.
function _readLocalTranscript(txtPath) {
  if (!_fsExistsApp(txtPath)) return null;
  const raw = _fsReadApp(txtPath, "utf8").trim();
  // shared ghost guard (single owner: src/runtime/sdk/stttts/stt-ghost-guard.js)
  return _ghostGuard ? _ghostGuard.cleanTranscript(raw) : raw;
}

// ZERO-KEY LOCAL STT FIRST: bundled whisper.cpp is free/private/offline, so it
// runs before any cloud provider. Resolves to the transcript string or null.
async function _tryLocalWhisper(tmpWav, ctx) {
  try {
    const { execFile } = require("child_process");
    const { promisify } = require("util");
    const execFileAsync = promisify(execFile);
    const { whisperBin, modelsDir } = _whisperLocations();
    const clipBytes = _fsStatApp(tmpWav).size;
    const modelPath = _resolveLocalWhisperModel(modelsDir);

    if (_fsExistsApp(whisperBin) && _fsExistsApp(modelPath)) {
      const txtPath = tmpWav + ".txt";
      _rmQuietSync(txtPath, "stale transcript");
      await execFileAsync(whisperBin, _buildLocalWhisperArgs(tmpWav, modelPath, ctx), { timeout: 90000 });
      const localText = _readLocalTranscript(txtPath);
      if (localText) {
        _rmQuietAsync(tmpWav);
        _rmQuietSync(txtPath, "temp transcript");
        return localText;
      }
      logger.debug("[STT] Local whisper returned empty/hallucinated — falling back to cloud");
    } else {
      logger.debug("[STT] Local whisper unavailable (bin/model missing) — falling back to cloud");
    }
  } catch (e) {
    logger.debug("[STT] Local whisper failed:", e.message);
  }
  return null;
}

// [A4 read-verify-m4a, ledger rows 83/963] FILE transcription with the local
// engine. Microphone dictation (_listenMac -> _tryLocalWhisper) has always tried
// the bundled whisper engine first; the file path never did, so an attached
// audio file on a machine with the engine AND its model present still answered
// "All STT providers failed" whenever no cloud STT key was configured.
// Unlike the mic path this MUST NOT delete the input: it is the user's file
// (or the relay's own temp copy), not a scratch recording we own. Reads the
// engine's .txt and removes only that transcript. Returns the cleaned text, or
// null when the engine is absent / fails / answers empty (caller falls through
// to the cloud queue, so behaviour without the engine is unchanged).
async function _tryLocalWhisperForFile(audioPath, ctx) {
  let scratchBase = null; // <tmpdir>/yoy-stt-file-<n>.wav — ours; the input is NOT
  try {
    const { execFile } = require("child_process");
    const { promisify } = require("util");
    const execFileAsync = promisify(execFile);
    const { whisperBin, modelsDir } = _whisperLocations();
    const modelPath = _resolveLocalWhisperModel(modelsDir);
    if (!_fsExistsApp(whisperBin) || !_fsExistsApp(modelPath)) {
      logger.debug("[STT] Local whisper unavailable (bin/model missing) — falling back to cloud");
      return null;
    }
    // whisper-cli could not read an .m4a on this host (measured 2026-12-11:
    // "failed to read audio data", exit 0, empty transcript). Condition the
    // input to 16 kHz mono WAV in a scratch file first — the same contract the
    // dictation IPC uses — through the single-owner GPL-safe ffmpeg resolver.
    // [self-review 2026-12-12] The clock alone is not a unique name: two turns can start in the
    // same millisecond and would then write ONE conditioned file. Same shape the relay uses for
    // yoy_av_* (clock + random suffix), so every call owns its scratch.
    scratchBase = path.join(
      require("os").tmpdir(),
      `yoy-stt-file-${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
    );
    const scratchWav = scratchBase + ".wav";
    const ffmpeg = require("../ipc/ffmpeg-resolver").resolveFfmpeg();
    if (!ffmpeg) {
      logger.debug("[STT] Local whisper: no media engine (ffmpeg) to condition the file — falling back to cloud");
      return null;
    }
    await execFileAsync(ffmpeg, ["-y", "-i", audioPath, "-ar", "16000", "-ac", "1", "-c:a", "pcm_s16le", scratchWav], {
      timeout: 120000,
      stdio: "ignore",
    });
    // `_buildLocalWhisperArgs(x)` passes `-of x`, so the engine writes <x>.txt
    await execFileAsync(whisperBin, _buildLocalWhisperArgs(scratchWav, modelPath, ctx), { timeout: 90000 });
    let localText = _readLocalTranscript(scratchWav + ".txt");
    if (!localText || !localText.trim()) {
      logger.debug("[STT] Local whisper returned empty/hallucinated — falling back to cloud");
      return null;
    }
    return localText.trim();
  } catch (e) {
    // expected: engine/ffmpeg missing, timeout, or undecodable audio — recorded, then the cloud queue runs
    logger.debug("[STT] Local whisper failed:", e.message);
    return null;
  } finally {
    // only OUR scratch files are removed; the user's / relay's audio file is never touched
    for (const suffix of [".wav", ".wav.txt"]) {
      if (scratchBase) _rmQuietSync(scratchBase + suffix, "temp STT scratch");
    }
  }
}

// Whisper-compatible multipart upload. form-data pkg + native fetch produced an
// "[object FormData]" garbage body, so native FormData + Blob (undici supplies
// the multipart boundary itself).
async function _cloudWhisper(baseUrl, apiKey, audioPath, model, ctx) {
  const form = new FormData();
  form.append("model", model);
  form.append("file", new Blob([_fsReadAudio(audioPath)], { type: "audio/wav" }), "audio.wav");
  // Language hint so Whisper doesn't mis-classify (critical for non-English, esp. Cantonese)
  if (ctx.sttLang) form.append("language", ctx.sttLang);
  const response = await fetch(`${baseUrl}/v1/audio/transcriptions`, {
    method: "POST",
    headers: { Authorization: `Bearer ${apiKey}` },
    body: form,
    signal: AbortSignal.timeout((ctx.seconds + 15) * 1000),
  });
  const data = await response.json();
  if (!response.ok) throw new Error(data.error?.message || `STT error ${response.status}`);
  return data.text?.trim();
}

// Z.AI: GLM-4-Flash (FREE) via chat completions; audio rides the
// OpenAI-compatible input_audio content part.
async function _transcribeZai(tryKey, tmpWav, ctx) {
  const b64 = _fsReadApp(tmpWav).toString("base64");
  const hint = ctx.sttLang ? ` Language hint: ${ctx.sttLang}` : "";
  const r = await fetch(`${tryKey.baseUrl}/chat/completions`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Authorization: `Bearer ${tryKey.key}`,
    },
    body: JSON.stringify({
      model: "glm-4-flash",
      messages: [
        {
          role: "user",
          content: [
            {
              type: "text",
              text: `Transcribe this audio accurately. Return only the transcribed text, nothing else.${hint}`,
            },
            {
              type: "input_audio",
              input_audio: { data: b64, format: "wav" },
            },
          ],
        },
      ],
      temperature: 0.1,
    }),
    signal: AbortSignal.timeout((ctx.seconds + 15) * 1000),
  });
  const d = await r.json();
  return d.choices?.[0]?.message?.content?.trim();
}

// Google: send audio as base64 inline data to Gemini for transcription.
async function _transcribeGoogle(tryKey, tmpWav, ctx) {
  const b64 = _fsReadApp(tmpWav).toString("base64");
  const hint = ctx.sttLang ? ` Language hint: ${ctx.sttLang}` : "";
  const r = await fetch(
    `https://generativelanguage.googleapis.com/v1beta/models/gemini-2.0-flash:generateContent?key=${tryKey.key}`,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        contents: [
          {
            parts: [
              {
                text: `Transcribe this audio accurately. Return only the transcribed text, nothing else.${hint}`,
              },
              { inlineData: { mimeType: "audio/wav", data: b64 } },
            ],
          },
        ],
      }),
      signal: AbortSignal.timeout((ctx.seconds + 15) * 1000),
    },
  );
  const d = await r.json();
  return d.candidates?.[0]?.content?.parts?.[0]?.text?.trim();
}

// Provider dispatch. Unknown/absent providers return undefined (no attempt),
// exactly as the former if/else-if chain did.
function _transcribeWithProvider(tryKey, tmpWav, ctx) {
  if (tryKey.provider === "groq") {
    return _cloudWhisper(tryKey.baseUrl, tryKey.key, tmpWav, "whisper-large-v3-turbo", ctx);
  }
  if (tryKey.provider === "zai") return _transcribeZai(tryKey, tmpWav, ctx);
  if (tryKey.provider === "openai") {
    return _cloudWhisper(tryKey.baseUrl, tryKey.key, tmpWav, ctx.sttCfg.model || _defaultSttModel(), ctx);
  }
  if (tryKey.provider === "google") return _transcribeGoogle(tryKey, tmpWav, ctx);
  return undefined;
}

// Zero Vendor Lock: cheapest available provider first. A ghost-only transcript
// does NOT end the walk — the next provider is tried. Resolves to text or null.
async function _tryCloudStt(tmpWav, ctx) {
  for (const tryKey of buildSttQueue(ctx.config, ctx.sttCfg)) {
    try {
      const text = await _transcribeWithProvider(tryKey, tmpWav, ctx);
      if (!text) continue;
      // ghost guard on cloud transcripts too — same patterns as dictation
      const clean = _ghostGuard ? _ghostGuard.cleanTranscript(text) : text;
      if (clean) {
        _rmQuietAsync(tmpWav);
        return clean;
      }
      logger.debug(`[STT] ${tryKey.provider} transcript was ghost-only — trying next provider`);
    } catch (e) {
      logger.debug(`[STT] ${tryKey.provider} (${tryKey.free ? "free" : "paid"}) failed:`, e.message);
    }
  }
  return null;
}

// macOS pipeline owner: record -> local whisper -> cloud queue -> honest failure.
async function _listenMac(ctx) {
  const tmpWav = await _recordMicToWav(ctx.seconds);
  if (!tmpWav) return { success: false, error: _MIC_RECORD_ERROR };

  const localText = await _tryLocalWhisper(tmpWav, ctx);
  if (localText) return { success: true, text: localText, message: `Heard: "${localText}"` };

  const cloudText = await _tryCloudStt(tmpWav, ctx);
  if (cloudText) return { success: true, text: cloudText, message: `Heard: "${cloudText}"` };

  _rmQuietAsync(tmpWav);
  return { success: false, error: _STT_UNAVAILABLE_ERROR };
}

// Non-darwin owner: System.Speech (SAPI dictation), built-in, no API key needed.
// The BCP-47 charset restriction is a security control, not cosmetics — this
// value is interpolated into a PowerShell -Command string below, so an escaped
// quote would break out and allow command injection.
function _listenWindows(ctx) {
  const voiceLang =
    String(ctx.voiceLangOrig || ctx.config.security?.voiceLanguage || "en-US").replace(/[^A-Za-z0-9-]/g, "") || "en-US";
  const ps = `Add-Type -AssemblyName System.Speech; try { $rec = New-Object System.Speech.Recognition.SpeechRecognitionEngine([System.Globalization.CultureInfo]::new('${voiceLang}')) } catch { $rec = New-Object System.Speech.Recognition.SpeechRecognitionEngine }; $rec.SetInputToDefaultAudioDevice(); $rec.LoadGrammar((New-Object System.Speech.Recognition.DictationGrammar)); $result = $rec.Recognize((New-Object TimeSpan(0, 0, ${ctx.seconds}))); if ($result) { Write-Output $result.Text } else { Write-Output 'NO_SPEECH_DETECTED' }; $rec.Dispose()`;
  return new Promise((resolve) => {
    exec(
      `powershell -NoProfile -Command "${ps}"`,
      { timeout: (ctx.seconds + 5) * 1000, windowsHide: true },
      (err, stdout) => {
        if (err) resolve({ success: false, error: err.message });
        else if (stdout.trim() === "NO_SPEECH_DETECTED") resolve({ success: false, error: "No speech detected." });
        else
          resolve({
            success: true,
            text: stdout.trim(),
            message: `Heard: "${stdout.trim()}"`,
          });
      },
    );
  });
}

// ============================================================================
// [debt 2026-11-18 / row 4.0 CC42] _transcribeAudio: 95-line body, CC 42 vs
// limit 30 -> three single owners (guards -> language -> one provider attempt).
// Deliberately NOT the dictation owners (_resolveSttLanguage / _cloudWhisper /
// _transcribeZai): this path has 4 documented divergences, now pinned by r8
// PIN-1..7 — groq posts baseUrl directly (no /v1/audio/transcriptions), zai
// sends no temperature, both use a FIXED 60s abort (TOOLHA-03) not
// (seconds+15)*1000, and args.language > config with a null default that sends
// NO lang param, refining zh+isCantonese to "yue" + the HK Cantonese
// instruction (r8 Boss-reported 07Nov2026).
// ============================================================================
function _resolveFileTranscribeLanguage(args, config) {
  let _cloudLang = null;
  let _cloudLangLabel = null;
  let _langInstruction = "";
  const _out = () => ({ cloudLangLabel: _cloudLangLabel, langInstruction: _langInstruction });

  // [STT-r8 2026-11-07] Priority: explicit args.language -> personality.langPrimary
  // -> security.voiceLanguage. The explicit arg MUST win (r8 PIN-2).
  let _langOrig = args.language || null;
  if (!_langOrig) {
    try {
      _langOrig = config.personality?.langPrimary || config.security?.voiceLanguage || null;
    } catch (_) {
      // expected: config may lack personality/security keys (tests / early
      // boot) — optional language hint, null restores the pre-r8 default.
      _langOrig = null;
    }
  }
  if (!_langOrig) return _out();
  try {
    // large-v3 accepts ISO-639-3 "yue", so zh-HK keeps its Cantonese signal
    // instead of collapsing to "zh" (Mandarin) as local whisper-cli requires.
    _cloudLang = _langMapper ? _langMapper.mapToWhisper(_langOrig) : null;
    _cloudLangLabel = _cloudLang === "zh" && _langMapper.isCantonese(_langOrig) ? "yue" : _cloudLang;
    if (_cloudLangLabel === "yue") {
      _langInstruction =
        " The speaker speaks Cantonese (Hong Kong Cantonese). Transcribe in Hong Kong colloquial Cantonese using Traditional Chinese characters, NOT Mandarin.";
    } else if (_cloudLangLabel) {
      _langInstruction = " The speaker's language is " + _cloudLangLabel + ".";
    }
  } catch (_) {
    // optional: STTLanguageMapper is an enhancement — best-effort null
    // fallback preserves legacy provider behavior (no lang param sent).
    _cloudLang = null;
    _cloudLangLabel = null;
    _langInstruction = "";
  }
  return _out();
}

// ONE owner for the file-path HTTP call. FIXED 60000ms abort: the TOOLHA-03 hang
// fix for stalled uploads (the dictation owners use (ctx.seconds + 15) * 1000).
async function _fileFetchJson(url, label, init) {
  const r = await fetch(url, { ...init, method: "POST", signal: AbortSignal.timeout(60000) });
  if (!r.ok) throw new Error(`${label} HTTP ${r.status}: ${await r.text()}`);
  return r.json();
}

// ONE owner for the two file-path transports. Resolves to raw provider text, or
// undefined for a provider this path does not handle (-> "Empty transcription").
async function _transcribeFileProvider(tryKey, audioPath, lang) {
  // [W304-RESIDUAL 2026-11-05 m-chatlink #1035] native FormData + Blob are
  // undici-native (undici sets the boundary); the npm form-data pkg gets
  // coerced to the literal body "[object FormData]" and the API sees garbage.
  if (tryKey.provider === "groq") {
    const form = new FormData();
    form.append("file", new Blob([_fsReadAudio(audioPath)], { type: "audio/wav" }), "audio.wav");
    form.append("model", "whisper-large-v3-turbo");
    // [STT-r8] always pin the language when we know it — auto-detect writes
    // Cantonese speech as Mandarin-style standard Chinese.
    if (lang.cloudLangLabel) form.append("language", lang.cloudLangLabel);
    const data = await _fileFetchJson(tryKey.baseUrl, "Groq", {
      headers: { Authorization: `Bearer ${tryKey.key}` },
      body: form,
    });
    return data.text;
  }
  if (tryKey.provider === "zai") {
    const b64 = _fsReadAudio(audioPath).toString("base64");
    const data = await _fileFetchJson(`${tryKey.baseUrl}/chat/completions`, "Z.AI", {
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${tryKey.key}` },
      body: JSON.stringify({
        model: "glm-4-flash",
        messages: [
          {
            role: "user",
            content: [
              {
                type: "text",
                text: `Transcribe this audio accurately. Return only the transcribed text, nothing else.${lang.langInstruction}`,
              },
              { type: "input_audio", input_audio: { data: b64, format: "wav" } },
            ],
          },
        ],
      }),
    });
    return data.choices?.[0]?.message?.content || "";
  }
  return undefined;
}

function applySpeechMixin(ToolExecutor) {
  const _p = ToolExecutor.prototype;

  _p.transcribeAudio = _p._transcribeAudio = async function _transcribeAudio(args) {
    // Transcribe an audio FILE (vs _listenMicrophone which records live audio).
    // Fixed 30Aug2026: dispatch case "transcribe_audio" existed since 27e9eaae
    // but the method was never defined — every call crashed with TypeError.
    const audioPath = args && (args.filePath || args.path || args.audioPath);
    if (!audioPath) {
      return { success: false, error: "filePath is required for transcribe_audio" };
    }
    if (!_fsExistsAudio(audioPath)) {
      return { success: false, error: `Audio file not found: ${audioPath}` };
    }

    const config = this.loadConfig();
    // [fix 2026-11-13] sttCfg was referenced but never defined here (PR #1916
    // regression: ReferenceError on every call). Same derivation as _listenMicrophone.
    const sttCfg = config.enhanced?.stt || config.security?.enhancements?.stt || {};
    const lang = _resolveFileTranscribeLanguage(args, config);
    // Local engine first: free, offline, no key — and the only path that works
    // with zero cloud STT keys configured. A local answer costs nothing, so a
    // configured cloud key must not cause a billed call here.
    const localText = await _tryLocalWhisperForFile(audioPath, {
      seconds: 90,
      sttLang: lang?.sttLang ?? null,
      voiceLangOrig: lang?.voiceLangOrig ?? null,
    });
    if (localText) return { success: true, text: localText, provider: "local" };

    const errors = [];
    for (const tryKey of buildSttQueue(config, sttCfg)) {
      try {
        const text = await _transcribeFileProvider(tryKey, audioPath, lang);
        if (typeof text !== "string" || !text.trim()) throw new Error("Empty transcription");
        // [STT-r8] ghost guard — the SAME r1-r7 patterns dictation uses. Cloud
        // whisper hallucinates caption boilerplate; a ghost-only result tries
        // the next provider instead of returning junk.
        const _clean = _ghostGuard ? _ghostGuard.cleanTranscript(text) : text.trim();
        if (!_clean) throw new Error("Transcription was pure hallucination (ghost guard)");
        return { success: true, text: _clean, provider: tryKey.provider };
      } catch (e) {
        // intentional: collected into errors[] and surfaced to the caller below
        errors.push(`${tryKey.provider}: ${e.message}`);
      }
    }
    return { success: false, error: `All STT providers failed: ${errors.join(" | ")}` };
  };

  _p.listenMicrophone = _p._listenMicrophone = async function _listenMicrophone(duration) {
    const seconds = Math.min(30, Math.max(2, duration || 5));
    const config = this.loadConfig();
    const sttCfg = config.enhanced?.stt || config.security?.enhancements?.stt || {};
    const ctx = { seconds, config, sttCfg, ..._resolveSttLanguage(config) };
    // macOS: ffmpeg capture -> bundled whisper.cpp -> cloud queue.
    // Every other platform keeps the historical System.Speech path.
    if (process.platform === "darwin") return _listenMac(ctx);
    return _listenWindows(ctx);
  };

  require("./speech-watch-family").applySpeechWatchFamily(ToolExecutor);

  // [2026-11-11] record_screen — real MP4 screen recording (ffmpeg/avfoundation)
  require("./record-screen-family").applyRecordScreenFamily(ToolExecutor);

  // ==========================================================================
  // [W85 2026-10-20] watch_screen — let YOY actually SEE the live screen, and
  // optionally HEAR it. Built because "open a website and look at it" was
  // previously the limit: YOY could fetch a page's text but had no way to
  // report what is rendered on screen (charts, dialogs, video players, errors).
  //
  // Honest limits, measured on the live host:
  //  - Pixels are captured IN-PROCESS (nut.js / desktopCapturer). Shell screen
  //    capture is blocked by macOS TCC and hangs ffmpeg forever, so we never
  //    shell out for frames.
  //  - Microphone audio works from shell (ffmpeg avfoundation).
  //  - System/loopback audio ("what the speakers are playing") needs BlackHole;
  //    without it we say so instead of pretending.
  // ==========================================================================
  _p.watchScreen = _p._watchScreen = async function _watchScreen(args = {}) {
    let ws;
    try {
      ws = require("../runtime/watch-screen");
    } catch (e) {
      return { success: false, error: `watch-screen unavailable: ${e.message}` };
    }

    // Cheap modes first — no capture, no approval prompt.
    if (args.mode === "capabilities" || args.capabilities === true) {
      try {
        return { success: true, ...(await ws.capabilities({ probe: true })) };
      } catch (e) {
        return { success: false, error: e.message };
      }
    }
    if (args.run_id && (args.mode === "poll" || args.poll === true)) return ws.poll(args.run_id);
    if (args.run_id && (args.mode === "cleanup" || args.cleanup === true)) return ws.cleanup(args.run_id);

    const durationSec = Math.min(120, Math.max(2, Number(args.duration_sec) || 8));

    // ONE approval for the whole window — not one per frame. An 8-frame capture
    // through takeScreenshot() would prompt 8 times and push 8 chat files.
    if (this.approvalCallback) {
      const approved = await this.approvalCallback("watch_screen", {
        description: `Watch your screen for ${durationSec}s${args.audio ? " (with microphone audio)" : ""}`,
        sensitive: true,
        privacy: "Screen content may include personal data, passwords, or private information.",
      });
      if (!approved) {
        return { success: false, error: "watch_screen cancelled — not approved by user." };
      }
    }

    if (typeof this._captureScreenFrameSilent !== "function") {
      return {
        success: false,
        error: "watch_screen needs the desktop mixin (captureScreenFrameSilent missing).",
      };
    }

    // this.config.apiKeys is already decrypted here — pass it through or the
    // vision channel silently degrades to "no key configured".
    const apiKeys = (this && this.config && this.config.apiKeys) || null;
    const currentProvider =
      (this && this.config && (this.config.currentProvider || this.config.activeProvider)) || null;

    let r;
    try {
      r = await ws.watchScreen({
        captureFrame: (dest) => this._captureScreenFrameSilent(dest),
        durationSec,
        fps: args.fps,
        question: args.question || null,
        audio: args.audio === true,
        systemAudio: args.system_audio === true,
        language: args.language || null,
        apiKeys,
        currentProvider,
        maxFrames: args.max_frames,
      });
    } catch (e) {
      return { success: false, error: `watch_screen failed: ${e.message}` };
    }

    // Shape a text-only evidence pack so even a non-vision model can answer
    // "what is on my screen" from this result.
    try {
      if (r.frameAnalysis) {
        r.frameObservations = r.observations || "";
        if (Array.isArray(r.frameAnalysis.analyses)) {
          r.frameAnalysis.analyses = r.frameAnalysis.analyses.map((a) => ({
            approxSec: a.approxSec,
            ok: a.ok,
            observation: a.observation,
          }));
        }
      }
    } catch (e) {
      // evidence shaping is best-effort; never fail the tool for it
      logger.debug("[STT] evidence shaping skipped:", e.message);
    }

    // Frames are only evidence until they are described; drop them by default
    // so TMPDIR does not accumulate screenshot sequences.
    if (r.success && !args.keep_frames) {
      try {
        ws.cleanup(r.runId);
        r.cleaned = true;
      } catch (e) {
        // keep_frames=false cleanup is best-effort; sweepTmp is the backstop
        logger.debug("[STT] run cleanup skipped:", e.message);
      }
    }
    return r;
  };
}

module.exports = { applySpeechMixin };
