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
      try {
        window.speechSynthesis.cancel();
      } catch (_) {
        /* best-effort: speechSynthesis.cancel may throw mid-teardown — claim proceeds regardless (epoch already advanced) */
      }
      return this._epoch;
    },
    isCurrent(owner) {
      return this[owner] === this._epoch;
    },
  };
}

// [w1224 dynamic-defaults] Capability model default comes from the registry-backed
// SKILL_PROVIDERS list (see _overlayRegistryModels in enhancement-stt.js) — never a
// hardcoded model id. Falls back to the first model the capability offers.
function _capDefaultModel(cap, providerValue) {
  const list = (window.SKILL_PROVIDERS || {})[cap] || [];
  const pv = String(providerValue || "").toLowerCase();
  const hit = list.find((p) => (p.value || "").toLowerCase() === pv);
  if (hit && Array.isArray(hit.models) && hit.models.length) return hit.models[0].value;
  const any = list.find((p) => Array.isArray(p.models) && p.models.length);
  return any ? any.models[0].value : "";
}

function _showPiperNudge(lang) {
  if (_piperNudgeShown) return;
  _piperNudgeShown = true;
  const langName = new Intl.DisplayNames(["en"], { type: "language" }).of(lang?.slice(0, 2) || "en") || lang;
  _showToast(
    `💡 Using built-in ${langName} voice. For higher quality, install ${langName} voices in your OS settings.`,
    7000,
  );
}

// ── Enhancement TTS config reader ──────────────────────────
// Returns {active, provider, model, apiKey, voice} or {active: false}
// If provider is "webspeech" or not set → built-in system handles TTS
async function _getEnhancedTTSConfig() {
  try {
    const cfg = (await window.YOY?.loadConfig?.()) || {};
    const tts = cfg.enhanced?.tts;
    if (!tts?.provider || tts.provider === "webspeech" || tts.provider === "auto") {
      return { active: false };
    }
    // Resolve API key: enhanced key → API tab key
    let resolvedKey = tts.apiKey || "";
    if (!resolvedKey && cfg.apiKeys && Array.isArray(cfg.apiKeys)) {
      const saved = cfg.apiKeys.find((k) => k.provider === tts.provider && k.key);
      if (saved) resolvedKey = saved.key;
    }
    return {
      active: true,
      provider: tts.provider,
      model: tts.model || "",
      apiKey: resolvedKey,
      voice: tts.voice || "",
    };
  } catch (e) {
    return { active: false };
  }
}

// ══ in-file voice resolution owner: enhanced provider/key ═════════════════
// VERBATIM RELOCATION out of the enhanced route (W1110 row 8.5 containment):
// picker-vs-config provider choice and API-key lookup — bytes unchanged,
// 'enhanced::' prefix slice(10) intact, warn tag intact.
async function _resolveEnhancedVoice(_enhTTS, savedVoice, _enhFromPicker) {
  const _enhProvider = _enhFromPicker ? savedVoice.slice(10) : _enhTTS.provider;
  const _enhKey = _enhProvider === _enhTTS.provider ? _enhTTS.apiKey : "";
  // If picker specified a provider but no key resolved, fetch from config
  let _enhResolvedKey = _enhKey;
  if (_enhFromPicker && !_enhResolvedKey) {
    try {
      const _fullCfg2 = (await window.YOY?.loadConfig?.()) || {};
      const _key2 = (_fullCfg2.apiKeys || []).find((k) => k.provider === _enhProvider && k.key);
      if (_key2) _enhResolvedKey = _key2.key;
    } catch (e) {
      console.warn("[renderer:tts-speak-functions:124]", e);
    }
  }
  return { provider: _enhProvider, key: _enhResolvedKey };
}

