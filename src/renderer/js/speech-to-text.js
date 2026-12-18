// Speech-to-Text (STT) - extracted from index.html
// Functions: _personalityLangToSTT, getSavedSTTLang, saveSTTLang, _resolveLangs, toggleSTT,
//            syncAVChatroomState, _startWebSpeechSTT, startPTT, stopPTT, showSTTLangPicker,
//            startSTT, stopSTT

function toggleSTT() {
  // Legacy — kept for compatibility; PTT now handled by startPTT/stopPTT
  if (_sttActive) {
    stopSTT();
    return;
  }
  startSTT(getSavedSTTLang());
}

// ── Insert transcript at cursor position (not always at the end) ──────
// Fixes two STT UX bugs (22Aug2026):
//  1. Cursor-insert — if the user clicked mid-text to edit, STT now
//     inserts exactly there instead of appending at the end.
//  2. Newline spam — whisper.cpp emits \n between silence-separated
//     segments; we collapse ALL whitespace runs into a single space so
//     every pause no longer looks like an Enter keypress.
function _insertTranscriptAtCursor(input, rawText) {
  if (!input || !rawText) return;
  const clean = rawText.replace(/\s+/g, " ").trim();
  if (!clean) return;
  // [deep-audit w61] The same words must never be typed twice. Whisper sometimes returns the final transcript after
  // a live partial already rendered it, and a disturbed anchor used to append the duplicate (Boss 2026-12-05).
  if (input.value && input.value.replace(/\s+/g, " ").includes(clean)) {
    console.debug("[renderer:stt] duplicate transcript suppressed — already in the input");
    return;
  }

  const selStart = typeof input.selectionStart === "number" ? input.selectionStart : input.value.length;
  const selEnd = typeof input.selectionEnd === "number" ? input.selectionEnd : input.value.length;
  const prefix = input.value.substring(0, selStart);
  const suffix = input.value.substring(selEnd);
  const needSpaceBefore = prefix.length > 0 && !/\s$/.test(prefix);
  const needSpaceAfter = suffix.length > 0 && !/^\s/.test(suffix);
  const insert = (needSpaceBefore ? " " : "") + clean + (needSpaceAfter ? " " : "");

  input.value = prefix + insert + suffix;
  const newPos = selStart + insert.length;
  input.selectionStart = input.selectionEnd = newPos;
  input.focus();
  // Keep the caret visible — scroll the textarea so the newly typed text
  // is on-screen (fixes: "user can't see what STT just typed" when the
  // field is long and the viewport hasn't followed the caret).
  if (typeof input.scrollTop === "number" && typeof input.scrollHeight === "number") {
    const lineHeight = parseFloat(getComputedStyle(input).lineHeight) || 18;
    const caretLine = input.value.slice(0, newPos).split("\n").length;
    const targetScroll = caretLine * lineHeight - input.clientHeight * 0.5;
    input.scrollTop = Math.max(0, Math.min(targetScroll, input.scrollHeight));
  }
  // Let other handlers (command palette, auto-grow, send-btn state) react
  input.dispatchEvent(new Event("input", { bubbles: true }));
}

// STT model first-run download progress (20Sep2026): main-process downloads
// the 1.4GB ggml-medium on first PTT use — show inline progress instead of a
// silent multi-minute stall.
(function _initSTTModelDownloadProgress() {
  try {
    if (typeof window.YOY.onSTTModelDownload !== "function") return;
    let _badge = null;
    window.YOY.onSTTModelDownload(({ pct }) => {
      try {
        const bar = document.getElementById("yoy-mic-btn-status") || document.getElementById("mic-status");
        if (!bar) return;
        if (pct >= 100) {
          if (_badge) {
            _badge.remove();
            _badge = null;
          }
          bar.textContent = "";
          return;
        }
        if (!_badge) {
          _badge = document.createElement("span");
          _badge.style.cssText = "margin-left:6px;font-size:11px;opacity:0.8";
          bar.appendChild(_badge);
        }
        _badge.textContent = "語音模型下載中 " + pct + "%";
      } catch (e) {
        console.warn("[renderer:stt] model-download badge update failed", e);
      }
    });
  } catch (e) {
    console.warn("[renderer:stt] model-download progress listener failed to attach", e);
  }
})();

