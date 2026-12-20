#!/usr/bin/env python3
"""
yoy-python-worker (kokoro-worker.py) — Shared Python subprocess for YOY
Spawned by main.js at startup. Communicates via stdin/stdout JSON lines.

Handles two action types in the same long-running process:
  1. TTS (Kokoro)    — fast speech synthesis, 54 voices, 9 languages
  2. MarkItDown      — document → structured Markdown (PDF, PPTX, DOCX, EPUB…)

Sharing one process means:
  • No cold-start per markitdown file (Python + libraries already loaded)
  • Single process to manage, monitor, and restart
  • Memory shared between TTS and document normalisation workloads

Protocol (stdin → stdout, one JSON per line):
  ── TTS ──────────────────────────────────────────────────────────────────
  IN:  { "id": "r1", "action": "tts",   "text": "Hello", "voice": "af_bella",
                                         "lang": "en-us",  "speed": 0.85 }
  OUT: { "id": "r1", "success": true,   "wavBase64": "...", "sampleRate": 24000 }
  OUT: { "id": "r1", "success": false,  "error": "..." }

  ── MarkItDown ───────────────────────────────────────────────────────────
  IN:  { "id": "r2", "action": "markitdown", "filePath": "/abs/path/to/file.pdf" }
  OUT: { "id": "r2", "success": true,  "markdown": "# Title\n\n..." }
  OUT: { "id": "r2", "success": false, "error": "..." }

  ── Housekeeping ─────────────────────────────────────────────────────────
  IN:  { "id": "ping" }
  OUT: { "id": "ping", "ok": true, "ready": true }

  ── Init (emitted once at startup) ───────────────────────────────────────
  OUT: { "id": "init", "ready": true,  "voiceCount": 54, "markitdown": true }
  OUT: { "id": "init", "ready": false, "error": "..." }
"""

import sys
import os
import json
import base64
import io
import threading
import time

# ── Venv site-packages ────────────────────────────────────────────────────────
VENV = os.environ.get(
    "KOKORO_VENV",
    os.path.join(os.path.expanduser("~"), "Library", "Application Support", "YOY AI", "system", "venv", "lib") if sys.platform == "darwin" else os.path.join(os.environ.get("APPDATA", os.path.expanduser("~")), "YOY AI", "system", "venv", "Lib", "site-packages"),
)
sys.path.insert(0, VENV)

import numpy as np

# ── eSpeak-NG language map (voice prefix → eSpeak code) ──────────────────────
# Used as fallback when misaki is not available for that language.
VOICE_LANG_MAP = {
    "a": "en-us",   # af_*, am_*  → American English
    "b": "en-gb",   # bf_*, bm_*  → British English
    "e": "es",      # ef_*, em_*  → Spanish
    "f": "fr-fr",   # ff_*        → French  (eSpeak: fr-fr, NOT fr)
    "h": "hi",      # hf_*, hm_*  → Hindi
    "i": "it",      # if_*, im_*  → Italian
    "j": "ja",      # jf_*, jm_*  → Japanese
    "p": "pt",      # pf_*, pm_*  → Portuguese
    "z": "cmn",     # zf_*, zm_*  → Mandarin Chinese (eSpeak: cmn, NOT zh)
}

# ── Misaki G2P singletons — lazy-loaded at first use ─────────────────────────
# misaki produces phoneme strings that MATCH the training data for zh/ja voices.
# Without misaki, kokoro_onnx falls back to eSpeak whose phoneme set is
# incompatible with the zh/ja voice weights → garbled output.
_misaki_zh = None   # ZHG2P() instance or False (unavailable)
_misaki_ja = None   # JAG2P() instance or False (unavailable)

# ── Piper TTS model cache — avoids 0.1–0.4s reload on each request ───────────
_piper_cache = {}   # model_path → PiperVoice instance


def _get_zh_g2p():
    global _misaki_zh
    if _misaki_zh is not None:
        return _misaki_zh
    try:
        import warnings
        warnings.filterwarnings("ignore")   # suppress jieba pkg_resources warning
        from misaki import zh as _mzh
        _misaki_zh = _mzh.ZHG2P()
    except Exception:
        _misaki_zh = False
    return _misaki_zh


def _get_ja_g2p():
    global _misaki_ja
    if _misaki_ja is not None:
        return _misaki_ja
    try:
        from misaki import ja as _mja
        _misaki_ja = _mja.JAG2P()
    except Exception:
        _misaki_ja = False
    return _misaki_ja

