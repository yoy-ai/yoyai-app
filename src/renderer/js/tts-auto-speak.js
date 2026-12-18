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
      } catch (e) {
        console.warn("[renderer:tts-bus:claim] cancel failed:", e && e.message);
      }
      return this._epoch;
    },
    isCurrent(owner) {
      return this[owner] === this._epoch;
    },
  };
}

// TTS Auto-Speak Pipeline — extracted from index.html Block 1a
// Functions: detectLanguage, _dequeueTtsMessage, speakMessage, _speakMessageInternal,
// _getKokoroVoice, _playWavBase64, _speakChunksWS, addTTSButton

// Single owner for "stop current audio" — previously duplicated verbatim
// in 3 places (speakMessage stop / toggle-off guard / stop-previous),
// each copy free to drift. One owner, no drift.
function _stopActiveAudio(btn) {
  window.speechSynthesis.cancel();
  if (_ttsAudio) {
    try {
      _ttsAudio.pause();
    } catch (e) {
      console.warn("[renderer:tts-auto-speak:stop]", e);
    }
    _ttsAudio = null;
  }
  currentSpeakingMessage = null;
  if (btn) btn.textContent = "🔊";
}

// [T14 2026-11-29] Pure script probe — detectLanguage's probe list WITHOUT the
// "auto" guard. _resolveTTSLang needs it: a PINNED (non-"auto") Latin lang
// never reaches script detection (detectLanguage returns the global first),
// so zh text under a pinned "en" sanitized to "" and read-aloud uttered
// nothing in an English voice. This function is the single probe owner;
// detectLanguage delegates to it below (byte-identical probes).
function _detectScriptLang(text) {
  // Check in specificity order — unique script blocks first
  if (/[\uAC00-\uD7AF]/.test(text)) return "ko-KR"; // Korean — Hangul (unique to Korean)
  if (/[\u3040-\u30FF]/.test(text)) return "ja-JP"; // Japanese — hiragana/katakana (unique to Japanese)
  if (/[\u0E00-\u0E7F]/.test(text)) return "th-TH"; // Thai
  if (/[\u0400-\u04FF]/.test(text)) return "ru-RU"; // Cyrillic (Russian/Ukrainian/Bulgarian...)
  if (/[\u0590-\u05FF]/.test(text)) return "he-IL"; // Hebrew
  if (/[\u0600-\u06FF]/.test(text)) return "ar-SA"; // Arabic
  if (/[\u0370-\u03FF]/.test(text)) return "el-GR"; // Greek
  if (/[\u0900-\u097F]/.test(text)) return "hi-IN"; // Devanagari (Hindi/Marathi...)
  if (/[\u0E80-\u0EFF]/.test(text)) return "lo-LA"; // Lao
  if (/[\u1780-\u17FF]/.test(text)) return "km-KH"; // Khmer (Cambodian)
  if (/[\uAC00-\uD7AF]/.test(text)) return "ko-KR";
  if (/[\u0F00-\u0FFF]/.test(text)) return "bo-CN"; // Tibetan
  if (/[\u1000-\u109F]/.test(text)) return "my-MM"; // Burmese
  if (/[\u1E00-\u1EFF]/.test(text)) return "vi-VN"; // Vietnamese (Latin + diacritics)
  if (/[\u4E00-\u9FFF]/.test(text)) {
    // CJK — Chinese assumed. Distinguish Cantonese / Traditional / Simplified.
    // NOTE: \b word boundaries are ASCII-only in JS regex — they NEVER match
    // between CJK chars, so the old /\b(嘅|...)\b/ check was dead code and
    // every Cantonese sentence fell through to zh-CN (Mandarin). Fixed 2026-08-22.
    const cjk = text.match(/[\u4E00-\u9FFF]/g) || [];
    // Cantonese-specific colloquial chars — never used in Simplified/Mandarin
    // writing. A single hit is a strong HK signal.
    // Written as literal characters on purpose [P3-35 2026-10-27]: the old
    // \u escape list had FOUR wrong codepoints (喺 was \u5598, 咗 \u54D7,
    // 哋 \u54CA, 俾 \u4FE5), so the most common Cantonese function words —
    // 我哋 / 咗 / 喺 / 俾 — never matched, every such sentence fell through
    // to zh-CN, and Kokoro read Cantonese with a MANDARIN voice. That is the
    // "sounds like Thai" complaint: right words, wrong phoneme set.
    const hasHK = /[嘅喺咗嚟哋啲咁嗰乜唔俾嘢冇咩喎啫喇嘛]/u.test(text);
    if (hasHK) return "zh-HK"; // Cantonese markers → Cantonese voice
    // Traditional-only characters (each has a distinct simplified form).
    const TRAD_CHARS =
      "這說時後開會與舊點難鍛錯國學書電機來個為對發過還進問間東車馬鳥魚龍風雲飛愛門們體從無氣興頭題願親觀歡讓認識話請讀誰買賣錢銀長張陽陰隊雙離雜雞鴨豬貓媽兒醫藥網線紙紅綠藍見頁貝員貴費貨資質負責訂訊計討論許設詞語謝護課講談論變質覽覺視覺";
    const trad = cjk.filter((c) => TRAD_CHARS.includes(c)).length;
    if (trad / (cjk.length || 1) > 0.05) return "zh-TW"; // Mostly traditional → Taiwan Mandarin
    return "zh-CN"; // Simplified → Mainland Mandarin
  }
  return "en-US";
}

