// ── P0 Global TTS Bus (idempotent) ──────────────────────────────────────────
// Single arbiter across ALL TTS engines (auto-speak / button / stop).
// Any engine claiming the bus invalidates every other engine's chunk loops,
// killing the dual-voice echo (two engines speaking simultaneously).
if (!window.__YOY_TTS_BUS) {
  window.__YOY_TTS_BUS = {
    _epoch: 0,
    claim(owner) {
      this._epoch += 1;
      this[owner] = this._epoch;
      // A failed cancel() here is the DUAL-VOICE echo this bus exists to kill:
      // the previous engine's utterance survives into the new owner's turn.
      try { window.speechSynthesis.cancel(); }
      catch (e) { console.warn("[renderer:enhancement-stt:11] TTS bus claim — speechSynthesis.cancel() failed (previous utterance may keep speaking):", e?.message || e); }
      return this._epoch;
    },
    isCurrent(owner) { return this[owner] === this._epoch; },
  };
}


      // ════════════════════════════════════════════════════════════════════
      // STT — Speech-to-Text (Web Speech API, 45+ languages)
      // ════════════════════════════════════════════════════════════════════


      // biome-ignore lint/style/useConst: _mediaRecorder is reassigned cross-file (index.html) — const crashes it (Aug 2026 incident)
      let _mediaRecorder = null;
      // biome-ignore lint/style/useConst: _audioChunks is reassigned cross-file (index.html) — const crashes it (Aug 2026 incident)
      let _audioChunks = [];
      // biome-ignore lint/style/useConst: _sttActive is reassigned cross-file (index.html) — const crashes it (Aug 2026 incident)
      let _sttActive = false;

      // Maps personality langPrimary short-codes → Google Speech API BCP-47 codes
      function _personalityLangToSTT(code) {
        // Full BCP-47 map: personality short-code → Web Speech STT / Whisper recognised code
        // Every language in p-lang-primary must have an entry here
        const MAP = {
          // English variants
          en: "en-AU",
          "en-AU": "en-AU",
          "en-US": "en-US",
          "en-GB": "en-GB",
          // Chinese
          "zh-HK": "zh-HK", // Cantonese HK — Web Speech uses zh-HK (yue-Hant-HK for Cloud API only)
          "zh-TW": "zh-TW", // Traditional Chinese Taiwan
          "zh-CN": "zh-CN", // Simplified Chinese Mainland
          zh: "zh-CN", // Generic Chinese → Simplified
          // East Asian
          ja: "ja-JP",
          ko: "ko-KR",
          // European Romance
          es: "es-ES",
          "es-MX": "es-MX",
          fr: "fr-FR",
          de: "de-DE",
          it: "it-IT",
          pt: "pt-PT",
          "pt-BR": "pt-BR",
          ro: "ro-RO",
          ca: "ca-ES",
          // European Germanic/Nordic
          nl: "nl-NL",
          sv: "sv-SE",
          da: "da-DK",
          no: "nb-NO",
          nb: "nb-NO",
          fi: "fi-FI",
          af: "af-ZA",
          cy: "cy-GB",
          // Eastern European / Slavic
          pl: "pl-PL",
          ru: "ru-RU",
          uk: "uk-UA",
          cs: "cs-CZ",
          sk: "sk-SK",
          hr: "hr-HR",
          bg: "bg-BG",
          sl: "sl-SI",
          lt: "lt-LT",
          lv: "lv-LV",
          et: "et-EE",
          // Turkic
          tr: "tr-TR",
          // Middle East
          ar: "ar-SA",
          he: "he-IL",
          // South Asian
          hi: "hi-IN",
          ta: "ta-IN",
          // Southeast Asian
          th: "th-TH",
          vi: "vi-VN",
          id: "id-ID",
          ms: "ms-MY",
          tl: "fil-PH",
          fil: "fil-PH",
          // African / Other
          sw: "sw-KE",
          el: "el-GR",
          hu: "hu-HU",
          az: "az-AZ",
          uz: "uz-UZ",
          is: "is-IS",
        };
        return code ? MAP[code] || code : "en-AU";
      }

      function getSavedSTTLang() {
        try {
          return localStorage.getItem("yoy-stt-lang") || null;
        } catch (e) { console.warn("[renderer:enhancement-stt:112] localStorage read failed — treating as no saved STT lang:", e?.message || e); return null; }
      }
      function saveSTTLang(code) {
        try {
          localStorage.setItem("yoy-stt-lang", code);
        } catch (e) { console.warn("[renderer:enhancement-stt:542]", e); }
      }

      // Resolve STT language from: (1) explicit saved preference, (2) personality langPrimary from config
      async function _resolveLangs() {
        try {
          const cfg = (await window.YOY.loadConfig?.()) || {};
          // Precedence: picker choice (localStorage) → personality langPrimary → en-AU. (FIX 23Aug2026, git history)
          const saved = getSavedSTTLang();
          if (saved && saved !== "auto") {
            return {
              lang: saved,
              langAlt: null,
            };
          }
          // [2026-12-03] UI language must be the next source of truth: an instance with no
          // personality.langPrimary (common on fresh profiles) used to fall through to "en", so a Cantonese
          // speaker dictating into it got `-l en` and whisper returned an English TRANSLATION of the sentence
          // ("九唔搭八" from the user's side). ui.language is what they actually chose in the app.
          const primary =
            cfg.personality?.langPrimary || cfg.langPrimary || cfg.ui?.language || "en";
          const secondary =
            cfg.personality?.langSecondary || cfg.langSecondary || "none";
          return {
            lang: _personalityLangToSTT(primary),
            langAlt:
              secondary && secondary !== "none"
                ? _personalityLangToSTT(secondary)
                : null,
          };
        } catch (e) { console.warn("[renderer:enhancement-stt:151] _resolveLangs failed — falling back to en-AU:", e?.message || e);
          return { lang: "en-AU", langAlt: null };
        }
      }

      function saveSTTLangFromSettings() {
        const code =
          document.getElementById("stt-lang-setting")?.value || "en-US";
        saveSTTLang(code);
        // Also update the stt-provider if shown
        showToast("STT language saved!", "success");
      }

      // ── TTS PROVIDER CHANGE ──────────────────────────────────────────────
      function onTTSProviderChange() {
        const prov =
          document.getElementById("tts-provider")?.value || "webspeech";
        const keyInput = document.getElementById("tts-apikey");
        if (keyInput) {
          keyInput.placeholder =
            prov === "webspeech"
              ? "API Key (not needed for Web Speech — free)"
              : prov === "openai"
                ? "OpenAI API key (sk-...)"
                : prov === "elevenlabs"
                  ? "ElevenLabs API key"
                  : prov === "azure"
                    ? "Azure subscription key"
                    : prov === "google"
                      ? "Google Cloud API key"
                      : "API Key";
        }
        _onTTSUpdateModels(); // also refresh model dropdown
      }
      function onTTSVoiceChange() {} // reserved for future per-provider voice lists

      // ── LANGUAGE DETECTION (25+ scripts / languages) ─────────────────────
      function detectLangDesktop(text) {
        if (!text || text.length < 3) return navigator.language || "en-US";
        const s = text.slice(0, 500);
        const len = s.replace(/\s/g, "").length || 1;
        const c = {
          cjk: (s.match(/[\u4e00-\u9fff\u3400-\u4dbf\uf900-\ufaff]/g) || [])
            .length,
          kana: (s.match(/[\u3040-\u30ff]/g) || []).length,
          hangul: (s.match(/[\uac00-\ud7af\u1100-\u11ff]/g) || []).length,
          arabic: (s.match(/[\u0600-\u06ff]/g) || []).length,
          hebrew: (s.match(/[\u05d0-\u05ff]/g) || []).length,
          devan: (s.match(/[\u0900-\u097f]/g) || []).length,
          bengali: (s.match(/[\u0980-\u09ff]/g) || []).length,
          tamil: (s.match(/[\u0b80-\u0bff]/g) || []).length,
          telugu: (s.match(/[\u0c00-\u0c7f]/g) || []).length,
          kannada: (s.match(/[\u0c80-\u0cff]/g) || []).length,
          malayal: (s.match(/[\u0d00-\u0d7f]/g) || []).length,
          thai: (s.match(/[\u0e00-\u0e7f]/g) || []).length,
          lao: (s.match(/[\u0e80-\u0eff]/g) || []).length,
          myanmar: (s.match(/[\u1000-\u109f]/g) || []).length,
          khmer: (s.match(/[\u1780-\u17ff]/g) || []).length,
          cyril: (s.match(/[\u0400-\u04ff]/g) || []).length,
          greek: (s.match(/[\u0370-\u03ff]/g) || []).length,
          ethiop: (s.match(/[\u1200-\u137f]/g) || []).length,
          sinhala: (s.match(/[\u0d80-\u0dff]/g) || []).length,
          tibetan: (s.match(/[\u0f00-\u0fff]/g) || []).length,
        };
        if (c.kana / len > 0.05) return "ja-JP";
        if (c.hangul / len > 0.05) return "ko-KR";
        if (c.arabic / len > 0.05) return "ar-SA";
        if (c.hebrew / len > 0.05) return "he-IL";
        if (c.devan / len > 0.05) return "hi-IN";
        if (c.bengali / len > 0.05) return "bn-BD";
        if (c.tamil / len > 0.05) return "ta-IN";
        if (c.telugu / len > 0.05) return "te-IN";
        if (c.kannada / len > 0.05) return "kn-IN";
        if (c.malayal / len > 0.05) return "ml-IN";
        if (c.thai / len > 0.05) return "th-TH";
        if (c.myanmar / len > 0.05) return "my-MM";
        if (c.khmer / len > 0.05) return "km-KH";
        if (c.lao / len > 0.05) return "lo-LA";
        if (c.cyril / len > 0.05) {
          // Cyrillic: distinguish Ukrainian (і ї є ґ) from Russian
          const ukChars = (text.match(/[іїєґІЇЄҐ]/g) || []).length;
          return ukChars / len > 0.02 ? "uk-UA" : "ru-RU";
        }
        if (c.greek / len > 0.05) return "el-GR";
        if (c.ethiop / len > 0.05) return "am-ET";
        if (c.sinhala / len > 0.05) return "si-LK";
        if (c.tibetan / len > 0.05) return "bo";
        if (c.cjk / len > 0.1) {
          const nav = (navigator.language || "").toLowerCase();
          if (nav.startsWith("zh-hk") || nav.startsWith("zh-yue"))
            return "zh-HK";
          if (nav.startsWith("zh-tw") || nav.startsWith("zh-mo"))
            return "zh-TW";
          return "zh-CN";
        }
        return navigator.language || "en-US";
      }

      function pickDesktopVoice(langCode, gender) {
        const voices = window.speechSynthesis?.getVoices() || [];
        if (!voices.length) return null;
        const lc = langCode.toLowerCase();
        const l2 = langCode.split("-")[0].toLowerCase();
        // Exact match first (e.g. zh-HK not zh-CN when user chose Cantonese)
        const exact = voices.filter((v) => v.lang.toLowerCase() === lc);
        const prefix = voices.filter((v) =>
          v.lang.toLowerCase().startsWith(l2),
        );
        const pool = exact.length ? exact : prefix.length ? prefix : voices;
        if (gender === "female") {
          const f = pool.find((v) =>
            /female|woman|girl|samantha|siri|zira|vicki|karen/i.test(v.name),
          );
          if (f) return f;
        }
        if (gender === "male") {
          const m = pool.find((v) =>
            /male|man|alex|david|daniel|fred/i.test(v.name),
          );
          if (m) return m;
        }
        return pool[0] || null;
      }

      // ── UNIFIED speakText() — Web Speech default, cloud premium ─────────
      // v1.5.197: TTS header toggle — quick on/off button in top toolbar
      // BUG FIX: Read from config.json first (authoritative), fall back to localStorage
      // v1.6.7: First-install default — TTS ON, English, Kokoro Bella voice
      const _ttsStored = localStorage.getItem("yoy-tts-on");
      let _ttsEnabled;
      if (_ttsStored === null) {
        // ── FIRST INSTALL: Default TTS to ON ──
        _ttsEnabled = true;
        localStorage.setItem("yoy-tts-on", "1");
      } else {
        _ttsEnabled = _ttsStored === "1";
      }
      // On startup, check config.json for voice.enabled and use it as source of truth
      (async () => {
        try {
          const cfg = await window.YOY?.loadConfig?.();
          if (cfg?.voice && typeof cfg.voice.enabled === 'boolean') {
            _ttsEnabled = cfg.voice.enabled;
            localStorage.setItem('yoy-tts-on', _ttsEnabled ? '1' : '0');
            updateTTSHeaderBtn();
          }
        } catch (e) { console.warn("[renderer:enhancement-stt:720]", e); }
      })();
      let _suppressTTS = false; // True during history load — prevents all past messages from being spoken on startup
      // ── TOPIC-SWITCH TTS FIX: expose setter so topic-sidebar.js can suppress
      // auto-speak while re-rendering a topic's history (prevents replaying the
      // entire topic from the beginning on every switch). ──
      window._suppressTTS = false; // mirror state on window for cross-file reads
      window._setSuppressTTS = (v) => {
        _suppressTTS = !!v;
        window._suppressTTS = _suppressTTS;
        if (_suppressTTS && typeof window._stopAllTTS === 'function') window._stopAllTTS();
      };
      function updateTTSHeaderBtn() {
        const btn = document.getElementById("tts-toggle-btn");
        if (!btn) return;
        btn.textContent = _ttsEnabled ? "🔊" : "🔇";
        btn.title = _ttsEnabled
          ? "Text-to-speech: ON — click to disable"
          : "Text-to-speech: OFF — click to enable";
        btn.style.background = _ttsEnabled ? "var(--primary-light)" : "";
        btn.style.border = _ttsEnabled ? "1px solid var(--primary)" : "";
      }
      async function toggleTTSFromHeader() {
        // C2: if Security has speaker locked OFF, don't allow enabling
        if (_avSecurityCache && !_avSecurityCache.speakerAllowed) {
          showToast(
            "🔒 Speaker is disabled in Security settings. Go to Settings → Security to enable it.",
            "warning",
          );
          return;
        }
        _ttsEnabled = !_ttsEnabled;
        localStorage.setItem("yoy-tts-on", _ttsEnabled ? "1" : "0");
        // PERSIST FIX: Get current config, merge voice.enabled, save back — never wipe
        try {
          const _cfg = (await window.YOY?.getConfig?.()) || {};
          _cfg.voice = _cfg.voice || {};
          _cfg.voice.enabled = _ttsEnabled;
          window.YOY?.saveConfig?.(_cfg);
        } catch(e) { console.warn('TTS config save failed:', e.message); }
        updateTTSHeaderBtn();
        showToast(
          _ttsEnabled ? "🔊 Text-to-speech ON" : "🔇 Text-to-speech OFF",
          "info",
        );
        if (!_ttsEnabled) {
          // Stop all TTS immediately — audio players + Web Speech + queue
          if (_ttsAudio) {
            try { _ttsAudio.pause(); }
            catch (e) { console.warn("[renderer:enhancement-stt:342] TTS toggled OFF but audio pause() failed — audio may continue playing:", e?.message || e); }
            _ttsAudio = null;
          }
          window.speechSynthesis?.cancel();
          _ttsSegQueue = [];
          _ttsPlaying = false;
          _streamTTSActive = false;
          _streamTTSBuffer = "";
          if (currentSpeakingMessage) { currentSpeakingMessage = null; }
        }
      }
      document.addEventListener("DOMContentLoaded", () => {
        updateTTSHeaderBtn();
        syncAVChatroomState(); // C2: sync mic/speaker chatroom state with Security settings on startup

        // v1.6.6: Listen for real-time voice toggle from relay (/voice on|off via Telegram)
        // When relay changes cfg.voice.enabled, it sends this IPC → renderer syncs immediately
        if (window.YOY?.onVoiceToggle) {
          window.YOY.onVoiceToggle((data) => {
            if (data && typeof data.enabled === "boolean") {
              _ttsEnabled = data.enabled;
              localStorage.setItem("yoy-tts-on", _ttsEnabled ? "1" : "0");
              updateTTSHeaderBtn();
              showToast(
                _ttsEnabled ? "🔊 Voice ON (from remote)" : "🔇 Voice OFF (from remote)",
                "info"
              );
              if (!_ttsEnabled) {
                // Stop all active TTS
                if (_ttsAudio) {
                  try { _ttsAudio.pause(); }
                  catch (e) { console.warn("[renderer:enhancement-stt:369] remote voice OFF — audio pause() failed, audio may continue:", e?.message || e); }
                  _ttsAudio = null;
                }
                window.speechSynthesis?.cancel();
                _ttsSegQueue = [];
                _ttsPlaying = false;
                _streamTTSActive = false;
                _streamTTSBuffer = "";
                if (currentSpeakingMessage) { currentSpeakingMessage = null; }
              }
            }
          });
        }
      });

      let _ttsAudio = null;
      let _ttsPending = false; // guard: prevent concurrent speakText() calls
      // ── TTS segment queue — outer scope so _speakWebSpeech can reach it ──────
      let _ttsSegQueue = []; // plain-text segments waiting to be spoken
      let _ttsPlaying = false; // true while audio is actively playing

      // ── Topic-aware TTS: stop everything immediately ──────────────────────
      function _stopAllTTS() {
        _ttsSegQueue = [];
        _ttsPlaying = false;
        _ttsPending = false;
        if (_ttsAudio) {
          try { _ttsAudio.pause(); URL.revokeObjectURL(_ttsAudio.src); }
          catch (e) { console.warn("[renderer:enhancement-stt:394] _stopAllTTS — audio pause/revoke failed (audio or blob may leak):", e?.message || e); }
          _ttsAudio = null;
        }
        if (window.speechSynthesis) {
          try { window.speechSynthesis.cancel(); }
          catch (e) { console.warn("[renderer:enhancement-stt:398] _stopAllTTS — speechSynthesis.cancel() failed, Web Speech may keep talking:", e?.message || e); }
        }
      }
      window._stopAllTTS = _stopAllTTS;

      function _ttsEnqueue(plain) {
        _ttsSegQueue.push(plain);
      }
      function _ttsClearQueue() {
        _ttsSegQueue = [];
        _ttsPlaying = false;
      }
      function _ttsDequeueNext() {
        if (_ttsPlaying || _ttsPending || _ttsSegQueue.length === 0) return;
        const next = _ttsSegQueue.shift();
        speakText(next); // speakText sets _ttsPlaying=true; onended advances the queue
      } // (double-speak fix)

      // ── TTS config cache — avoid disk read on every TTS call ─────────────────
      let _ttsCfgCache = null;
      let _ttsCfgCacheAt = 0;
      let _ttsAvCache = null;
      let _ttsAvCacheAt = 0;
      const TTS_CFG_TTL = 60000; // 1 min — invalidated by savePersonality()
      const TTS_AV_TTL = 30000; // 30 sec — invalidated by saveSecurity()

      async function _getTTSConfig() {
        if (_ttsCfgCache && Date.now() - _ttsCfgCacheAt < TTS_CFG_TTL)
          return _ttsCfgCache;
        try {
          _ttsCfgCache = (await window.YOY.loadConfig?.()) || {};
          _ttsCfgCacheAt = Date.now(); // stamp ONLY on success
        } catch (e) {
          // Degraded read. Do NOT cache the empty object: a transient IPC hiccup
          // used to pin voice.enabled=undefined ("TTS dead") for a full 60s TTL.
          console.warn("[renderer:enhancement-stt:429] loadConfig() failed — using last known/empty config WITHOUT caching:", e?.message || e);
          return _ttsCfgCache || {};
        }
        return _ttsCfgCache;
      }

      async function _getTTSAvStatus() {
        if (_ttsAvCache !== null && Date.now() - _ttsAvCacheAt < TTS_AV_TTL)
          return _ttsAvCache;
        try {
          _ttsAvCache = (await window.YOY.getAVSecurityStatus?.()) || null;
        } catch (e) {
          // Fail-open by design (TTS keeps working) but must not be invisible:
          // the consumer treats null as "no restriction".
          console.warn("[renderer:enhancement-stt:441] getAVSecurityStatus() failed — AV gate failing OPEN (speaker policy unchecked):", e?.message || e);
          _ttsAvCache = null;
        }
        _ttsAvCacheAt = Date.now();
        return _ttsAvCache;
      }

      // Call after save to bust caches immediately
      function _invalidateTTSCache() {
        _ttsCfgCache = null;
        _ttsAvCache = null;
      }

      // ── TTS text truncation — speak first 2-3 sentences only ──────────────
      // No truncation — full text is spoken via the queue system.
      // Long texts are split into ~500-char sentence chunks by _splitForSpeech() before enqueue.
      // This ensures Web Speech (which can silently drop very long utterances) always completes.
      function _truncateForSpeech(text) {
        return text;
      } // passthrough — no truncation

      // Split long text into sentence-boundary chunks for reliable Web Speech playback
      function _splitForSpeech(text) {
        const MAX = 200; // Web Speech drops text >200 chars on iOS/macOS — keep chunks small
        if (text.length <= MAX) {
          // Remove trailing punctuation (Web Speech sounds better without it)
          return [text.replace(/[。！？、，；：""''））.!?]+$/, "")];
        }
        const chunks = [];
        // Split on sentence-ending punctuation followed by space or end-of-string
        const sentences = text.match(
          /[^.!?。！？]+[.!?。！？]+(?:\s|$)|[^.!?。！？]+$/g,
        ) || [text];
        let current = "";
        for (const s of sentences) {
          if ((current + s).length > MAX && current.length > 0) {
            // Strip trailing punctuation before pushing
            chunks.push(
              current.trim().replace(/[。！？、，；：""''））.!?]+$/, ""),
            );
            current = s;
          } else {
            current += s;
          }
        }
        if (current.trim()) {
          // Strip trailing punctuation from final chunk
          chunks.push(
            current.trim().replace(/[。！？、，；：""''））.!?]+$/, ""),
          );
        }
        // Hard-split residual chunks > MAX — Web Speech silently drops over-long utterances. (FIX 14Oct2026 D40-F001, git history)
        const finalChunks = [];
        for (const c of chunks) {
          let rest = c;
          while (rest.length > MAX) {
            // Prefer a space boundary; CJK/URLs have none → hard cut at MAX.
            let cut = rest.lastIndexOf(" ", MAX);
            if (cut <= 0) cut = MAX;
            finalChunks.push(rest.slice(0, cut).trim());
            rest = rest.slice(cut).trim();
          }
          if (rest) finalChunks.push(rest);
        }
        return finalChunks.length
          ? finalChunks
          : [text.replace(/[。！？、，；：""''））.!?]+$/, "")];
      }

      // Plays a base64 WAV string via Audio API. Returns a Promise that resolves when done.
      // 2026-09-23: auto-detects MP3 (Edge neural) via magic bytes — type set correctly for <audio>.
      function _playWavBase64(base64) {
        return new Promise((resolve) => {
          const _pb = Uint8Array.from(atob(base64), (c) => c.charCodeAt(0));
          const _isMp3 = _pb.length > 3 && ((_pb[0] === 0x49 && _pb[1] === 0x44 && _pb[2] === 0x33) || (_pb[0] === 0xff && (_pb[1] & 0xe0) === 0xe0));
          const blob = new Blob([_pb], { type: _isMp3 ? "audio/mpeg" : "audio/wav" });
          const url = URL.createObjectURL(blob);
          if (_ttsAudio) {
            try {
              _ttsAudio.pause();
              URL.revokeObjectURL(_ttsAudio.src);
            } catch (e) {
              console.warn("[renderer:enhancement-stt:528] previous audio pause/revoke failed — voices may overlap and blob URL leaks:", e?.message || e);
            }
          }
          _ttsAudio = new Audio(url);
          _ttsAudio.onended = () => {
            _ttsPlaying = false;
            _ttsAudio = null;
            URL.revokeObjectURL(url);
            _ttsDequeueNext();
            resolve();
          };
          _ttsAudio.onerror = () => {
            _ttsPlaying = false;
            _ttsAudio = null;
            URL.revokeObjectURL(url);
            _ttsDequeueNext();
            resolve();
          };
          _ttsPlaying = true;
          _ttsAudio.play().catch((e) => {
            console.warn("[renderer:enhancement-stt:567] audio play() rejected (autoplay policy or decode error) — chunk skipped:", e?.message || e);
            _ttsPlaying = false;
            _ttsAudio = null;
            resolve();
          });
        });
      }

      // One-time per-session nudge: shown when Piper is used instead of a missing OS voice.
      const _piperNudgeShown = false;