// ══ in-file route module: enhanced ═════════════════════════════════════════
// VERBATIM RELOCATION out of speakText (W1110 row 8.5 containment): body
// bytes unchanged — catch sentinels (W1110-A108), the D40-F001 fall-through
// contract, every constant and prefix (kokoro::/ws::/piper::/native::/edge::/
// espeak::/enhanced::) travel with it. Returns false ONLY when this route
// did not handle playback; the route's own `return;` statements mean
// "handled" and exit here exactly as they exited speakText.
async function _tryRouteEnhanced(savedVoice, _stChunks, ttsLang, fullCfg) {
  // ── Route -1: Enhancement TTS (user-specified provider — NO fallback) ──
  // If user selected a premium TTS provider in Capabilities tab, ALL TTS goes through it.
  // If it fails, show error toast — user chose this provider, they can switch back to Auto.
  // Also triggered when picker voice = "enhanced::<provider>" (cloud fallback for
  // gap languages like fil/az/uz/et/af that have no offline voice).
  const _enhTTS = await _getEnhancedTTSConfig();
  const _enhFromPicker = savedVoice?.startsWith("enhanced::");
  if ((_enhTTS.active || _enhFromPicker) && window.YOY?.invoke) {
    // Resolve provider: picker voice wins (e.g. enhanced::openai), else config
    const _enhV = await _resolveEnhancedVoice(_enhTTS, savedVoice, _enhFromPicker);
    const _enhProvider = _enhV.provider;
    let _enhResolvedKey = _enhV.key;
    if (!_enhResolvedKey && !_enhTTS.active) {
      _ttsPlaying = false;
      _ttsPending = false;
      return; // no key for this cloud provider — silent skip
    }
    try {
      _ttsPlaying = true;
      for (const chunk of _stChunks) {
        if (!_ttsPending || !window.__YOY_TTS_BUS.isCurrent("auto")) break;
        const r = await window.YOY.invoke("tts:enhanced-speak", {
          text: chunk,
          provider: _enhProvider || _enhTTS.provider,
          model: _enhFromPicker ? _capDefaultModel("tts", _enhProvider || _enhTTS.provider) : _enhTTS.model,
          apiKey: _enhResolvedKey || _enhTTS.apiKey,
          voice: _enhTTS.voice || "default",
          speed: parseFloat(fullCfg.personality?.speechRate || 1.0),
          lang: ttsLang,
        });
        if (r?.success && r?.audio) {
          await new Promise((resolve) => {
            const audio = new Audio(r.audio);
            audio.onended = resolve;
            audio.onerror = resolve;
            audio.play().catch(resolve);
          });
        } else {
          // Enhancement TTS failed — show error, do NOT fallback (user chose this provider)
          showToast("TTS Error: " + (r?.message || "Provider failed"), "error");
          break;
        }
      }
      _ttsPlaying = false;
      _ttsPending = false;
      setTimeout(() => _ttsDequeueNext(), 0);
      return; // Enhancement TTS handled it — built-in system NOT invoked
    } catch (e) {
      _ttsPlaying = false;
      showToast("TTS Error: " + e.message, "error");
      _ttsPending = false;
      return;
    }
  }

  return false; // route did not handle playback — caller falls through in FIXED order
}

// ══ in-file route module: espeak ═════════════════════════════════════════
// VERBATIM RELOCATION out of speakText (W1110 row 8.5 containment): body
// bytes unchanged — catch sentinels (W1110-A108), the D40-F001 fall-through
// contract, every constant and prefix (kokoro::/ws::/piper::/native::/edge::/
// espeak::/enhanced::) travel with it. Returns false ONLY when this route
// did not handle playback; the route's own `return;` statements mean
// "handled" and exit here exactly as they exited speakText.
async function _tryRouteEspeak(savedVoice, _stChunks, ttsLang) {
  // ── Route 0a: espeak-ng universal fallback (espeak::auto from picker) ──
  // Selected from picker for languages with NO OS voice (yue/af/az/et/uz/fil).
  // Routes through tts:native-speak which falls back to espeak-ng automatically.
  if (savedVoice?.startsWith("espeak::") && window.YOY?.invoke) {
    try {
      let esOk = false;
      for (const chunk of _stChunks) {
        if (!_ttsPending || !window.__YOY_TTS_BUS.isCurrent("auto")) break;
        const r = await window.YOY.invoke("tts:native-speak", {
          text: chunk,
          voice: "espeak-auto",
          speed: 0.95,
          lang: ttsLang,
        });
        if (r?.success && r?.audio) {
          esOk = true;
          _ttsPlaying = true;
          if (r.audio) {
            var _esBytes = atob(r.audio);
            var _esArr = new Uint8Array(_esBytes.length);
            for (var _k = 0; _k < _esBytes.length; _k++) _esArr[_k] = _esBytes.charCodeAt(_k);
            var _esBlob = new Blob([_esArr], { type: "audio/wav" });
            var _esUrl = URL.createObjectURL(_esBlob);
            await new Promise((resolve) => {
              var a = new Audio(_esUrl);
              a.onended = () => {
                URL.revokeObjectURL(_esUrl);
                resolve();
              };
              a.onerror = () => {
                URL.revokeObjectURL(_esUrl);
                resolve();
              };
              a.play().catch(() => {
                resolve();
              });
            });
          }
        }
      }
      if (esOk) {
        _ttsPlaying = false;
        setTimeout(() => _ttsDequeueNext(), 0);
        return;
      }
    } catch (e) {
      /* expected: espeak-route degrade falls through to native/kokoro/piper/web-speech routes below */
    }
  }

  return false; // route did not handle playback — caller falls through in FIXED order
}