function detectLanguage(text) {
  // Guarded wrapper (original behavior byte-identical): a pinned language
  // wins over detection. Script probing lives in _detectScriptLang so other
  // call sites can probe WITHOUT the pin guard.
  if (ttsLanguage !== "auto") return ttsLanguage;
  return _detectScriptLang(text);
}

// ── TTS Message Queue (non-blocking) ─────────────────────────────────────────
// speakMessage() returns immediately; audio plays in the background via this queue.
// Queue is cleared on cancel so clicking ⏸️ stops any pending items too.
let _messageTtsQueue = [];
let _messageTtsInProgress = false;

async function _dequeueTtsMessage() {
  if (_messageTtsInProgress || _messageTtsQueue.length === 0) return;
  _messageTtsInProgress = true;
  const { text, messageElement } = _messageTtsQueue.shift();
  // try/finally: if _speakMessageInternal throws (bad element, engine error),
  // _messageTtsInProgress must be released or the queue jams forever and
  // every later auto-speak request is silently dropped.
  try {
    await _speakMessageInternal(text, messageElement);
  } catch (e) {
    console.warn("[TTS] speak failed:", e && e.message);
  } finally {
    _messageTtsInProgress = false;
    if (_messageTtsQueue.length > 0) _dequeueTtsMessage();
  }
}

async function speakMessage(text, messageElement) {
  // If already speaking this message — cancel + clear queue (full stop)
  if (currentSpeakingMessage === messageElement) {
    const btn = messageElement.querySelector(".tts-btn");
    _stopActiveAudio(btn);
    _messageTtsQueue = []; // clear any pending items
    window.__YOY_TTS_BUS.claim("stop"); // P0: manual stop invalidates all engines
    _messageTtsInProgress = false;
    return;
  }
  // Enqueue and start draining if idle
  window.__YOY_TTS_BUS.claim("button"); // P0: button engine claims the audio bus
  _messageTtsQueue.push({ text, messageElement });
  if (!_messageTtsInProgress) _dequeueTtsMessage();
}

// ── Route helpers (module-level since the CC44 refactor) ────────────────────
// Previously all three engine routes plus the BCP47 map and both closures
// (_getKokoroVoice / _speakChunksWS) lived inside _speakMessageInternal,
// which measured cognitive complexity 44 (threshold 30). Bodies below are
// verbatim relocations with explicit params; the only folds are the
// duplicated cancel guard and the duplicated success tail (single owners).

// Single owner for the chunk-loop cancel guard — was duplicated verbatim in
// 4 chunk loops (Kokoro / native / Web Speech / Piper), each free to drift.
function _ttsStillMine(messageElement) {
  return currentSpeakingMessage === messageElement && window.__YOY_TTS_BUS.isCurrent("button");
}

// Single owner for the engine success tail — was duplicated verbatim after
// each successful route (reset pointer + restore 🔊).
function _ttsRouteDone(btn) {
  currentSpeakingMessage = null;
  if (btn) btn.textContent = "🔊";
}