// Push-to-talk: hold to record, release to transcribe
// C2: sync chatroom AV buttons with Security tab state
// Called at DOMContentLoaded + after saveSecurity() to keep chatroom in sync
let _avSecurityCache = null;
async function syncAVChatroomState() {
  try {
    const status = await window.YOY.getAVSecurityStatus?.();
    if (!status) return;
    _avSecurityCache = status;

    const micBtn = document.getElementById("mic-btn");
    const ttsBtn = document.getElementById("tts-toggle-btn");

    // Mic button — dim and show lock indicator when Security has mic OFF
    if (micBtn) {
      if (!status.micAllowed) {
        micBtn.style.opacity = "0.4";
        micBtn.title = "🔒 Microphone locked — enable in Settings → Security";
        micBtn.dataset.securityLocked = "1";
      } else {
        micBtn.style.opacity = "";
        micBtn.title = "Hold to speak — release to send";
        delete micBtn.dataset.securityLocked;
      }
    }

    // TTS toggle — if speaker is locked OFF in Security, force _ttsEnabled off
    if (!status.speakerAllowed) {
      if (_ttsEnabled) {
        _ttsEnabled = false;
        localStorage.setItem("yoy-tts-on", "0");
      }
      if (ttsBtn) {
        ttsBtn.title = "🔒 Speaker locked — enable in Settings → Security";
        ttsBtn.style.opacity = "0.4";
      }
      updateTTSHeaderBtn();
    } else {
      // ── v1.6.6: Sync cfg.voice.enabled → _ttsEnabled / localStorage ──
      // When /voice on is sent from Telegram/relay, cfg.voice.enabled is set in
      // config.json but the renderer only reads localStorage("yoy-tts-on").
      // This bridge syncs the two so TTS actually activates.
      try {
        const cfg = (await window.YOY.loadConfig?.()) || {};
        if (cfg.voice && typeof cfg.voice.enabled === "boolean") {
          const cfgVoiceOn = cfg.voice.enabled;
          if (cfgVoiceOn && !_ttsEnabled) {
            _ttsEnabled = true;
            localStorage.setItem("yoy-tts-on", "1");
            updateTTSHeaderBtn();
          } else if (!cfgVoiceOn && _ttsEnabled) {
            _ttsEnabled = false;
            localStorage.setItem("yoy-tts-on", "0");
            updateTTSHeaderBtn();
          }
        }
      } catch (e) {
        console.warn("[renderer:stt] cfg.voice.enabled sync skipped", e);
      }
      if (ttsBtn) {
        ttsBtn.style.opacity = "";
        ttsBtn.title = _ttsEnabled ? "Text-to-speech: ON — click to disable" : "Text-to-speech: OFF — click to enable";
      }
    }
  } catch (e) {
    console.warn("[renderer:stt] AV chatroom state sync failed", e);
  }
}

// ── Web Speech STT — MediaRecorder → ffmpeg → whisper-cli (local, offline) ─
// 100% local — no API key, no internet, no OS language pack downloads.
// Uses bundled whisper-cli binary + ggml-medium model (MIT / Apache-2.0 licensed).
// ggml-medium (1.4GB) supports 99 languages with high accuracy including Cantonese (yue), Mandarin (zh),
// Japanese, Korean, and all major CJK languages — proper multilingual, not English-only.
//
// Language code: BCP-47 from personality → _personalityLangToSTT → passed to IPC.
// _localSTT strips region subtag (e.g. yue-Hant-HK → yue) for whisper -l flag.
//
// Boss directive 2026-08-08: STT is built-in only. No cloud fallback. If whisper is missing, user is told to restart (auto-restores).
let _webSpeechRecognizer = null; // kept for stopSTT() compatibility