// ══ in-file route module: native ═════════════════════════════════════════
// VERBATIM RELOCATION out of speakText (W1110 row 8.5 containment): body
// bytes unchanged — catch sentinels (W1110-A108), the D40-F001 fall-through
// contract, every constant and prefix (kokoro::/ws::/piper::/native::/edge::/
// espeak::/enhanced::) travel with it. Returns false ONLY when this route
// did not handle playback; the route's own `return;` statements mean
// "handled" and exit here exactly as they exited speakText.
async function _tryRouteNative(savedVoice, _stChunks) {
  // ── Route 0: Native macOS Voice (direct 'say' command) ──────────
  // Also handles edge:: (Edge neural Cantonese) — backend dispatches.
  if ((savedVoice?.startsWith("native::") || savedVoice?.startsWith("edge::")) && window.YOY?.invoke) {
    const nvName = savedVoice.startsWith("edge::") ? savedVoice : savedVoice.slice(8);
    try {
      let nativeOk = false;
      for (const chunk of _stChunks) {
        if (!_ttsPending || !window.__YOY_TTS_BUS.isCurrent("auto")) break;
        const r = await window.YOY.invoke("tts:native-speak", { text: chunk, voice: nvName, speed: 0.95 });
        if (r?.success && r?.audio) {
          nativeOk = true;
          _ttsPlaying = true;
          var _nBytes = atob(r.audio);
          var _nArr = new Uint8Array(_nBytes.length);
          for (var _j = 0; _j < _nBytes.length; _j++) _nArr[_j] = _nBytes.charCodeAt(_j);
          var _nBlob = new Blob([_nArr], { type: r.engine === "edge-neural" ? "audio/mpeg" : "audio/wav" });
          var _nUrl = URL.createObjectURL(_nBlob);
          await new Promise((resolve) => {
            var a = new Audio(_nUrl);
            a.onended = () => {
              URL.revokeObjectURL(_nUrl);
              resolve();
            };
            a.onerror = () => {
              URL.revokeObjectURL(_nUrl);
              resolve();
            };
            a.play().catch(() => {
              resolve();
            });
          });
        }
      }
      if (nativeOk) {
        _ttsPlaying = false;
        setTimeout(() => _ttsDequeueNext(), 0);
        return;
      }
    } catch (e) {
      /* expected: native::/edge:: degrade — D40-F001 fall-through to kokoro/piper/web-speech below */
    }
    // D40-F001: do NOT return here. A failed native::/edge:: voice must fall
    // through to Route 1/1.5/2 (Kokoro → Piper → Web Speech) — the previous
    // unconditional `return` ended TTS in TOTAL SILENCE with no audio, no
    // error toast and no fallback for a voice the user explicitly picked.
    // This now matches the sibling espeak:: branch (Route 0a) above.
  }

  return false; // route did not handle playback — caller falls through in FIXED order
}