// ── Window exports for HTML onclick access ──
window.toggleTTSFromHeader = toggleTTSFromHeader;
window.SKILL_PROVIDERS = SKILL_PROVIDERS; // ← expose for capabilities-skills.js

// ── Wave 3: Live Registry Overlay (ONLY TRUTH) ─────────────────────────────
// Capability tab reads live models from the unified registry (workspace-first,
// weekly-synced from GitHub). Hardcoded SKILL_PROVIDERS remains as fallback +
// provides endpoint/keyId metadata the registry doesn't carry.
// uiPlacement flag → capability key mapping.
const _CAP_FLAG_MAP = {
  search: null, // search models resolved via capabilities.webSearch
  imagegen: "imageGenSelectable",
  videogen: "videoGenSelectable",
  musicgen: "musicGenSelectable",
  tts: "ttsSelectable",
  stt: "sttSelectable",
  vision: "visionSelectable",
  imageedit: "imageGenSelectable",
};

/**
 * Merge live registry models into SKILL_PROVIDERS per capability.
 * Keeps hardcoded provider endpoint/keyId; replaces models[] with registry truth
 * where the registry has models for that provider. Falls back to hardcoded list
 * if registry fetch fails or has no entries (graceful degradation).
 */
/**
 * Group live registry models by capability and collect provider metadata.
 * Single owner for the grouping pass over the live registry list.
 */