# ── MarkItDown lazy singleton ─────────────────────────────────────────────────
_md_instance  = None   # MarkItDown() — created on first markitdown request
_md_available = None   # True/False after first attempt


def _get_markitdown():
    """Return the MarkItDown singleton, or None if unavailable."""
    global _md_instance, _md_available
    if _md_available is not None:
        return _md_instance
    try:
        from markitdown import MarkItDown
        _md_instance  = MarkItDown()
        _md_available = True
    except Exception:
        _md_available = False
    return _md_instance


# ── Helpers ───────────────────────────────────────────────────────────────────

def send(obj):
    sys.stdout.write(json.dumps(obj) + "\n")
    sys.stdout.flush()


def pcm_to_wav_bytes(samples: "np.ndarray", sample_rate: int) -> bytes:
    """Convert float32 PCM array → 16-bit WAV bytes."""
    import wave
    buf = io.BytesIO()
    with wave.open(buf, "wb") as wf:
        wf.setnchannels(1)
        wf.setsampwidth(2)
        wf.setframerate(sample_rate)
        pcm16 = np.clip(samples * 32767, -32768, 32767).astype(np.int16)
        wf.writeframes(pcm16.tobytes())
    return buf.getvalue()


# ── Request handlers ──────────────────────────────────────────────────────────

def _g2p_unwrap(g2p, text):
    """misaki G2P instances return (phonemes, tokens). kokoro.create(is_phonemes=True)
    requires a plain str — passing the tuple raised
    "expected string or bytes-like object, got 'tuple'" (measured E2E)."""
    out = g2p(text)
    if isinstance(out, (tuple, list)):
        return out[0] or ""
    return out or ""


def handle_tts(req_id, req, kokoro=None):
    """Handle TTS — lazily loads Kokoro model on first call."""
    if kokoro is None:
        try:
            kokoro = _get_kokoro()
        except Exception as e:
            send({"id": req_id, "success": False, "error": f"TTS model not loaded: {e}"})
            return
    """Synthesise speech via Kokoro ONNX.

    For zh (Mandarin) and ja (Japanese) voices we pre-phonemise with misaki
    and call kokoro.create(..., is_phonemes=True).  This uses the same G2P
    the voice models were trained on, instead of eSpeak-NG whose phoneme set
    is incompatible with zh/ja weights → garbled output without misaki.
    """
    text   = req.get("text", "")
    voice  = req.get("voice", "af_bella")
    speed  = float(req.get("speed", 0.85))
    prefix = voice[0] if voice else "a"
    lang   = req.get("lang") or VOICE_LANG_MAP.get(prefix, "en-us")
    # FIX (r8): kokoro-onnx's espeak backend REJECTS bare codes ("en", "fr", "zh")
    # with 'language X is not supported by the espeak backend'. Normalise them.
    _BARE_FIX = {
        "en": "en-us", "fr": "fr-fr", "pt": "pt-br", "zh": "cmn",
        "zh-cn": "cmn", "zh-tw": "cmn", "cmn": "cmn", "yue": "yue",
    }
    lang = _BARE_FIX.get(str(lang).lower(), lang)

    # ── Foreign character sanitization ─────────────────────────────────────
    # For Latin-language voices (en, fr, de, es, etc.): strip CJK, Arabic,
    # Cyrillic, Indic, Thai so TTS doesn't say "Chinese letters" or garble.
    # For non-Latin voices (zh, ja, ko, ar, hi, ru): keep everything.
    # FIX (r8): prefix letter → script family. 'h' is Hindi = Devanagari, NOT Latin.
    # Previously 'h' sat in _LATIN_PREFIXES so every Devanagari char was deleted →
    # Hindi produced <0.6s of near-silence for a full sentence (measured E2E).
    _LATIN_PREFIXES = {'a', 'b', 'e', 'f', 'i', 'p'}  # en, en-gb, es, fr, it, pt
    _DEVANAGARI_PREFIXES = {'h'}                      # hi — keep Devanagari intact
    if prefix in _DEVANAGARI_PREFIXES:
        import re
        # Hindi: keep Devanagari + ASCII; drop CJK / Arabic / Cyrillic / Thai
        text = re.sub(r'[\u4E00-\u9FFF\u3400-\u4DBF\uF900-\uFAFF\u3040-\u30FF\uAC00-\uD7AF]', '', text)
        text = re.sub(r'[\u0600-\u06FF\u0750-\u077F\u08A0-\u08FF]', '', text)
        text = re.sub(r'[\u0400-\u04FF\u0500-\u052F]', '', text)
        text = re.sub(r'[\u0E00-\u0E7F]', '', text)
        text = re.sub(r'\s{2,}', ' ', text).strip()
    if prefix in _LATIN_PREFIXES:
        import re
        text = re.sub(r'[\u4E00-\u9FFF\u3400-\u4DBF\uF900-\uFAFF\u3000-\u303F\uFF00-\uFFEF]', '', text)
        text = re.sub(r'[\u0600-\u06FF\u0750-\u077F\u08A0-\u08FF]', '', text)
        text = re.sub(r'[\u0400-\u04FF\u0500-\u052F]', '', text)
        text = re.sub(r'[\u0900-\u097F\u0980-\u09FF\u0A00-\u0A7F\u0A80-\u0AFF\u0B00-\u0B7F\u0B80-\u0BFF\u0C00-\u0C7F\u0C80-\u0CFF\u0D00-\u0D7F]', '', text)
        text = re.sub(r'[\u0E00-\u0E7F]', '', text)
        text = re.sub(r'\s{2,}', ' ', text).strip()

    try:
        # ── Misaki pre-phonemisation for zh / ja ─────────────────────────────
        use_phonemes = False
        phoneme_text = text

        if prefix == "z":          # zf_* / zm_* → Mandarin Chinese
            g2p = _get_zh_g2p()
            if g2p:
                phoneme_text = _g2p_unwrap(g2p, text)
                use_phonemes = True

        elif prefix == "j":        # jf_* / jm_* → Japanese
            g2p = _get_ja_g2p()
            if g2p:
                phoneme_text = _g2p_unwrap(g2p, text)
                use_phonemes = True

        # ── Synthesise ───────────────────────────────────────────────────────
        if use_phonemes:
            samples, sample_rate = kokoro.create(
                phoneme_text, voice=voice, speed=speed, is_phonemes=True, trim=True
            )
        else:
            samples, sample_rate = kokoro.create(
                text, voice=voice, speed=speed, lang=lang, trim=True
            )

        wav_bytes = pcm_to_wav_bytes(samples, sample_rate)
        wav_b64   = base64.b64encode(wav_bytes).decode("ascii")
        send({"id": req_id, "success": True,
              "wavBase64": wav_b64, "sampleRate": sample_rate})
    except Exception as e:
        send({"id": req_id, "success": False, "error": str(e)})


