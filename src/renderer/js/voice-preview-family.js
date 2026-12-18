// Voice Preview family — extracted verbatim from voice-picker.js (AME C575).
// Functions: _hasWSVoiceForLang, previewVoice, _previewVoiceOrig (+ window exports).
// Cross-file globals consumed: _TTS_TEST_SCRIPTS (const, owned by voice-picker.js),
// _showToast() (ai-assistant-tab.js). Loaded AFTER voice-picker.js — see index.html defer order.

      // ── AME A134 (W1110): voice-preview failure trail ──────────────────
      // All three preview engines (native/Edge, Piper, Kokoro) end in a toast
      // whose only text is "unavailable / failed", and the decoded <audio>
      // element's play() rejection was swallowed by an empty arrow -- so a
      // user who taps Test and hears silence (or sees a bare error toast) has
      // no way to tell "the bridge rejected the request" from "the clip was
      // synthesised but playback was blocked". These counters are MODULE
      // scope on purpose: a per-instance counter resets on every tap, which
      // either spams the console or never warns at all. warn-once-per-process
      // keeps the diagnostic trail without flooding. The caught error is
      // deliberately never inspected -- a hostile getter would throw again
      // inside the handler (AME A128 lesson).
      var _voicePreviewFailures = { native: 0, piper: 0, kokoro: 0, play: 0 };

      // ── Owner (beat-1806): warn-once trail. Was 4 inline copies; callers keep
      // their own prose, this owns only increment-then-warn-on-first-failure.
      function _warnPreviewOnce(engine, message) {
        _voicePreviewFailures[engine] += 1;
        if (_voicePreviewFailures[engine] === 1) console.warn(message);
      }

      // ── Owner (beat-1806): "specified" vs primary language pick. Was 2 copies;
      // fallbacks stay with callers (they differ: native floors "en", orig resp->primary).
      function _previewLangSel(modeRaw, specLang, fallbackLang) {
        return (modeRaw === "specified" ? specLang : fallbackLang).toLowerCase();
      }

      // ── Owner (beat-1806): test-script lookup, exact tag -> bare -> "en". Was 2 copies.
      function _previewTestText(lang) {
        return _TTS_TEST_SCRIPTS[lang] || _TTS_TEST_SCRIPTS[lang.split("-")[0]] || _TTS_TEST_SCRIPTS.en;
      }

      function _docValue(id) {
        return document.getElementById(id)?.value;
      }

      // ── Helper: check if OS has any voice for this language ──
      // Module-level so both previewVoice and _previewVoiceOrig can use it.
      function _hasWSVoiceForLang(lc) {
        const voices = window.speechSynthesis?.getVoices?.() || [];
        const bare = lc.split("-")[0];
        return voices.some((v) => {
          var vl = v.lang.toLowerCase();
          return vl === lc || vl.startsWith(lc + "-") || vl.startsWith(bare + "-") || vl === bare;
        });
      }

      // ── Owner (beat-0320): base64 → Blob → <audio> playback, warn-once trail ──
      // Was 3 verbatim inline copies (native/Edge, Piper, Kokoro). Single owner now;
      // callers pass the blob mime. Behaviour preserved: same decode loop, same
      // onended revoke, same play() catch → _voicePreviewFailures.play warn-once
      // + revoke (double-revoke stays a safe no-op on the dead-clip path).
      function _previewPlayB64(b64, mime) {
        const _bytes = atob(b64);
        const _arr = new Uint8Array(_bytes.length);
        for (var i = 0; i < _bytes.length; i++) _arr[i] = _bytes.charCodeAt(i);
        const _blob = new Blob([_arr], { type: mime });
        const _url = URL.createObjectURL(_blob);
        const _audio = new Audio(_url);
        _audio.onended = () => { URL.revokeObjectURL(_url); };
        _audio.play().catch(() => {
          _warnPreviewOnce(
            "play",
            "[voice-preview] audio playback rejected (autoplay policy or no output " +
            "device) -- the clip was synthesised but the user heard silence " +
            "(warned once per process; further failures only counted).",
          );
          URL.revokeObjectURL(_url);
        });
      }

      // ── Owner (beat-1806): native / Edge-neural dispatch, lifted verbatim: same
      // name derivation, same MP3/WAV mime decision, same warn-once + toast.
      async function _previewNativeEdge(_vid) {
        const _nvName = _vid.startsWith("edge::") ? _vid : _vid.slice(8);
        const _vl = _previewLangSel(
          _docValue("p-response-lang-mode"),
          _docValue("p-response-lang") || "en",
          _docValue("p-lang-primary") || "en",
        );
        const _nvText = _previewTestText(_vl);
        try {
          var _r = await window.YOY.invoke("tts:native-speak", { text: _nvText, voice: _nvName, speed: 0.95 });
          if (_r?.success && _r.audio) {
            // Edge neural returns MP3; macOS say returns WAV — <audio> autodetects via blob type
            _previewPlayB64(
              _r.audio,
              _vid.startsWith("edge::") || _r.engine === "edge-neural" ? "audio/mpeg" : "audio/wav",
            );
          } else {
            _showToast?.("Voice error: " + (_r?.error || "unknown"), "error");
          }
        } catch(_e) {
          _warnPreviewOnce(
            "native",
            "[voice-preview] native/Edge speak failed -- the Test button surfaces only " +
            "\"Native voice unavailable\", so a rejected bridge call is indistinguishable " +
            "from a dead engine (warned once per process; further failures only counted).",
          );
          _showToast?.("Native voice unavailable", "error");
        }
      }

      async function previewVoice() {
        var _vid = _docValue("voice-select") || "";
        // ── Native / Edge-neural Voice dispatch (direct backend 'say' / edge_tts) ──
        if (_vid.startsWith("native::") || _vid.startsWith("edge::")) {
          await _previewNativeEdge(_vid);
          return;
        }
        return _previewVoiceOrig.apply(this, arguments);
      }

      // ── Owner (beat-1806): Piper branch; caller owns the "piper::" gate.
      async function _previewPiper(testText, voiceId) {
        try {
          const r = await window.YOY.invoke("tts:piper-speak", {
            text: testText,
            modelKey: voiceId.slice(7),
          });
          if (r?.success && r.audio) {
            _previewPlayB64(r.audio, "audio/wav");
          } else {
            _showToast?.("Piper voice unavailable: " + (r?.error || "synthesis failed"), "error");
          }
        } catch (_e) {
          _warnPreviewOnce(
            "piper",
            "[voice-preview] Piper preview failed -- the toast says only " +
            "\"Piper voice test failed\", with no console trail and no error detail " +
            "(warned once per process; further failures only counted).",
          );
          _showToast?.("Piper voice test failed", "error");
        }
      }

      // ── Owner (beat-1806): Kokoro branch; caller owns the "kokoro::" gate.
      async function _previewKokoro(testText, voiceId, lang2) {
        try {
          const _kKey = KOKORO_LANG_MAP[lang2] || KOKORO_LANG_MAP[lang2.split("-")[0]] || null;
          const _kEspeakLang = _kKey ? (KOKORO_ESPEAK[_kKey] || null) : null;
          const r = await window.YOY.invoke("tts:kokoro-speak", {
            text: testText,
            voice: voiceId.slice(8),
            speed: 0.95,
            lang: _kEspeakLang || undefined,
          });
          if (r?.success && r.audio) {
            _previewPlayB64(r.audio, "audio/wav");
          } else {
            _showToast?.(
              "Kokoro voice unavailable: " + (r?.error || "synthesis failed — check worker logs"),
              "error",
            );
          }
        } catch (_e) {
          _warnPreviewOnce(
            "kokoro",
            "[voice-preview] Kokoro preview failed -- the toast says only " +
            "\"Kokoro voice test failed\"; a downed worker is indistinguishable from a " +
            "bad voice id (warned once per process; further failures only counted).",
          );
          _showToast?.("Kokoro voice test failed", "error");
        }
      }

      // ── Owner (beat-1806): Web Speech matching, ws:: pick -> exact -> bare.
      function _matchWsVoice(voices, voiceId, lang2) {
        const bare = lang2.split("-")[0];
        if (voiceId?.startsWith("ws::")) {
          const picked = voices.find((v) => v.name === voiceId.slice(4));
          if (picked) return picked;
        }
        return (
          voices.find((v) => v.lang.toLowerCase() === lang2) ||
          voices.find((v) => v.lang.toLowerCase().startsWith(bare + "-")) ||
          voices.find((v) => v.lang.toLowerCase() === bare) ||
          null
        );
      }

      // ── Owner (beat-1806): Web Speech fallback; guards keep their original
      // order because the three toasts are user-visible and distinct.
      function _previewWebSpeech(testText, voiceId, lang2, voiceLang) {
        if (!window.speechSynthesis) {
          _showToast?.("Voice test unavailable — no speech engine found.", "warning");
          return;
        }
        const voices = window.speechSynthesis.getVoices() || [];
        if (!voices.length) {
          _showToast?.("No voices loaded yet — please wait a moment and try again.", "warning");
          return;
        }
        const matchVoice = _matchWsVoice(voices, voiceId, lang2);
        if (!matchVoice) {
          _showToast?.(
            "No voice available for " + voiceLang + ". Try installing voices in System Settings.",
            "warning",
          );
          return;
        }
        var _utt = new SpeechSynthesisUtterance(testText);
        _utt.voice = matchVoice;
        _utt.rate = 0.95;
        _utt.lang = matchVoice.lang;
        window.speechSynthesis.cancel();
        window.speechSynthesis.speak(_utt);
      }

      // ── Voice Preview (non-native voices) ──────────────────────────────────
      // Handles: Kokoro + Web Speech — NO Piper, NO Cloud TTS
      // Thin sequencer (beat-1806): read fields -> pick engine owner.
      async function _previewVoiceOrig() {
        const mode = _docValue("p-response-lang-mode") || "auto";
        const voiceId = _docValue("voice-select");
        const langFromPrimary = _docValue("p-lang-primary") || "en";
        const langFromResp = _docValue("p-response-lang") || langFromPrimary;
        const voiceLang = mode === "specified" ? langFromResp : langFromPrimary;
        const lang2 = _previewLangSel(mode, langFromResp, langFromPrimary);
        const testText = _previewTestText(lang2);
        if (voiceId?.startsWith("piper::") && window.YOY?.invoke) {
          await _previewPiper(testText, voiceId);
          return;
        }
        if (voiceId?.startsWith("kokoro::") && window.YOY?.invoke) {
          await _previewKokoro(testText, voiceId, lang2);
          return;
        }
        _previewWebSpeech(testText, voiceId, lang2, voiceLang);
      }

// ── Window exports for HTML onclick access (verbatim from voice-picker.js) ──
window._hasWSVoiceForLang = _hasWSVoiceForLang;
window._previewVoiceOrig = _previewVoiceOrig;
window.previewVoice = previewVoice;