function _registryGroupByCapability(live) {
  const byCap = {};
  const provMeta = {}; // prov -> { endpoint, name } from registry provider meta
  for (const m of live) {
    const up = m.uiPlacement || {};
    const prov = (m.provider || (m.id || "").split("/")[0]).toLowerCase();
    if (!provMeta[prov]) {
      provMeta[prov] = {
        endpoint: m.providerBaseUrl || "",
        name: m.providerName || prov,
      };
    }
    // Search cap has no dedicated uiPlacement flag — resolve via capability
    const caps = m.capabilities || {};
    const isSearchModel = !!(caps && typeof caps === "object" && caps.webSearch === true);
    // Resolve which capabilities this model belongs to
    for (const [cap, flag] of Object.entries(_CAP_FLAG_MAP)) {
      if (cap === "search" ? isSearchModel : (flag && up[flag] === true)) {
        if (!byCap[cap]) byCap[cap] = {};
        if (!byCap[cap][prov]) byCap[cap][prov] = [];
        byCap[cap][prov].push({
          value: (m.id || "").split("/").slice(1).join("/") || m.id,
          label: m.label || m.id,
          contextWindow: m.contextWindow,
          costTier: m.costTier,
          costIn: m.costIn,
          costOut: m.costOut,
        });
      }
    }
  }
  return { byCap, provMeta };
}