async function _startWebSpeechSTT(langCode, langAlt) {
  const micBtn = document.getElementById("mic-btn");
  const input = document.getElementById("message-input");

  if (!navigator.mediaDevices?.getUserMedia) {
    showToast("🎤 Microphone not supported in this context.", "error");
    return;
  }

  let stream;
  try {
    stream = await navigator.mediaDevices.getUserMedia(
      typeof _yoyGetMicConstraints === "function" ? _yoyGetMicConstraints() : { audio: true },
    );
  } catch (err) {
    if (err.name === "NotAllowedError" || err.name === "PermissionDeniedError") {
      showToast(
        "🎤 Microphone access denied. Enable mic in Security settings or System Settings → Privacy → Microphone.",
        "error",
      );
    } else if (err.name === "NotFoundError") {
      showToast("🎤 No microphone found. Check your mic is connected.", "error");
    } else {
      showToast("🎤 Mic error: " + err.message, "error");
    }
    return;
  }

  _audioChunks = [];
  _sttActive = true;

  if (micBtn) {
    micBtn.classList.add("recording");
    micBtn.title = "Listening… release to transcribe";
  }

  const mimeType = MediaRecorder.isTypeSupported("audio/webm;codecs=opus")
    ? "audio/webm;codecs=opus"
    : MediaRecorder.isTypeSupported("audio/ogg;codecs=opus")
      ? "audio/ogg;codecs=opus"
      : "";

  try {
    _mediaRecorder = new MediaRecorder(stream, mimeType ? { mimeType } : {});
  } catch (e) {
    console.warn("[renderer:stt] mimeType not accepted, retrying default codec", e);
    _mediaRecorder = new MediaRecorder(stream);
  }

  _mediaRecorder.ondataavailable = (e) => {
    if (e.data && e.data.size > 0) _audioChunks.push(e.data);
  };

  _mediaRecorder.onstop = async () => {
    // p25-U01: tap-vad - VAD auto-stopped this recording; auto-send after transcript
    // W333 FIX: VAD/silence stop NO LONGER auto-sends. Whisper accuracy on a
    // silence-truncated clip is garbage and it was SENT before Boss could
    // review. Transcript now lands in the input for review; Boss presses
    // Enter (or taps mic again to stop in hold mode) to send.
    var _u01AutoSend = false; // was: _vadTapAutoStopped && _vadTapAutoSend
    _vadTapAutoStopped = false;
    stream.getTracks().forEach((t) => t.stop());
    if (_audioChunks.length === 0) {
      stopSTT();
      return;
    }

    const mime = _mediaRecorder ? _mediaRecorder.mimeType || "audio/webm" : "audio/webm";
    const audioBlob = new Blob(_audioChunks, { type: mime });
    _audioChunks = [];

    if (audioBlob.size < 1000) {
      showToast("🎤 Recording too short — hold the mic button while speaking.", "warning");
      stopSTT();
      return;
    }

    if (micBtn) {
      micBtn.innerHTML = "⏳";
      micBtn.title = "Transcribing…";
    }

    try {
      const arrayBuf = await audioBlob.arrayBuffer();
      const result = await window.YOY.invoke("stt:transcribe-local", {
        audioBuffer: Array.from(new Uint8Array(arrayBuf)),
        lang: langCode || "en-AU",
        langAlt: langAlt || null,
      });

      if (result?.success && result.transcript) {
        // p25-U02: if a live partial is on screen, swap in the authoritative
        // final transcript; otherwise legacy cursor insert (hold-mode no-op path).
        if (input && _u02FinalTranscript(input, result.transcript)) {
          // handled by live replace semantics
        } else if (input && input.value.trim() !== "") {
          // Anchors were disturbed (the user edited while speaking) — insert at the cursor, but never twice.
          _insertTranscriptAtCursor(input, result.transcript);
        } else if (input) {
          // [deep-audit w61] The field is empty because the user SENT the message while Whisper was still working.
          // The old code re-inserted the transcript into the cleared field: "send 完之後…又再打多次出嚟" (Boss
          // 2026-12-05). Nothing to do — the words already went out.
          console.debug("[renderer:stt] late transcript discarded — input was cleared (message already sent)");
        }
        // p25-U01: tap-vad auto-send (Telegram-style) - default ON,
        // disable via localStorage yoy-stt-tap-autosend=0
        if (_u01AutoSend && typeof window.sendMessage === "function") {
          try {
            window.sendMessage();
          } catch (e) {
            console.warn("[renderer:stt-vad] auto-send failed", e);
          }
        }
      } else if (result?.success && result.transcript === "") {
        if (input) _u02FinalTranscript(input, ""); // p25-U02: clear ghost partial
        showToast("🎤 No speech detected. Try again.", "warning");
      } else if (result?.optIn) {
        // STT is a built-in path. Never interrupt an active voice session with
        // an external-download dialog: a transient resolver/probe failure must
        // remain recoverable and silent. The main process already distinguishes
        // a genuinely absent engine (optIn:true) from a flaky installed one,
        // but this renderer guard is the final UX backstop.
        showToast("🎤 Voice engine is temporarily unavailable. Please try again — no download is required.", "warning");
      } else if (result?.error?.includes("model not found") || result?.error?.includes("binary not found")) {
        // Boss directive 2026-08-08: STT is 100% built-in. NEVER fall
        // back to external APIs (OpenAI/etc) — that path leaked a 401
        // with the user's key and violates the zero-key principle.
        // Tell the user the honest state instead.
        showToast(
          "🎤 Local voice engine files missing (whisper). Restart YOY — it will auto-restore the engine. No API key is ever needed for voice input.",
          "error",
        );
      } else {
        showToast("🎤 STT error: " + (result?.error || "unknown"), "error");
      }
    } catch (err) {
      showToast("🎤 STT error: " + err.message, "error");
    }

    stopSTT();
  };

  _mediaRecorder.start(1000); // p25-U02: 1s timeslice keeps _audioChunks fresh for live partials

  // p25-U02: live transcript â€” progressive partials while speaking
  _u02StartLive(input, langCode, langAlt);

  // p25-U01: tap-vad mode - AnalyserNode RMS silence monitor auto-stops recording
  if (_vadTap.mode === "tap-vad") {
    _vadTapStartMonitor(stream, micBtn);
  }
}