// ══ in-file route module: kokoro ═════════════════════════════════════════
// VERBATIM RELOCATION out of speakText (W1110 row 8.5 containment): body
// bytes unchanged — catch sentinels (W1110-A108), the D40-F001 fall-through
// contract, every constant and prefix (kokoro::/ws::/piper::/native::/edge::/
// espeak::/enhanced::) travel with it. Returns false ONLY when this route
// did not handle playback; the route's own `return;` statements mean
// "handled" and exit here exactly as they exited speakText.
async function _tryRouteKokoro(savedVoice, _stChunks, ttsLang) {
  // ── Route 1: YOY Premium Voices (9 langs) ───────────
  // Only use if the language is supported. Skip for unsupported languages
  // (e.g. zh-HK with English voice) and fall through to Web Speech.
  const _kKey0 = KOKORO_LANG_MAP[ttsLang.toLowerCase()] || KOKORO_LANG_MAP[ttsLang.toLowerCase().split("-")[0]] || null;
  if (savedVoice?.startsWith("kokoro::") && window.YOY?.invoke && _kKey0) {
    const _kokoroVoice = savedVoice.slice(8); // "kokoro::" = 8 chars
    const _kKey = _kKey0;
    const _kEspeakLang = _kKey ? KOKORO_ESPEAK[_kKey] || null : null;
    try {
      let kokoroOk = false;
      for (const chunk of _stChunks) {
        if (!_ttsPending || !window.__YOY_TTS_BUS.isCurrent("auto")) break;
        const r = await window.YOY.invoke("tts:kokoro-speak", {
          text: chunk,
          voice: _kokoroVoice,
          speed: 1.0,
          lang: _kEspeakLang,
        });
        if (r?.success && (r.audio || r.wavBase64)) {
          kokoroOk = true;
          await _playWavBase64(r.audio || r.wavBase64);
        } else {
          console.warn("[TTS] Kokoro chunk failed:", r?.error);
          kokoroOk = false;
          break;
        }
      }
      if (kokoroOk) {
        setTimeout(() => _ttsDequeueNext(), 0);
        return;
      }
    } catch (e) {
      console.warn("[TTS] Kokoro IPC error:", e.message);
    }
  }

  return false; // route did not handle playback — caller falls through in FIXED order
}

// ══ in-file route module: piper ═════════════════════════════════════════
// VERBATIM RELOCATION out of speakText (W1110 row 8.5 containment): body
// bytes unchanged — catch sentinels (W1110-A108), the D40-F001 fall-through
// contract, every constant and prefix (kokoro::/ws::/piper::/native::/edge::/
// espeak::/enhanced::) travel with it. Returns false ONLY when this route
// did not handle playback; the route's own `return;` statements mean
// "handled" and exit here exactly as they exited speakText.
async function _tryRoutePiper(savedVoice, _stChunks, ttsLang) {
  // ── Route 1.5: Piper TTS — 41 bundled ONNX models, 42 languages, always offline ────────
  // All models are in resources/piper/voices/ — zero download, zero OS dependency.
  // Triggered when: (a) user selected piper:: voice, OR (b) Auto mode + Piper supports lang.
  // 15s IPC timeout per chunk — if Python worker hangs, falls through to Web Speech.
  const _piperLangKey = (ttsLang || "en").toLowerCase().replace("_", "-");
  const _piperMdl = _piperModel(_piperLangKey);
  // ── Cloud TTS removed — all languages use Kokoro + Native + Piper + Web Speech

  const _isPiperVoice = savedVoice?.startsWith("piper::");
  const _usePiper = _isPiperVoice || (!savedVoice && _piperMdl);
  if (_usePiper && window.YOY?.invoke) {
    const _piperKey = _isPiperVoice ? savedVoice.slice(7) : _piperMdl;
    const _piperTimeout = (ms) => {
      let _ptTimer = null;
      const _ptPromise = new Promise((_, rej) => {
        _ptTimer = setTimeout(() => rej(new Error("Piper timeout")), ms);
      });
      _ptPromise.clear = () => {
        if (_ptTimer) clearTimeout(_ptTimer);
      };
      return _ptPromise;
    };
    try {
      let piperOk = false;
      for (const chunk of _stChunks) {
        if (!_ttsPending || !window.__YOY_TTS_BUS.isCurrent("auto")) break;
        const _pt15s = _piperTimeout(15000);
        const r = await Promise.race([
          window.YOY.invoke("tts:piper-speak", {
            text: chunk,
            modelKey: _piperKey,
          }),
          _pt15s,
        ]).finally(() => _pt15s.clear());
        if (r?.success && (r.audio || r.wavBase64)) {
          piperOk = true;
          await _playWavBase64(r.audio || r.wavBase64);
        } else {
          console.warn("[TTS] Piper chunk failed:", r?.error);
          piperOk = false;
          break;
        }
      }
      if (piperOk) {
        setTimeout(() => _ttsDequeueNext(), 0);
        return;
      }
    } catch (e) {
      console.warn("[TTS] Piper IPC error:", e.message);
    }
    // fall through to Web Speech
  }

  return false; // route did not handle playback — caller falls through in FIXED order
}