def handle_piper_tts(req_id, req):
    """Synthesise speech via Piper TTS (MIT-licensed offline neural TTS).

    Uses PiperVoice with bundled ONNX models from resources/piper/voices/.
    Model instances are cached in _piper_cache — first call ~0.4s, subsequent <0.1s.
    """
    text = req.get("text", "")
    model_key = req.get("modelKey", "")
    model_path  = req.get("model_path", "")
    if not model_path and model_key:
        _piper_dirs = []
        _env_dir = os.environ.get("PIPER_VOICES_DIR", "")
        if _env_dir:
            _piper_dirs.append(_env_dir)
        _script_dir = os.path.dirname(os.path.abspath(__file__))
        _piper_dirs.append(os.path.join(_script_dir, "..", "..", "resources", "piper", "voices"))
        for _d in _piper_dirs:
            _c = os.path.join(_d, model_key + ".onnx")
            if os.path.exists(_c):
                model_path = _c
                break
    config_path = req.get("config_path") or ((model_path + ".json") if model_path else "")

    if not model_path or not os.path.exists(model_path):
        send({"id": req_id, "success": False, "error": f"piper-model-not-found:{model_path}"})
        return

    try:
        from piper import PiperVoice
        if model_path not in _piper_cache:
            cfg = config_path if os.path.exists(config_path) else None
            _piper_cache[model_path] = PiperVoice.load(model_path, config_path=cfg, use_cuda=False)

        voice  = _piper_cache[model_path]
        chunks = list(voice.synthesize(text))

        if not chunks:
            send({"id": req_id, "success": False, "error": "piper-no-audio"})
            return

        import wave
        buf = io.BytesIO()
        with wave.open(buf, "wb") as wf:
            wf.setnchannels(chunks[0].sample_channels)
            wf.setsampwidth(chunks[0].sample_width)
            wf.setframerate(chunks[0].sample_rate)
            for ch in chunks:
                wf.writeframes(ch.audio_int16_bytes)
        buf.seek(0)
        wav64 = base64.b64encode(buf.read()).decode("ascii")
        send({"id": req_id, "success": True,
              "wavBase64": wav64, "sampleRate": chunks[0].sample_rate})

    except Exception as e:
        send({"id": req_id, "success": False, "error": str(e)})