/**
 * Merge grouped registry models into SKILL_PROVIDERS per capability.
 * Registry is truth for models where it has entries; keeps provider
 * endpoint/keyId from the hardcoded fallback definitions.
 */
function _mergeRegistryIntoProviders(byCap, provMeta) {
  const merged = window.SKILL_PROVIDERS || SKILL_PROVIDERS || {};
  for (const [cap, provMap] of Object.entries(byCap)) {
    const capList = merged[cap] || [];
    for (const [prov, models] of Object.entries(provMap)) {
      const existing = capList.find((p) => (p.value || "").toLowerCase() === prov);
      if (existing) {
        // Registry is truth for models — but only if it has entries
        if (models.length > 0) existing.models = models;
      } else {
        const meta = provMeta[prov] || {};
        capList.push({
          value: prov,
          label: meta.name || prov.charAt(0).toUpperCase() + prov.slice(1),
          endpoint: meta.endpoint || "",
          keyId: prov,
          models,
          registrySource: true,
        });
      }
    }
    merged[cap] = capList;
  }
  window.SKILL_PROVIDERS = merged;
  return merged;
}

/**
 * Re-render any already-built dropdowns so registry truth reaches the UI
 * even when the Capabilities tab was rendered before the async merge.
 * Preserves the user's current selection when still valid (best-effort).
 */