// -- p25-U01: VAD tap-to-talk (mode "tap-vad") ------------------------------
// Telegram-style UX: tap mic once, speak, VAD auto-stops ~1.6s after speech
// ends, transcript inserted + auto-sent. Hold-to-talk stays the default;
// tap mode is opt-in via config stt.tapMode or localStorage yoy-stt-tapmode.
var _vadTap = { mode: "hold", enabled: false };
var _vadTapStartedAt = 0;
var _vadTapCtx = null;
var _vadTapSrc = null;
var _vadTapAnalyser = null;
var _vadTapRaf = null;
var _vadTapState = null;
var _vadTapAutoStopped = false;
var _vadTapAutoSend = true;

// Pure decision step (unit-tested): returns true when recording should stop.
// state: { spoke, lastVoiceMs, startedAt, silentMs, elapsedMs,
//          silenceThreshold, silenceHoldMs, maxMs }
function _vadStep(state, rms, nowMs) {
  if (!state._t0set) {
    state.startedAt = nowMs;
    state._t0set = true;
  }
  state.elapsedMs = nowMs - state.startedAt;
  if (rms >= state.silenceThreshold) {
    state.spoke = true;
    state.lastVoiceMs = nowMs;
    state.silentMs = 0;
  } else if (state.lastVoiceMs) {
    state.silentMs = nowMs - state.lastVoiceMs;
  }
  if (state.elapsedMs >= state.maxMs) return true;
  if (state.spoke && state.silentMs >= state.silenceHoldMs) return true;
  return false;
}

// Click handler for tap mode (index.html onclick). The tap that STARTED the
// recording fires click <600ms after start - ignore it. A later tap stops.
function micTapClick(event) {
  if (_vadTap.mode !== "tap-vad") return;
  if (!_sttActive) return;
  if (Date.now() - _vadTapStartedAt < 600) return;
  stopSTT();
}