// ══ in-file route module: ws ═════════════════════════════════════════
// VERBATIM RELOCATION out of speakText (W1110 row 8.5 containment): body
// bytes unchanged — catch sentinels (W1110-A108), the D40-F001 fall-through
// contract, every constant and prefix (kokoro::/ws::/piper::/native::/edge::/
// espeak::/enhanced::) travel with it. Returns false ONLY when this route
// did not handle playback; the route's own `return;` statements mean
// "handled" and exit here exactly as they exited speakText.
async function _startRouteWebSpeech(savedVoice, _stChunks, ttsLang) {
  // ── Route 2: Web Speech API — all languages ──────────────────────────────────────────
  // Single long utterance silently drops text >200 chars on macOS/iOS.
  // Each chunk is spoken sequentially; _ttsPlaying blocks new auto-TTS calls.
  // Respects ws::VoiceName selection from picker — uses that specific OS voice.
  if (window.speechSynthesis) {
    const _wsLangMap = {
      en: "en-AU",
      "en-au": "en-AU",
      "en-us": "en-US",
      "en-gb": "en-GB",
      "zh-cn": "zh-CN",
      "zh-hk": "zh-HK",
      "zh-tw": "zh-TW",
      zh: "zh-CN",
      yue: "zh-HK",
      ja: "ja-JP",
      ko: "ko-KR",
      fr: "fr-FR",
      "fr-ca": "fr-CA",
      de: "de-DE",
      it: "it-IT",
      ca: "ca-ES",
      es: "es-ES",
      "es-mx": "es-MX",
      "es-us": "es-US",
      pt: "pt-PT",
      "pt-br": "pt-BR",
      "pt-pt": "pt-PT",
      ar: "ar-SA",
      he: "he-IL",
      fa: "fa-IR",
      hi: "hi-IN",
      bn: "bn-BD",
      ur: "ur-PK",
      ta: "ta-IN",
      te: "te-IN",
      ml: "ml-IN",
      kn: "kn-IN",
      mr: "mr-IN",
      gu: "gu-IN",
      pa: "pa-IN",
      th: "th-TH",
      vi: "vi-VN",
      id: "id-ID",
      ms: "ms-MY",
      tl: "fil-PH",
      fil: "fil-PH",
      ru: "ru-RU",
      uk: "uk-UA",
      pl: "pl-PL",
      cs: "cs-CZ",
      sk: "sk-SK",
      hr: "hr-HR",
      bg: "bg-BG",
      sr: "sr-RS",
      sl: "sl-SI",
      lt: "lt-LT",
      lv: "lv-LV",
      et: "et-EE",
      nl: "nl-NL",
      sv: "sv-SE",
      da: "da-DK",
      no: "nb-NO",
      nb: "nb-NO",
      fi: "fi-FI",
      tr: "tr-TR",
      ro: "ro-RO",
      el: "el-GR",
      ka: "ka-GE",
      af: "af-ZA",
      sw: "sw-KE",
      cy: "cy-GB",
      mk: "mk-MK",
      // Full coverage — all 65 language picker entries
      si: "si-LK",
      ne: "ne-NP",
      my: "my-MM",
      km: "km-KH",
      az: "az-AZ",
      kk: "kk-KZ",
      uz: "uz-UZ",
      is: "is-IS",
      eu: "eu-ES",
      hu: "hu-HU",
    };
    const _rawLang = (ttsLang || "en-AU").toLowerCase();
    const _wsLang = _wsLangMap[_rawLang] || ttsLang || "en-AU";
    // Resolve specific OS voice if user picked ws::VoiceName
    const _wsNamedVoice = savedVoice?.startsWith("ws::")
      ? (window.speechSynthesis.getVoices() || []).find((v) => v.name === savedVoice.slice(4)) || null
      : null;
    _ttsPlaying = true;
    // Fire-and-forget chunk chain — function returns immediately; _ttsPlaying guards re-entry
    // FIX: Chrome/Chromium speechSynthesis stalls after ~15s. We use:
    //   1. resume() keepalive timer every 5s while speaking
    //   2. per-chunk safety timeout (30s) — if onend never fires, force-advance
    (async () => {
      const _kaTimer = setInterval(() => {
        if (_ttsPlaying && window.speechSynthesis.speaking) {
          window.speechSynthesis.resume();
        }
      }, 5000);
      for (const chunk of _stChunks) {
        if (!_ttsPlaying || !window.__YOY_TTS_BUS.isCurrent("auto")) break; // cancelled via stop/new message
        await new Promise((resolve) => {
          let _done = false;
          const _finish = () => {
            if (!_done) {
              _done = true;
              resolve();
            }
          };
          const utt = new SpeechSynthesisUtterance(chunk);
          utt.lang = _wsLang;
          utt.rate = 0.9; // W3C standard
          if (_wsNamedVoice) utt.voice = _wsNamedVoice; // use specific named OS voice
          utt.onend = _finish;
          utt.onerror = _finish; // move to next chunk on error, never stall
          window.speechSynthesis.speak(utt);
          // Safety: if onend never fires within 30s, force-advance to next chunk
          setTimeout(() => {
            if (!_done && window.speechSynthesis && window.speechSynthesis.speaking) {
              try {
                window.speechSynthesis.cancel();
              } catch (_) {
                /* best-effort: cancel may throw when synthesis already gone — _finish() force-advances regardless */
              }
            }
            _finish();
          }, 30000); // P0: kill stalled utterance before force-advance
        });
      }
      clearInterval(_kaTimer);
      _ttsPlaying = false;
      _ttsDequeueNext();
    })();
    return; // _ttsPlaying=true blocks re-entry; finally sets _ttsPending=false
  }

  return false; // route did not handle playback — caller falls through in FIXED order
}