def handle_detect_lang(req_id, req):
    """Detect the language of text using langdetect (Google's language-detection library).

    Supports 55 languages including all Latin-script European languages.
    Returns ISO 639-1 codes (e.g. 'fr', 'de', 'es', 'zh-cn', 'ja').
    Used by the renderer to route TTS to Kokoro (9 langs), Piper (42 langs), or Web Speech.

    Short texts (<10 chars) are rejected as unreliable — caller should fall back to langPrimary.
    DetectorFactory.seed=42 ensures deterministic results across calls.
    """
    text = req.get("text", "").strip()
    if len(text) < 5:
        send({"id": req_id, "success": True, "lang": None, "reason": "too-short"})
        return
    try:
        from langdetect import detect, DetectorFactory
        DetectorFactory.seed = 42  # deterministic — same text always gives same result
        lang_code = detect(text)   # returns e.g. 'fr', 'de', 'zh-cn', 'ja', 'ru'
        send({"id": req_id, "success": True, "lang": lang_code})
    except Exception as e:
        send({"id": req_id, "success": False, "lang": None, "error": str(e)})


def handle_markitdown(req_id, req):
    """Convert a document file to structured Markdown."""
    file_path = req.get("filePath", "")
    if not file_path or not os.path.exists(file_path):
        send({"id": req_id, "success": False, "error": "file-not-found"})
        return

    md = _get_markitdown()
    if md is None:
        send({"id": req_id, "success": False, "error": "markitdown-not-installed"})
        return

    try:
        result   = md.convert(file_path)
        markdown = result.text_content or ""
        if not markdown.strip():
            send({"id": req_id, "success": False, "error": "empty-output"})
        else:
            send({"id": req_id, "success": True, "markdown": markdown})
    except Exception as e:
        send({"id": req_id, "success": False, "error": str(e)})


def _download_file(url, dest):
    """Download a file with progress, following redirects."""
    import urllib.request
    import ssl
    ctx = ssl.create_default_context()
    tmp = dest + ".tmp"
    try:
        urllib.request.urlretrieve(url, tmp)
        os.rename(tmp, dest)
        return True
    except Exception as e:
        try: os.unlink(tmp)
        except: pass
        return False

# ── Main ──────────────────────────────────────────────────────────────────────


# ── Kokoro ONNX lazy singleton ────────────────────────────────────────────────
# Loaded on first TTS request, NOT at startup.
# Saves ~2.5 GB RAM at idle (critical for multi-instance machines).
_kokoro_instance = None   # Kokoro() instance
_kokoro_lock = threading.Lock()

def _get_kokoro():
    """Lazy-load Kokoro ONNX model on first TTS request.

    [P3-35 2026-10-27] The old guard raised "Kokoro model is still loading" when
    a second TTS request arrived during a cold load. On Brian a cold load can
    take 78s (model + voices mmap under swap pressure), so any quick second
    utterance — or the app's own pre-warm racing the first speak — failed with a
    red error instead of just being slow. Now it waits on a lock and returns the
    shared instance, so concurrent callers queue instead of breaking.
    """
    global _kokoro_instance
    if _kokoro_instance is not None:
        return _kokoro_instance
    with _kokoro_lock:
        if _kokoro_instance is not None:   # loaded while we waited
            return _kokoro_instance
        try:
            import kokoro_onnx
            # Resolve model paths (same logic as main, deferred to first use)
            script_dir  = os.path.dirname(os.path.abspath(__file__))
            bundled_dir = os.path.join(script_dir, "..", "resources", "kokoro")
            # Instance-aware: use KOKORO_MODEL_DIR, or fall back to the YOY instance dir.
            # Previously hardcoded 'Brian' which broke for David Parker / Eric Chan.
            _default_dir = os.environ.get("KOKORO_MODEL_DIR")
            if not _default_dir:
                _inst = os.environ.get("YOY_INSTANCE", "").strip()
                _inst_name = _inst if _inst else os.path.basename(os.path.expanduser("~"))
                _default_dir = os.path.join(os.path.expanduser("~"), "YOY", _inst_name, "kokoro-model")
            user_dir    = _default_dir
            model_dir   = bundled_dir if os.path.isdir(bundled_dir) else user_dir
            voices_path = os.path.join(model_dir, "voices-v1.0.bin")
            int8_path   = os.path.join(model_dir, "kokoro-v1.0.int8.onnx")
            full_path   = os.path.join(model_dir, "kokoro-v1.0.onnx")
            model_path  = int8_path if os.path.exists(int8_path) else full_path
            if not os.path.exists(model_path) or not os.path.exists(voices_path):
                raise RuntimeError(f"Kokoro models not found at {model_dir}")
            _kokoro_instance = kokoro_onnx.Kokoro(model_path, voices_path)
            return _kokoro_instance
        except Exception:
            raise