function getSTTTapMode() {
  return _vadTap.mode;
}

function saveSTTTapMode(mode) {
  var m = mode === "tap-vad" ? "tap-vad" : "hold";
  _vadTap.mode = m;
  _vadTap.enabled = m === "tap-vad";
  try {
    localStorage.setItem("yoy-stt-tapmode", m);
  } catch (e) {
    console.warn("[renderer:stt] tap-mode persist failed", e);
  }
}

// localStorage > config.stt.tapMode > hold (legacy zero-change default)
async function _vadTapInit() {
  var ls = null;
  try {
    ls = localStorage.getItem("yoy-stt-tapmode");
  } catch (e) {
    console.warn("[renderer:stt] tap-mode read failed", e);
  }
  if (ls === "tap-vad") {
    // [2026-12-05] Migration: the release now stops the recording, so a stored tap-vad setting would only make the
    // tooltip lie. Normalise to hold once, here, rather than leaving two behaviours in the field.
    _vadTap.mode = "hold";
    _vadTap.enabled = false;
    try {
      localStorage.setItem("yoy-stt-tapmode", "hold");
    } catch (e) {
      console.warn("[renderer:stt] tap-mode migration persist failed", e);
    }
  } else if (ls === "hold") {
    _vadTap.mode = "hold";
    _vadTap.enabled = false;
  } else {
    try {
      var cfg = (await window.YOY.loadConfig?.()) || {};
      // [2026-12-05] config.stt.tapMode is retired: release now stops, so a config value could only make the
      // tooltip lie. Hold is the only mode; the VAD helpers stay for any future explicit opt-in.
      _vadTap.mode = "hold";
      _vadTap.enabled = false;
    } catch (e) {
      console.warn("[renderer:stt] tap-mode config read failed, defaulting to hold", e);
      _vadTap.mode = "hold";
      _vadTap.enabled = false;
    }
  }
  try {
    var mb = document.getElementById("mic-btn");
    if (mb) mb.title = _vadTap.enabled ? "Tap to speak - auto-stops after silence" : "Hold to speak - release to send";
  } catch (e) {
    console.warn("[renderer:stt] mic-btn title sync skipped", e);
  }
}

function _vadTapStopMonitor() {
  try {
    if (_vadTapRaf) {
      clearInterval(_vadTapRaf);
      _vadTapRaf = null;
    }
  } catch (e) {
    console.warn("[renderer:stt] VAD interval clear failed", e);
  }
  try {
    if (_vadTapSrc) {
      _vadTapSrc.disconnect();
      _vadTapSrc = null;
    }
  } catch (e) {
    console.warn("[renderer:stt] VAD source disconnect failed", e);
  }
  _vadTapAnalyser = null;
  try {
    if (_vadTapCtx && _vadTapCtx.state !== "closed") _vadTapCtx.close();
  } catch (e) {
    console.warn("[renderer:stt] VAD AudioContext close failed", e);
  }
  _vadTapCtx = null;
  _vadTapState = null;
}

function _sttTapAutoSendPref() {
  try {
    return localStorage.getItem("yoy-stt-tap-autosend") !== "0";
  } catch (_) {
    return true;
  }
}