// ── BCP-47 normalisation map (shared by Route 1 + Route 2) ─────────────
const _WS_BCP47 = {
  en: "en-AU",
  "en-us": "en-US",
  "en-gb": "en-GB",
  "en-au": "en-AU",
  "en-ca": "en-CA",
  "en-in": "en-IN",
  zh: "zh-CN",
  "zh-cn": "zh-CN",
  "zh-tw": "zh-TW",
  "zh-hk": "zh-HK",
  yue: "zh-HK",
  ja: "ja-JP",
  ko: "ko-KR",
  th: "th-TH",
  vi: "vi-VN",
  id: "id-ID",
  ms: "ms-MY",
  tl: "fil-PH",
  fil: "fil-PH",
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
  fr: "fr-FR",
  de: "de-DE",
  es: "es-ES",
  it: "it-IT",
  pt: "pt-PT",
  "pt-br": "pt-BR",
  "pt-pt": "pt-PT",
  "es-mx": "es-MX",
  ru: "ru-RU",
  pl: "pl-PL",
  nl: "nl-NL",
  tr: "tr-TR",
  sv: "sv-SE",
  da: "da-DK",
  no: "nb-NO",
  nb: "nb-NO",
  fi: "fi-FI",
  ar: "ar-SA",
  he: "he-IL",
  fa: "fa-IR",
  cs: "cs-CZ",
  ro: "ro-RO",
  hu: "hu-HU",
  el: "el-GR",
  uk: "uk-UA",
  hr: "hr-HR",
  bg: "bg-BG",
  sk: "sk-SK",
  sl: "sl-SI",
  sr: "sr-RS",
  lt: "lt-LT",
  lv: "lv-LV",
  et: "et-EE",
  ca: "ca-ES",
  af: "af-ZA",
  sw: "sw-KE",
  ka: "ka-GE",
  cy: "cy-GB",
};

// Resolve TTS language: read from DOM dropdowns (populated from config.json) — localStorage is unreliable
function _resolveTTSLang(text) {
  const _domLang = document.getElementById("p-lang-primary")?.value;
  const _domRespMode = document.getElementById("p-response-lang-mode")?.value;
  const _domRespLang = document.getElementById("p-response-lang")?.value;
  const _savedLang =
    _domRespMode === "specified"
      ? _domRespLang || _domLang || "en"
      : _domLang || localStorage.getItem("tts-language") || "en";
  let lang = _savedLang === "auto" ? detectLanguage(text) : _savedLang;
  // [T14 2026-11-29] Script re-resolve guard: a pinned Latin lang + pure
  // non-Latin text = wrong voice AND _sanitizeTTSText strips every character
  // → the empty-utterance defect (live ZH probe: text="", lang=en-AU). A Latin
  // lang only wins when Latin content actually survives sanitize; otherwise
  // resolve from the text's script (probe owner: _detectScriptLang) so the
  // voice, the BCP47 map AND the downstream sanitize key all recompute.
  // detectLanguage() can't be called here — its "auto" guard would return the
  // pinned global again. Non-Latin saved langs: sanitize keeps everything,
  // guard never fires, behavior unchanged. Latin text under Latin lang:
  // sanitize returns non-empty, guard never fires, behavior unchanged.
  if (lang && text && _TTS_LATIN_LANGS.has(lang.toLowerCase())) {
    // [T14-R3 2026-11-29] Dominance: the pinned Latin lang only wins when it
    // can actually deliver the message. Pure non-Latin text sanitizes to ""
    // (the original #4763 case) AND a Cantonese sentence with a Latin
    // fragment ("T14") sanitizes to just that fragment — non-empty, so the
    // empty-string guard stayed off and 90% of the message was silently
    // dropped (live probe: textHead="T14" in an English voice). Both count
    // as "the Latin lang can't deliver": delivered < 25% of the content.
    const _pinDelivered = _sanitizeTTSText(stripForSpeech(text), lang).trim();
    const _content = stripForSpeech(text).replace(/\s+/g, "");
    const _dominance = _content.length ? _pinDelivered.replace(/\s+/g, "").length / _content.length : 1;
    if (_dominance < 0.25) {
      lang = _detectScriptLang(text) || lang;
    }
  }
  // Resolve lang to lowercase for Chatterbox lookup
  const _langLow = (lang || "en").toLowerCase();
  const _langBare = _langLow.split("-")[0];
  const _wsLang = _WS_BCP47[_langLow] || _WS_BCP47[_langBare] || lang || "en-AU";
  // savedLang is the downstream sanitize key (_speakMessageInternal passes it
  // straight into _sanitizeTTSText) — after a script re-resolve it MUST carry
  // the recomputed lang, or sanitize would strip the text right back to "".
  return { savedLang: lang, langLow: _langLow, langBare: _langBare, wsLang: _wsLang };
}