// ══ in-file route sequencer owner: dispatch (FIXED ORDER) ═════════════════
// speakText delegates the whole route chain here; order and semantics are the
// ones the shipped code had: enhanced → espeak → native → kokoro → piper →
// web-speech, first route that handles playback wins, no reordering, no new
// route, no prefix change. Helpers return false ONLY when not handled.
async function _dispatchTTSRoutes(savedVoice, _stChunks, ttsLang, fullCfg) {
  // ── Route chain — FIXED ORDER, byte-identical prefixes (row 8.5) ────────
  // enhanced → espeak → native → kokoro → piper → web-speech. Each helper
  // returns false = not handled (fall through); any other return = handled.
  if ((await _tryRouteEnhanced(savedVoice, _stChunks, ttsLang, fullCfg)) !== false) return;
  if ((await _tryRouteEspeak(savedVoice, _stChunks, ttsLang)) !== false) return;
  if ((await _tryRouteNative(savedVoice, _stChunks)) !== false) return;
  if ((await _tryRouteKokoro(savedVoice, _stChunks, ttsLang)) !== false) return;
  if ((await _tryRoutePiper(savedVoice, _stChunks, ttsLang)) !== false) return;
  if ((await _startRouteWebSpeech(savedVoice, _stChunks, ttsLang)) !== false) return;
}

async function speakText(text) {
  if (!text) return;
  if (_ttsPending) return;
  if (_ttsPlaying) return;
  _ttsPending = true;
  window.__YOY_TTS_BUS.claim("auto"); // P0: claim audio bus, invalidate other engines
  try {
    text = stripForSpeech(text);
    // NOTE: Enhanced TTS routing happens in Route -1 below (single truth source).

    // AV security check
    const avStatus = await _getTTSAvStatus();
    if (avStatus && !avStatus.speakerAllowed) return;

    if (_ttsAudio) {
      try {
        _ttsAudio.pause();
      } catch (e) {
        console.warn("[renderer:tts-speak-functions:87]", e);
      }
      _ttsAudio = null;
    }

    const fullCfg = await _getTTSConfig();
    const langPrimary = fullCfg.personality?.langPrimary || "en";
    const responseLangMode = fullCfg.personality?.responseLangMode || "auto";
    const responseLang = fullCfg.personality?.responseLang || langPrimary;
    let ttsLang = responseLangMode === "specified" ? responseLang : langPrimary;
    const savedVoice = fullCfg.personality?.voice || "";
    // [T14 2026-11-29] Mirror the _resolveTTSLang script re-resolve guard: a
    // pinned Latin lang + pure non-Latin text sanitized to "" used to hit
    // `if (!text) return;` and silently drop the whole auto-speak turn. Re-resolve
    // from the text's script first (probe owner: _detectScriptLang in
    // tts-auto-speak.js, loaded after this file but defined before any click).
    if (ttsLang && text && _TTS_LATIN_LANGS.has(ttsLang.toLowerCase())) {
      // [T14-R3 2026-11-29] Mirror the _resolveTTSLang dominance clause: the
      // pinned Latin lang only wins when it can deliver the message. "" was
      // the #4763 case; a surviving Latin fragment ("T14") inside a Cantonese
      // sentence is the same defect wearing a mask — delivered < 25%.
      const _pinDelivered = _sanitizeTTSText(text, ttsLang).trim();
      const _content = text.replace(/\s+/g, "");
      const _dominance = _content.length ? _pinDelivered.replace(/\s+/g, "").length / _content.length : 1;
      if (_dominance < 0.25) {
        const _scriptLang =
          (typeof window._detectScriptLang === "function" && window._detectScriptLang(text)) || ttsLang;
        if (_scriptLang !== ttsLang) ttsLang = _scriptLang;
      }
    }
    // Sanitize: strip foreign characters for Latin voices, keep all for non-Latin
    text = _sanitizeTTSText(text, ttsLang);
    if (!text) return;
    // Split into sentence chunks — fixes silent truncation on long responses.
    // Web Speech silently drops text >200 chars on macOS/iOS; Kokoro is chunked for fast first-word.
    const _stChunks = _splitForSpeech(text);

    await _dispatchTTSRoutes(savedVoice, _stChunks, ttsLang, fullCfg);
  } finally {
    _ttsPending = false;
  }
}