function _vadTapStartMonitor(stream, micBtn) {
  _vadTapStopMonitor();
  try {
    var Ctx = window.AudioContext || window.webkitAudioContext;
    if (!Ctx || !stream) return;
    _vadTapCtx = new Ctx();
    _vadTapSrc = _vadTapCtx.createMediaStreamSource(stream);
    _vadTapAnalyser = _vadTapCtx.createAnalyser();
    _vadTapAnalyser.fftSize = 1024;
    _vadTapSrc.connect(_vadTapAnalyser); // analysis only - never routed to output
    var th = parseFloat(localStorage.getItem("yoy-stt-vad-threshold"));
    var hold = parseInt(localStorage.getItem("yoy-stt-vad-silence"), 10);
    _vadTapState = {
      spoke: false,
      lastVoiceMs: 0,
      startedAt: 0,
      silentMs: 0,
      elapsedMs: 0,
      silenceThreshold: isFinite(th) && th > 0 ? th : 0.012,
      silenceHoldMs: isFinite(hold) && hold >= 500 ? hold : 2200, // W333: 1600 cut mid-sentence Cantonese pauses
      maxMs: 60000,
    };
    var buf = new Uint8Array(_vadTapAnalyser.fftSize);
    _vadTapRaf = setInterval(function () {
      if (!_vadTapAnalyser || !_vadTapState) return;
      _vadTapAnalyser.getByteTimeDomainData(buf);
      var sum = 0;
      for (var i = 0; i < buf.length; i++) {
        var v = (buf[i] - 128) / 128;
        sum += v * v;
      }
      var rms = Math.sqrt(sum / buf.length);
      if (_vadStep(_vadTapState, rms, Date.now())) {
        _vadTapAutoStopped = true;
        _vadTapAutoSend = _sttTapAutoSendPref();
        if (micBtn) micBtn.classList.add("vad-auto-stopped");
        _vadTapStopMonitor();
        stopSTT();
      }
    }, 250);
  } catch (err) {
    console.warn("[renderer:stt-vad] monitor failed - VAD unavailable", err);
    _vadTapStopMonitor();
  }
}

async function startPTT(event) {
  event?.preventDefault();
  // C2: block mic if Security has microphone locked OFF
  const micBtn = document.getElementById("mic-btn");
  if (micBtn && micBtn.dataset.securityLocked === "1") {
    showToast("🔒 Microphone is disabled in Security settings. Go to Settings → Security to enable it.", "warning");
    return;
  }
  if (_sttActive) return; // already recording
  // Speaker-to-mic echo: Whisper would transcribe YOY's own TTS, not the user.
  _stopAllTTSForSTT();
  const { lang, langAlt } = await _resolveLangs();
  if (_vadTap.mode === "tap-vad") _vadTapStartedAt = Date.now();
  startSTT(lang, langAlt);
}

// ── Stop ALL TTS playback (Kokoro audio + Web Speech + queue) ─────────
// Called before mic recording starts to prevent speaker→mic echo.
// Safe to call anytime — no-ops when nothing is playing.
function _stopAllTTSForSTT() {
  try {
    // Route 2: Web Speech — cancel any ongoing utterance
    if (window.speechSynthesis) window.speechSynthesis.cancel();
  } catch (e) {
    console.warn("[renderer:stt] speechSynthesis cancel failed", e);
  }
  try {
    // Route 1/3: Kokoro/Piper/native audio element — pause & drop
    if (typeof _ttsAudio !== "undefined" && _ttsAudio) {
      try {
        _ttsAudio.pause();
      } catch (e) {
        console.warn("[renderer:stt] TTS audio pause failed", e);
      }
      try {
        _ttsAudio.src = "";
      } catch (e) {
        console.warn("[renderer:stt] TTS audio src reset failed", e);
      }
      _ttsAudio = null;
    }
  } catch (e) {
    console.warn("[renderer:stt] TTS audio teardown failed", e);
  }
  try {
    // Clear the TTS message queue + reset speaking state
    if (typeof _messageTtsQueue !== "undefined") _messageTtsQueue = [];
    if (typeof _messageTtsInProgress !== "undefined") _messageTtsInProgress = false;
    if (typeof currentSpeakingMessage !== "undefined") currentSpeakingMessage = null;
  } catch (e) {
    console.warn("[renderer:stt] TTS queue reset failed", e);
  }
  try {
    // Update any visible TTS button back to 🔊
    document.querySelectorAll(".tts-btn").forEach((b) => {
      b.textContent = "🔊";
    });
  } catch (e) {
    console.warn("[renderer:stt] TTS button reset failed", e);
  }
}

/**
 * [2026-12-05 Boss directive] Hold-to-talk is the ONLY behaviour: press the mic, speak, release, done.
 * The previous rule let tap-vad mode ignore the release entirely and rely on VAD — which needs a clear
 * speech/silence contrast. In real rooms it never fired, so recording ran until the max window and the user had to
 * press send to make it stop ("開住佢一路講…唔識得自己停", Boss 2026-12-05).
 *
 * What a pointer release should do: STOP. One rule, no modes, no duration exception (Boss 2026-12-05).
 */