// Helper: resolve Kokoro voice for current language — reads saved config or picks first available.
function _getKokoroVoice(savedVoice, langLow, langBare) {
  // Try saved personality voice first
  if (savedVoice?.startsWith("kokoro::")) return savedVoice.slice(8);
  // Fallback: pick first voice from KOKORO_VOICES for the current language
  const kKey = KOKORO_LANG_MAP[langLow] || KOKORO_LANG_MAP[langBare];
  if (kKey && KOKORO_VOICES[kKey]?.length) return KOKORO_VOICES[kKey][0].v;
  // Last resort: default English voice
  return KOKORO_VOICES.en?.[0]?.v || "af_bella";
}

// ── Route 1: Kokoro TTS (9 core languages, chunk-by-chunk) ─────────────────
// Falls through to Web Speech if Kokoro not loaded / lang not supported.
async function _speakKokoroRoute(messageElement, btn, chunks, savedVoice, langLow, langBare) {
  if (!(window.YOY?.invoke && (_kokoroSupports(langLow) || _kokoroSupports(langBare)))) return false;
  const kLang = KOKORO_LANG_MAP[langLow] ? langLow : langBare;
  let kSuccess = false;
  try {
    for (const chunk of chunks) {
      if (!_ttsStillMine(messageElement)) break;
      const r = await window.YOY.invoke("tts:kokoro-speak", {
        text: chunk,
        voice: _getKokoroVoice(savedVoice, langLow, langBare),
      });
      if (r?.success && (r.audio || r.wavBase64)) {
        kSuccess = true;
        await _playWavBase64(r.audio || r.wavBase64);
      } else {
        break; // Kokoro failed — fall through to Web Speech
      }
    }
    if (kSuccess) {
      _ttsRouteDone(btn);
      return true;
    }
  } catch (e) {
    console.warn("[TTS button] Kokoro error:", e.message);
  }
  return false;
}

// ── Route 2: OS Native Voice — chunk-by-chunk ───────────────────────────
// Falls through to Route 3 (Piper) if Web Speech fails for all chunks.
// CRITICAL: Always assign utt.voice explicitly. Setting only utt.lang without
// utt.voice causes fallback to default (English) on macOS — the voice reads
// Chinese characters as garbled noise or stops after a few words.
// ── NATIVE FALLBACK: Chromium's Web Speech bridge does NOT list all OS
// voices (e.g. Sinji/Cantonese). If no Web Speech voice matches this
// language, call macOS 'say' / Windows SAPI directly via tts:native-speak.
// Relocated from _speakChunksWS as ONE unit (native + espeak branches).
// Returns true
// iff onDone() was called (caller must stop); false = fall through to
// Web Speech chunk loop.
async function _speakNativeFallback(chunks, wsLang, messageElement, onDone) {
  let nativeOk = false;
  // Function scope: BOTH branches below need these. Previously declared inside
  // the first try{} — the espeak-ng branch's `lang: normLang` threw a swallowed
  // ReferenceError, so the last-resort engine was dead (fixed 2026-11-19, debt
  // row "tts-auto-speak 2.0"; red test d40-espeak-fallback-dead.test.js).
  const normLang = wsLang.toLowerCase().replace(/_/g, "-");
  const normBare = normLang.split("-")[0];
  try {
    const nRes = await window.YOY.invoke("tts:native-voices");
    const nList = (nRes && (nRes.voices || nRes)) || [];
    const arr = Array.isArray(nList) ? nList : [];
    const nativeVoice =
      arr.find((v) => {
        const vl = String(v.lang || v.locale || "")
          .toLowerCase()
          .replace(/_/g, "-");
        // Chinese dialects must match EXACTLY (zh-HK != zh-CN), EXCEPT the
        // Cantonese pair: macOS Sinji reports lang "yue-HK" — a zh-HK request
        // must reach it (yue-hk ≡ zh-hk, same spoken language; T15 2026-11-29).
        if (normBare === "zh" || normBare === "yue") {
          const reqIsCantonese = normLang === "zh-hk" || normLang === "yue-hk";
          return vl === normLang || (reqIsCantonese && (vl === "zh-hk" || vl === "yue-hk"));
        }
        return vl === normLang || vl.split("-")[0] === normBare;
      }) || arr.find((v) => String(v.name || "").toLowerCase() === normBare);
    if (nativeVoice) {
      for (const chunk of chunks) {
        if (!_ttsStillMine(messageElement)) break;
        const r = await window.YOY.invoke("tts:native-speak", {
          text: chunk,
          voice: nativeVoice.name || nativeVoice.voice,
          speed: 0.95,
        });
        if (r?.success && r?.audio) {
          nativeOk = true;
          await _playWavBase64(r.audio);
        }
      }
      if (nativeOk) {
        onDone();
        return true;
      }
    }
  } catch (e) {
    console.warn("[TTS button] Native fallback error:", e.message);
  }
  // ── ESPEAK-NG FALLBACK: last-resort offline engine (142 languages).
  // Covers gap languages (yue/af/az/et/uz/fil) with NO macOS/Windows voice.
  // Calls tts:native-speak with voice="espeak-auto" which routes to espeak-ng.
  if (!nativeOk && window.YOY?.invoke) {
    try {
      const esRes = await window.YOY.invoke("tts:native-speak", {
        text: chunks.join(" "),
        voice: "espeak-auto",
        speed: 0.95,
        lang: normLang,
      });
      if (esRes?.success && esRes?.audio) {
        nativeOk = true;
        await _playWavBase64(esRes.audio);
      }
    } catch (e2) {
      console.warn("[TTS button] espeak-ng fallback error:", e2.message);
    }
  }
  if (nativeOk) {
    onDone();
    return true;
  }
  return false;
}