// Flash a visible "✓ Saved" state on a key input field after saving.
function flashKeySaved(keyId) {
  const el = document.getElementById(keyId);
  if (!el) return;
  el.style.borderColor = "#059669";
  el.style.boxShadow = "0 0 0 2px rgba(5,150,105,0.25)";
  setTimeout(() => {
    el.style.borderColor = "";
    el.style.boxShadow = "";
  }, 1600);
}

async function saveVision() {
  const config = {
    provider: document.getElementById("vision-provider").value,
    useChatKey: document.getElementById("vision-use-chat-key").checked,
    apiKey: document.getElementById("vision-apikey").value,
    model: document.getElementById("vision-model").value,
  };
  try {
    const fullConfig = (await window.YOY.loadConfig?.()) || {};
    if (!fullConfig.enhanced) fullConfig.enhanced = {};
    fullConfig.enhanced.vision = config;
    assertIpcOk(await window.YOY.saveConfig(fullConfig), "save vision settings");
    showToast("Vision saved!", "success");
    flashSaveButton(event?.target);
    flashKeySaved("vision-apikey");
  } catch (e) {
    showToast("Error saving: " + e.message, "error");
  }
  restoreChatInput();
}

// Load enhanced capabilities on settings open
async function loadEnhancedCapabilities() {
  try {
    const fullConfig = (await window.YOY.loadConfig?.()) || {};
    const enhanced = fullConfig.enhanced || {};

    const el = (id) => document.getElementById(id);
    const setValue = (id, value) => {
      const node = el(id);
      if (!node) return false;
      node.value = value;
      return true;
    };
    const setChecked = (id, checked) => {
      const node = el(id);
      if (!node) return false;
      node.checked = !!checked;
      return true;
    };

    // Image Generation
    if (enhanced.imageGen) {
      setValue("imggen-provider", enhanced.imageGen.provider || "openai");
      setValue("imggen-apikey", enhanced.imageGen.apiKey || "");
      if (el("imggen-model")) {
        onImgGenProviderChange();
        const savedModel = enhanced.imageGen.model || "gpt-image-2";
        setValue("imggen-model", savedModel);
      }
    }

    // Video Generation
    if (enhanced.videoGen) {
      setValue("videogen-provider", enhanced.videoGen.provider || "minimax");
      setValue("videogen-apikey", enhanced.videoGen.apiKey || "");
      if (el("videogen-model")) {
        onVideoGenProviderChange();
        setValue("videogen-model", enhanced.videoGen.model || "video-01");
      }
    }

    // Music Generation
    if (enhanced.musicGen) {
      setValue("musicgen-provider", enhanced.musicGen.provider || "minimax");
      setValue("musicgen-apikey", enhanced.musicGen.apiKey || "");
      if (el("musicgen-model")) {
        onMusicGenProviderChange();
        setValue("musicgen-model", enhanced.musicGen.model || "music-01");
      }
    }
    // TTS
    {
      const tts = enhanced.tts || {};
      setValue("tts-provider", tts.provider || "webspeech");
      setValue("tts-apikey", tts.apiKey || "");
      setValue("tts-voice", tts.voice || "female-default");
      if (el("tts-model")) {
        onTTSProviderChange();
        setValue("tts-model", tts.model || _capDefaultModel("tts", tts.provider));
      }
      onTTSProviderChange();
    }

    // STT — populate language selector from STT_LANGUAGES array
    {
      const stt = enhanced.stt || {};
      setValue("stt-provider", stt.provider || "webspeech");
      setValue("stt-apikey", stt.apiKey || "");
      if (el("stt-model")) {
        onSTTProviderChange();
        setValue("stt-model", stt.model || _capDefaultModel("stt", stt.provider));
      }
      // Build language options for the settings selector
      const langSel = el("stt-lang-setting");
      if (langSel && typeof STT_LANGUAGES !== "undefined") {
        if (!langSel.options.length) {
          STT_LANGUAGES.forEach((l) => {
            const opt = document.createElement("option");
            opt.value = l.code;
            opt.textContent = l.label;
            langSel.appendChild(opt);
          });
        }
        langSel.value = getSavedSTTLang();
      }
    }

    // Vision
    if (enhanced.vision) {
      setValue("vision-provider", enhanced.vision.provider || "auto");
      setChecked("vision-use-chat-key", enhanced.vision.useChatKey !== false);
      setValue("vision-apikey", enhanced.vision.apiKey || "");
      if (el("vision-model")) {
        onVisionProviderChange();
        setValue("vision-model", enhanced.vision.model || _capDefaultModel("vision", enhanced.vision.provider));
      }
    }
  } catch (e) {
    console.error("Error loading enhanced capabilities:", e);
  }
}