function _refreshCapabilityDropdowns(merged) {
  try {
    for (const cap of Object.keys(_CAP_FLAG_MAP)) {
      const sel = document.getElementById("sk-" + cap + "-provider");
      const list = merged[cap];
      if (!sel || !Array.isArray(list) || list.length === 0) continue;
      const curProv = sel.value;
      sel.innerHTML = list
        .map((p) => '<option value="' + p.value + '">' + (p.label || p.value) + "</option>")
        .join("");
      if (curProv && list.some((p) => p.value === curProv)) sel.value = curProv;
      const modSel = document.getElementById("sk-" + cap + "-model");
      const provDef = list.find((p) => p.value === sel.value);
      if (modSel && provDef && Array.isArray(provDef.models) && provDef.models.length) {
        const curModel = modSel.value;
        modSel.innerHTML = provDef.models
          .map((m) => '<option value="' + m.value + '">' + (m.label || m.value) + "</option>")
          .join("");
        if (curModel && provDef.models.some((m) => m.value === curModel)) modSel.value = curModel;
      }
    }
  } catch (e) { console.warn("[renderer:enhancement-stt:695] model dropdown refresh failed (best-effort):", e?.message || e); }
}

async function _overlayRegistryModels() {
  try {
    const YOY = window.YOY;
    if (!YOY?.registry?.getAllVisible) {
      console.warn("[Capabilities] registry.getAllVisible unavailable — using hardcoded providers");
      return;
    }
    const live = await YOY.registry.getAllVisible();
    if (!Array.isArray(live) || live.length === 0) return;

    const { byCap, provMeta } = _registryGroupByCapability(live);
    const merged = _mergeRegistryIntoProviders(byCap, provMeta);
    _refreshCapabilityDropdowns(merged);

    console.log("[Capabilities] ✅ Live registry overlay applied:", Object.keys(byCap).join(", "));
  } catch (e) {
    console.warn("[Capabilities] Registry overlay failed — using hardcoded providers:", e.message);
  }
}