async function _speakChunksWS(chunks, wsLang, savedVoice, messageElement, onDone) {
  const allVoices = window.speechSynthesis?.getVoices?.() || [];
  const _bare = wsLang.split("-")[0].toLowerCase();
  // Try to find exact voice match, then bare language match
  // Cantonese equivalence (T15 2026-11-29): macOS Sinji reports "yue-HK".
  // A zh-HK request must reach the yue-HK voice BEFORE the zh* prefix tier
  // (which would wrongly pick a Mandarin zh-CN voice).
  const reqLow = wsLang.toLowerCase();
  const reqIsCantonese = reqLow === "zh-hk" || reqLow === "yue-hk";
  const wsVoice =
    allVoices.find((v) => v.lang.toLowerCase() === reqLow) ||
    (reqIsCantonese ? allVoices.find((v) => ["zh-hk", "yue-hk"].includes(v.lang.toLowerCase())) : null) ||
    allVoices.find((v) => v.lang.toLowerCase().startsWith(_bare)) ||
    null;
  // Also check saved ws:: voice from personality
  const namedVoice = savedVoice?.startsWith("ws::")
    ? allVoices.find((v) => v.name === savedVoice.slice(4)) || null
    : null;
  const chosenVoice = namedVoice || wsVoice;
  // ── NATIVE FALLBACK + ESPEAK-NG FALLBACK: verbatim-relocated as ONE unit
  // into _speakNativeFallback (single function, so the normLang block-scope
  // relationship between the two branches is preserved exactly as before).
  if (!chosenVoice && window.YOY?.invoke) {
    if (await _speakNativeFallback(chunks, wsLang, messageElement, onDone)) return;
  }
  for (const chunk of chunks) {
    if (!_ttsStillMine(messageElement)) break;
    await new Promise((resolve) => {
      const utt = new SpeechSynthesisUtterance(chunk);
      utt.lang = wsLang;
      if (chosenVoice) utt.voice = chosenVoice;
      utt.rate = 0.9;
      utt.onend = resolve;
      utt.onerror = (e) => {
        console.warn("[TTS button] Web Speech error:", e.error);
        resolve();
      };
      window.speechSynthesis.speak(utt);
    });
  }
  onDone();
}