function _pttReleaseAction(_mode, _startedAt, _nowMs) {
  // [2026-12-05 Boss directive] Release = stop. Every mode, every duration. The old rule handed tap-vad and
  // quick taps to the VAD monitor, which needs a clear speech/silence contrast; in real rooms it never fired and
  // the recording ran until the max window. A short tap now ends honestly ("Recording too short — hold the mic
  // button while speaking") instead of starting a session that nobody knows how to finish.
  return "stop";
}

function stopPTT(event) {
  event?.preventDefault();
  if (!_sttActive) return; // not recording, nothing to stop
  // [2026-12-05] Unconditional release: the pointer is up, the recording ends. The rule stays a single owner so
  // the behaviour is pinnable, but every mode and every duration now returns "stop".
  if (_pttReleaseAction(_vadTap.mode, _vadTapStartedAt, Date.now()) === "vad") return;
  stopSTT();
}

function showSTTLangPicker(callback) {
  document.getElementById("stt-lang-modal")?.remove();
  const saved = getSavedSTTLang();
  const opts = STT_LANGUAGES.map(
    (l) => '<option value="' + l.code + '"' + (l.code === saved ? " selected" : "") + ">" + l.label + "</option>",
  ).join("");
  const modal = document.createElement("div");
  modal.id = "stt-lang-modal";
  modal.style.cssText =
    "position:fixed;inset:0;background:rgba(0,0,0,0.45);z-index:9999;display:flex;align-items:center;justify-content:center;";
  modal.innerHTML =
    '<div style="background:var(--white);border-radius:14px;padding:24px;min-width:300px;max-width:380px;box-shadow:0 8px 32px rgba(0,0,0,0.2);">' +
    '<h3 style="margin:0 0 6px 0;font-size:16px;">Choose your language</h3>' +
    '<p style="margin:0 0 14px 0;font-size:12px;color:var(--muted);">STT can\'t auto-detect — pick your language once, YOY remembers it.</p>' +
    '<select id="stt-lang-select" style="width:100%;padding:9px;border-radius:8px;border:1px solid var(--border);font-size:14px;margin-bottom:14px;">' +
    opts +
    "</select>" +
    '<label style="display:flex;align-items:center;gap:8px;font-size:12px;color:var(--muted);margin-bottom:16px;">' +
    '<input type="checkbox" id="stt-remember" checked> Remember this choice' +
    "</label>" +
    // [2026-12-05] Tap-to-talk removed: hold-to-talk is the only behaviour (Boss directive).
    '<div style="display:flex;gap:8px;">' +
    '<button onclick="document.getElementById(\'stt-lang-modal\').remove()" style="flex:1;padding:9px;border-radius:8px;border:1px solid var(--border);background:transparent;cursor:pointer;">Cancel</button>' +
    '<button id="stt-confirm-btn" style="flex:1;padding:9px;border-radius:8px;border:none;background:var(--primary);color:white;cursor:pointer;font-weight:600;">🎤 Start Speaking</button>' +
    "</div>" +
    "</div>";
  document.body.appendChild(modal);
  modal.addEventListener("click", (e) => {
    if (e.target === modal) modal.remove();
  });
  document.getElementById("stt-confirm-btn").onclick = () => {
    const code = document.getElementById("stt-lang-select")?.value || "en-US";
    if (document.getElementById("stt-remember")?.checked !== false) saveSTTLang(code);
    saveSTTTapMode("hold"); // [2026-12-05] hold is the only mode
    document.getElementById("stt-lang-modal")?.remove();
    if (callback) callback(code);
    else startSTT(code);
    // Picker-started recording binds no mouseup outlet (the modal ate the
    // pointer) - wire mic click + Esc/pointerdown as stop outlets.
    setTimeout(() => {
      const mic = document.getElementById("mic-btn");
      if (mic) {
        mic.onclick = (ev) => {
          ev.preventDefault();
          ev.stopPropagation();
          stopSTT();
          mic.onclick = null;
        };
      }
      const _keyStop = (ev) => {
        if (ev.key === "Escape") {
          stopSTT();
          cleanup();
        }
      };
      const _ptrStop = (ev) => {
        if (ev.target && ev.target.id !== "mic-btn" && ev.target.closest && !ev.target.closest("#mic-btn")) {
          stopSTT();
          cleanup();
        }
      };
      const cleanup = () => {
        document.removeEventListener("keydown", _keyStop);
        document.removeEventListener("pointerdown", _ptrStop);
        const m = document.getElementById("mic-btn");
        if (m) m.onclick = null;
      };
      document.addEventListener("keydown", _keyStop);
      document.addEventListener("pointerdown", _ptrStop);
    }, 0);
  };
}