window._overlayRegistryModels = _overlayRegistryModels;
// Kick off async overlay on load (non-blocking; renderers use whatever is ready)
if (typeof window !== "undefined") {
  setTimeout(() => { _overlayRegistryModels(); }, 800);
}


// ── Auto-export to window (for cross-file scope sharing) ──
window._getTTSAvStatus = _getTTSAvStatus;
window._getTTSConfig = _getTTSConfig;
window._invalidateTTSCache = _invalidateTTSCache;
window._onTTSUpdateModels = _onTTSUpdateModels;
window._personalityLangToSTT = _personalityLangToSTT;
window._playWavBase64 = _playWavBase64;
window._resolveLangs = _resolveLangs;
window._splitForSpeech = _splitForSpeech;
window._truncateForSpeech = _truncateForSpeech;
window._ttsClearQueue = _ttsClearQueue;
window._ttsDequeueNext = _ttsDequeueNext;
window._ttsEnqueue = _ttsEnqueue;
window.detectLangDesktop = detectLangDesktop;
window.getSavedSTTLang = getSavedSTTLang;
window.onImgGenProviderChange = onImgGenProviderChange;
window.onMusicGenProviderChange = onMusicGenProviderChange;
window.onSTTProviderChange = onSTTProviderChange;
window.onTTSProviderChange = onTTSProviderChange;
window.onTTSVoiceChange = onTTSVoiceChange;
window.onVideoGenProviderChange = onVideoGenProviderChange;
window.onVisionProviderChange = onVisionProviderChange;
window.pickDesktopVoice = pickDesktopVoice;
window.populateSkillModels = populateSkillModels;
window.saveImageGen = saveImageGen;
window.saveMusicGen = saveMusicGen;
window.saveSTTLang = saveSTTLang;
window.saveSTTLangFromSettings = saveSTTLangFromSettings;
window.saveTTS = saveTTS;
window.saveVideoGen = saveVideoGen;
window.updateAllEnhancedModels = updateAllEnhancedModels;
window.updateImgGenModels = updateImgGenModels;
window.updateModelsForCapability = updateModelsForCapability;
window.updateMusicGenModels = updateMusicGenModels;
window.updateSTTModels = updateSTTModels;
window.updateTTSHeaderBtn = updateTTSHeaderBtn;
window.updateTTSModels = updateTTSModels;
window.updateVideoGenModels = updateVideoGenModels;
window.updateVisionModels = updateVisionModels;