// ── Route 3: Piper TTS — baseline offline fallback ──────────────────────
// Only reached if user explicitly selected piper:: voice from picker.
// Auto-TTS (speakText) handles Piper as fallback when OS Voice unavailable.
async function _speakPiperRoute(messageElement, btn, chunks, savedVoice) {
  if (!(window.YOY?.invoke && savedVoice?.startsWith("piper::"))) return false;
  const _piperMdl = savedVoice.slice(7);
  try {
    let piperOk = false;
    for (const chunk of chunks) {
      if (!_ttsStillMine(messageElement)) break;
      const r = await Promise.race([
        window.YOY.invoke("tts:piper-speak", {
          text: chunk,
          modelKey: _piperMdl,
        }),
        new Promise((_, rej) => setTimeout(() => rej(new Error("piper-timeout")), 15000)),
      ]);
      if (r?.success && (r.audio || r.wavBase64)) {
        piperOk = true;
        await _playWavBase64(r.audio || r.wavBase64);
      } else {
        piperOk = false;
        break;
      }
    }
    if (piperOk) {
      _ttsRouteDone(btn);
      return true;
    }
  } catch (e) {
    console.warn("[TTS button] Piper error:", e.message);
  }
  return false;
}

async function _speakMessageInternal(text, messageElement) {
  const btn = messageElement.querySelector(".tts-btn");

  // Toggle off guard (handled by speakMessage wrapper, but keep as safety net)
  if (currentSpeakingMessage === messageElement) {
    _stopActiveAudio(btn);
    return;
  }

  // Stop any previous speech
  _stopActiveAudio(btn);
  currentSpeakingMessage = messageElement;
  if (btn) btn.textContent = "⏸️";

  const { savedLang, langLow, langBare, wsLang } = _resolveTTSLang(text);

  // ── Sanitize: strip markdown first, then strip foreign characters for Latin voices ──
  text = _sanitizeTTSText(stripForSpeech(text), savedLang);

  // ── Split text into chunks for reliable playback (same as speakText) ─────
  // Web Speech silently drops very long utterances. Chatterbox is slow on long text.
  // Chunking ensures complete playback + faster first-word latency.
  const _msgChunks = _splitForSpeech(text);
  const savedVoice = document.getElementById("voice-select")?.value || "";

  // Route 1: Kokoro — chunk-by-chunk; falls through to Web Speech if unsupported.
  if (await _speakKokoroRoute(messageElement, btn, _msgChunks, savedVoice, langLow, langBare)) return;

  // Route 2: OS native voice / Web Speech — chunk-by-chunk (fires async).
  _speakChunksWS(_msgChunks, wsLang, savedVoice, messageElement, () => _ttsRouteDone(btn));

  // Route 3: Piper — only for an explicit piper:: pick in the voice selector.
  if (await _speakPiperRoute(messageElement, btn, _msgChunks, savedVoice)) return;
} // close _speakMessageInternal

function addTTSButton(messageElement, text) {
  if (messageElement.querySelector(".tts-btn")) return;

  const btn = document.createElement("button");
  btn.className = "tts-btn";
  btn.textContent = "🔊";
  btn.style.cssText =
    "background:none;border:none;cursor:pointer;font-size:14px;padding:4px 6px;margin-right:8px;opacity:0.6;";
  btn.onclick = (e) => {
    e.stopPropagation();
    speakMessage(text, messageElement);
  };

  const bubble = messageElement.querySelector(".message-bubble");
  if (bubble) {
    // [FIX 2026-10-28] Speaker button gets its OWN row BELOW the bubble.
    // Old version wrapped bubble+button in one flex row — that shrank the
    // bubble to max-content (narrow-column regression, Boss report
    // 2026-10-27) and shoved the button to the right edge.
    const btnRow = document.createElement("div");
    btnRow.style.cssText = "display:flex;justify-content:flex-start;margin-top:2px;";
    btnRow.appendChild(btn);
    bubble.parentNode.insertBefore(btnRow, bubble.nextSibling);
  }
}

// ── Auto-export to window (for cross-file scope sharing) ──
window._dequeueTtsMessage = _dequeueTtsMessage;
// _getKokoroVoice and _speakChunksWS used to be nested closures inside
// _speakMessageInternal (closing over savedVoice/_langLow/_langBare) and
// could NOT be exported — the old export lines threw ReferenceError at load
// and killed every export below them (Fixed by Charles, Aug 30). Since the
// CC44 refactor both are module-level with explicit params; the export
// surface is intentionally unchanged (internal callers only).
window._playWavBase64 = _playWavBase64;
window._speakMessageInternal = _speakMessageInternal;
window.addTTSButton = addTTSButton;
window.detectLanguage = detectLanguage;
window.speakMessage = speakMessage;