async function startSTT(langCode, langAlt) {
  // Resolve languages — if no explicit code, read from personality config
  let _lang = langCode,
    _langAlt = langAlt;
  if (!_lang) {
    const resolved = await _resolveLangs();
    _lang = resolved.lang;
    _langAlt = resolved.langAlt;
  }

  _stopAllTTSForSTT(); // picker entry skips startPTT - same speaker-to-mic echo stop

  // ── STT: Always use local Whisper (ggml-medium.bin, 99 languages) ────
  // Edge/custom API STT path removed — whisper is the only STT engine.
  _startWebSpeechSTT(_lang, _langAlt);
}

function stopSTT() {
  _sttActive = false;
  // p25-U01: tear down VAD monitor + audio graph (no-op in hold mode)
  _vadTapStopMonitor();
  // p25-U02: stop the live-partial timer; anchor data is kept for the
  // final transcript that onstop is about to produce (late partials discard).
  _u02StopLive();
  // Stop Web Speech recognizer if active
  if (_webSpeechRecognizer) {
    try {
      _webSpeechRecognizer.abort();
    } catch (e) {
      console.warn("[renderer:speech-to-text:621]", e);
    }
    _webSpeechRecognizer = null;
  }
  // Stop MediaRecorder if active (custom API path)
  if (_mediaRecorder && _mediaRecorder.state === "recording") {
    try {
      _mediaRecorder.stop();
    } catch (e) {
      console.warn("[renderer:speech-to-text:628]", e);
    }
  }
  _mediaRecorder = null;
  const btn = document.getElementById("mic-btn");
  if (btn) {
    btn.innerHTML = "🎤";
    btn.classList.remove("recording");
    btn.title = "Voice input";
  }
}

// Right-click mic = change language (context menu)
// macOS fires a synthetic contextmenu on ~500ms mic long-press mid-PTT;
// swallow it so a hold-to-talk session is not killed by the picker popup.
// A genuine right-click when NOT recording still opens the picker.
document.addEventListener("DOMContentLoaded", () => {
  const btn = document.getElementById("mic-btn");
  if (!btn) return;
  btn.addEventListener("contextmenu", (e) => {
    e.preventDefault();
    if (_sttActive) return; // recording in progress — long-press false positive
    showSTTLangPicker();
  });
});

function loadSTTLangIntoSettings() {
  const sel = document.getElementById("stt-lang-setting");
  if (sel) sel.value = getSavedSTTLang();
}

// ── Auto-export to window (for cross-file scope sharing) ──
window._startWebSpeechSTT = _startWebSpeechSTT;
window.loadSTTLangIntoSettings = loadSTTLangIntoSettings;
window.showSTTLangPicker = showSTTLangPicker;
window.getSTTTapMode = getSTTTapMode;
window.saveSTTTapMode = saveSTTTapMode;
window.micTapClick = micTapClick;
window.startPTT = startPTT;
window.startSTT = startSTT;
window.stopPTT = stopPTT;
window.stopSTT = stopSTT;
window.syncAVChatroomState = syncAVChatroomState;
window.toggleSTT = toggleSTT;
document.addEventListener("DOMContentLoaded", function () {
  _vadTapInit();
});