def main():
    # Check bundled resources first (shipped with installer), then userData
    script_dir  = os.path.dirname(os.path.abspath(__file__))
    bundled_dir = os.path.join(script_dir, "..", "resources", "kokoro")
    _default_dir = os.environ.get("KOKORO_MODEL_DIR")
    if not _default_dir:
        _inst = os.environ.get("YOY_INSTANCE", "").strip()
        _inst_name = _inst if _inst else os.path.basename(os.path.expanduser("~"))
        _default_dir = os.path.join(os.path.expanduser("~"), "YOY", _inst_name, "kokoro-model")
    user_dir    = _default_dir

    # Prefer bundled if it exists
    model_dir = bundled_dir if os.path.isdir(bundled_dir) else user_dir

    voices_path = os.path.join(model_dir, "voices-v1.0.bin")
    int8_path   = os.path.join(model_dir, "kokoro-v1.0.int8.onnx")
    full_path   = os.path.join(model_dir, "kokoro-v1.0.onnx")
    model_path  = int8_path if os.path.exists(int8_path) else full_path

    # Also re-download if files exist but are 0 bytes (corrupt/failed download)
    if os.path.exists(model_path) and os.path.getsize(model_path) == 0:
        os.remove(model_path)
    if os.path.exists(voices_path) and os.path.getsize(voices_path) == 0:
        os.remove(voices_path)
    # Re-resolve model_path after potential deletion
    model_path  = int8_path if os.path.exists(int8_path) else full_path

    if not os.path.exists(model_path) or not os.path.exists(voices_path):
        # Auto-download to user dir if missing (first run on dev machine)
        send({"id": "init", "ready": False, "success": False,
              "status": "downloading", "error": f"Kokoro models missing — downloading to {user_dir}"})
        os.makedirs(user_dir, exist_ok=True)
        voices_dest = os.path.join(user_dir, "voices-v1.0.bin")
        model_dest  = os.path.join(user_dir, "kokoro-v1.0.int8.onnx")
        hf_base = "https://github.com/thewh1teagle/kokoro-onnx/releases/download/model-files-v1.0"
        dl_ok = True
        if not os.path.exists(voices_dest):
            send({"id": "init", "ready": False, "status": "downloading", "detail": "voices-v1.0.bin"})
            dl_ok = dl_ok and _download_file(f"{hf_base}/voices-v1.0.bin", voices_dest)
        if not os.path.exists(model_dest):
            send({"id": "init", "ready": False, "status": "downloading", "detail": "kokoro-v1.0.int8.onnx"})
            dl_ok = dl_ok and _download_file(f"{hf_base}/kokoro-v1.0.int8.onnx", model_dest)
        if not dl_ok or not os.path.exists(model_dest) or not os.path.exists(voices_dest):
            send({"id": "init", "ready": False, "success": False,
                  "error": "Failed to download Kokoro models"})
            return
        model_dir   = user_dir
        model_path  = model_dest
        voices_path = voices_dest

    # ── Lazy-load: model NOT loaded at startup ───────────────────────────
    # Kokoro ONNX model loads on first TTS request via _get_kokoro()
    # This saves ~2.5 GB RAM at idle (critical for multi-instance machines)
    # Verify model files exist so we can report readiness:
    try:
        import os as _os
        if not _os.path.exists(model_path) or not _os.path.exists(voices_path):
            send({"id": "init", "ready": False, "success": False,
                  "error": f"Kokoro models not found at {model_dir}"})
            return
        # Read voice count from voices file header without loading model
        import struct
        with open(voices_path, "rb") as vf:
            header = vf.read(1024)
        # Known voice IDs (Kokoro v1.0 has 54 voices). We list them now
        # so the init signal carries voice names even before the model loads.
        voice_list = [
            # en / en-us (9 voices)
            'af_bella', 'af_heart', 'af_aoede', 'af_kore', 'af_nicole', 'af_sarah',
            'am_fenrir', 'am_michael', 'am_puck',
            # en-gb (4 voices)
            'bf_emma', 'bf_isabella', 'bm_fable', 'bm_george',
            # ja (5 voices)
            'jf_alpha', 'jf_gongitsune', 'jf_nezumi', 'jf_tebukuro', 'jm_kumo',
            # zh-cn / zh-tw (8 voices)
            'zf_xiaobei', 'zf_xiaoni', 'zf_xiaoxiao', 'zf_xiaoyi',
            'zm_yunjian', 'zm_yunxi', 'zm_yunxia', 'zm_yunyang',
            # es (3 voices)
            'ef_dora', 'em_alex', 'em_santa',
            # fr (1 voice)
            'ff_siwis',
            # hi (4 voices)
            'hf_alpha', 'hf_beta', 'hm_omega', 'hm_psi',
            # it (2 voices)
            'if_sara', 'im_nicola',
            # pt-br (3 voices)
            'pf_dora', 'pm_alex', 'pm_santa',
        ]
    except Exception as e:
        send({"id": "init", "ready": False, "success": False, "error": str(e)})
        return

    # Probe MarkItDown availability at startup (lazy — no import delay on TTS path)
    md_available = _get_markitdown() is not None

    # Misaki G2P — already lazy-loaded via _get_zh_g2p() / _get_ja_g2p()
    # No eager probing (saves RAM at idle)
    misaki_zh_ok = None   # probed on first zh voice request
    misaki_ja_ok = None   # probed on first ja voice request

    # Probe Piper TTS availability (MIT-licensed offline neural TTS)
    piper_available = False
    try:
        from piper import PiperVoice  # noqa: F401
        piper_available = True
    except Exception:
        pass

    # Probe langdetect availability (language identification for TTS routing)
    langdetect_available = False
    try:
        from langdetect import detect, DetectorFactory  # noqa: F401
        DetectorFactory.seed = 42
        langdetect_available = True
    except Exception:
        pass

    send({
        "id":          "init",
        "ready":       True,
        "success":     True,
        "voices":      voice_list,
        "voiceCount":  len(voice_list) if voice_list else 54,
        "markitdown":  md_available,       # MarkItDown document extraction ready
        "misakiZh":    misaki_zh_ok,       # Chinese G2P (lazy — probed on first use)
        "misakiJa":    misaki_ja_ok,       # Japanese G2P (lazy — probed on first use)
        "piper":       piper_available,    # Piper TTS offline neural synthesis
        "langdetect":  langdetect_available, # Language ID for auto TTS routing
        "lazyModel":   True,               # Kokoro model loads on first TTS request
    })

    # ── Model pre-warm [P3-35 2026-10-27] ────────────────────────────────
    # Measured on Brian: the FIRST tts request after a spawn spends ~78s inside
    # kokoro_onnx.Kokoro() (model + voices mmap on a box under swap pressure),
    # and the app's call times out long before that — so the first thing said
    # after a restart produced no sound at all. Loading here, in a daemon
    # thread right after `ready`, moves that cost off the user's first sentence.
    def _prewarm():
        try:
            t0 = time.time()
            _get_kokoro()
            sys.stderr.write(f"[kokoro-worker] model pre-warmed in {time.time() - t0:.1f}s\n")
            sys.stderr.flush()
        except Exception as e:  # noqa: BLE001 — pre-warm must never kill the worker
            sys.stderr.write(f"[kokoro-worker] pre-warm failed: {e}\n")
            sys.stderr.flush()

    threading.Thread(target=_prewarm, daemon=True, name="kokoro-prewarm").start()

    # ── Request loop ──────────────────────────────────────────────────────
    for line in sys.stdin:
        line = line.strip()
        if not line:
            continue
        try:
            req = json.loads(line)
        except Exception:
            continue

        req_id = req.get("id", "unknown")
        action = req.get("action", "tts")   # default to tts for backward compat

        if req_id == "ping":
            send({"id": "ping", "ok": True, "ready": True})
            continue

        if action == "markitdown":
            handle_markitdown(req_id, req)
        elif action == "piper_tts":
            handle_piper_tts(req_id, req)
        elif action == "detect_lang":
            handle_detect_lang(req_id, req)
        else:
            # "tts" or legacy requests without action field
            handle_tts(req_id, req)  # kokoro loaded lazily inside handler


if __name__ == "__main__":
    main()