// [P0] Global error handlers for renderer process - prevents UI crashes
window.addEventListener("error", (event) => {
  // Ignore certain non-critical errors
  if (
    event.message?.includes("ResizeObserver loop limit exceeded") ||
    event.message?.includes("Non-Error promise rejection captured")
  ) {
    return;
  }
  console.error(
    "[P0] Renderer error:",
    event.message,
    "| line:",
    event.lineno,
    "col:",
    event.colno,
    "| file:",
    (event.filename || "").split(/[\/\\]/).pop(),
    "| error:",
    event.error?.stack || "",
  );
  event.preventDefault(); // Prevent default error handling

  // Show user-friendly error in UI if possible
  try {
    showToast("UI error occurred: " + (event.message?.substring(0, 100) || "Unknown"), "error");
  } catch (e) {
    // If showToast fails, just log
    console.log("[P0] Could not show toast for error");
  }
});

// Handle unhandled promise rejections
// [2026-11-09 UX] Raw "Promise error: <msg>" red toasts read like a crash
// (Boss report: scary red post on hamburger click). Now: benign rejections
// are silenced, every rejection is logged, and the toast is calm, debounced
// to one per 30s, and never blocks clicks (toasts are pointer-events:none).
window.addEventListener("unhandledrejection", (event) => {
  console.error("[P0] Unhandled promise rejection:", event.reason);
  event.preventDefault(); // Prevent default handling

  const _rejMsg = String(event.reason?.message || event.reason || "");
  const _benign = [
    "NetworkError",
    "fetch failed",
    "AbortError",
    "Non-Error promise rejection",
    "ResizeObserver",
    "Transport destroyed",
    "Object destroyed",
    "socket hang up",
    "The play() request",
    "interrupted by a call",
  ];
  if (_benign.some((b) => _rejMsg.includes(b))) {
    return; // common + recoverable; already logged above
  }

  const _now = Date.now();
  if (_now - (window.__yoyLastRejToastAt || 0) < 30000) return;
  window.__yoyLastRejToastAt = _now;

  try {
    showToast("A background step hiccupped — it's logged. Chat is unaffected.", "warning");
  } catch (e) {
    console.log("[P0] Could not show toast for promise rejection");
  }
});

// ── Auto-export to window (for cross-file scope sharing) ──
// debt 2026-11-19: local _escHtml copy + its window export deleted —
// single owner is js/esc-html.js, which owns the window._escHtml contract.
window._getEnhancedTTSConfig = _getEnhancedTTSConfig;
window._showPiperNudge = _showPiperNudge;
window.loadEnhancedCapabilities = loadEnhancedCapabilities;
window.saveVision = saveVision;
window.speakText = speakText;
