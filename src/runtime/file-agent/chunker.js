/**
 * YOY Document Chunker
 * ─────────────────────────────────────────────────────────────────────────────
 * Converts text/Markdown into semantically coherent chunks for embedding.
 * Uses Chonkie v1.1.2 (Python) via subprocess — MIT licence, no API keys.
 *
 * Strategy (Chonkie 1.1.2 API — MarkdownChunker removed; use these instead):
 *   Markdown content → RecursiveChunker   (splits on \n\n then sentences)
 *   Plain text       → SentenceChunker    (never cuts mid-sentence + overlap)
 *   Fallback         → paragraph split    (existing YOY behaviour, no Python)
 *
 * Targets ~600-token chunks (≈ 2400 chars). Short docs (< 500 chars) returned
 * as a single chunk — no overhead for tiny content.
 *
 * Install: pip install "chonkie[all]"
 */

const { execFile } = require("child_process");
const path = require("path");
const os = require("os");
const logger = require('../logger.js');

const CHUNK_TIMEOUT_MS = 20000;
const DEFAULT_MAX_CHARS = 2400; // ~600 tokens — model sweet spot for semantic chunking
const DEFAULT_OVERLAP = 240; // ~10% overlap for context continuity (SentenceChunker only)
const MIN_CHUNK_CHARS = 80; // drop chunks shorter than this

// ── Python binary resolution (cross-platform) ────────────────────────────────
// Windows: prefer env override, then system 'python' (python3 alias not set by default)
// Mac/Linux: prefer env override, then common venv/homebrew/system locations
const PYTHON_CANDIDATES =
  process.platform === "win32"
    ? [
        process.env.CHONKIE_PYTHON,
        process.env.KOKORO_PYTHON, // reuse same override used by Kokoro worker
        path.join(os.homedir(), "AppData", "Local", "Programs", "Python", "Python312", "python.exe"),
        "python", // standard Windows alias
        "python3", // may exist if installed via Microsoft Store or added manually
      ].filter(Boolean)
    : [
        process.env.CHONKIE_PYTHON,
        process.env.KOKORO_PYTHON,
        "/opt/homebrew/bin/python3",
        "/usr/local/bin/python3",
        "/usr/bin/python3",
        "python3",
      ].filter(Boolean);

// Module-level Python binary cache
let _resolvedPython = null;

// ── Inline Python script (Chonkie 1.1.2 API) ─────────────────────────────────
// RecursiveChunker: default rules split on \n\n → ". " → whitespace → chars
// SentenceChunker: sentence-boundary split with overlap
// Both fall back gracefully to pure-Python regex if chonkie not installed.
const CHUNK_SCRIPT = `
import sys, json, re

def has_markdown_headings(text):
    return bool(re.search(r'^#{1,3}\\\\s', text, re.MULTILINE))

def regex_sentence_chunk(text, max_chars=2400, overlap=240):
    """Pure-Python sentence chunker — no deps, used as fallback."""
    sentences = re.split(r'(?<=[.!?])\\\\s+', text.strip())
    chunks, current, current_len = [], [], 0
    for sent in sentences:
        if current_len + len(sent) > max_chars and current:
            t = ' '.join(current).strip()
            if len(t) >= 80:
                chunks.append(t)
            # keep overlap sentences
            ov_sents, ov_len = [], 0
            for s in reversed(current):
                if ov_len + len(s) < overlap:
                    ov_sents.insert(0, s); ov_len += len(s)
                else:
                    break
            current, current_len = ov_sents, ov_len
        current.append(sent); current_len += len(sent)
    if current:
        t = ' '.join(current).strip()
        if len(t) >= 80:
            chunks.append(t)
    return chunks or [text[:max_chars]]

def regex_paragraph_chunk(text, max_chars=2400, overlap=0):
    """Pure-Python paragraph chunker — fallback for markdown content."""
    sections = re.split(r'(?=^#{1,3}\\\\s)', text, flags=re.MULTILINE)
    chunks = []
    for sec in sections:
        sec = sec.strip()
        if not sec: continue
        if len(sec) <= max_chars:
            if len(sec) >= 80: chunks.append(sec)
        else:
            # sub-chunk on sentences
            chunks.extend(regex_sentence_chunk(sec, max_chars, overlap))
    return chunks or regex_sentence_chunk(text, max_chars, overlap)

try:
    data = json.loads(sys.stdin.read())
    text     = data.get('text', '')
    max_chars = data.get('max_chars', 2400)
    overlap  = data.get('overlap', 240)

    try:
        from chonkie import RecursiveChunker, SentenceChunker
        use_chonkie = True
    except ImportError:
        use_chonkie = False

    if use_chonkie and has_markdown_headings(text):
        # RecursiveChunker — no overlap param in 1.1.2; handles \\n\\n → sentences
        chunker = RecursiveChunker(chunk_size=max_chars, min_characters_per_chunk=80)
        raw = chunker.chunk(text)
        chunks = [c.text for c in raw if len(c.text.strip()) >= 80]
        chunk_type = 'recursive-markdown'
    elif use_chonkie:
        chunker = SentenceChunker(
            chunk_size=max_chars,
            chunk_overlap=overlap,
            min_sentences_per_chunk=1,
            min_characters_per_sentence=12,
        )
        raw = chunker.chunk(text)
        chunks = [c.text for c in raw if len(c.text.strip()) >= 80]
        chunk_type = 'sentence'
    elif has_markdown_headings(text):
        chunks = regex_paragraph_chunk(text, max_chars, overlap)
        chunk_type = 'paragraph-fallback'
    else:
        chunks = regex_sentence_chunk(text, max_chars, overlap)
        chunk_type = 'sentence-fallback'

    chunks = [c.strip() for c in chunks if c and len(c.strip()) >= 80]

    print(json.dumps({
        'chunks': chunks,
        'count': len(chunks),
        'chunk_type': chunk_type,
        'char_count': sum(len(c) for c in chunks),
    }))
except Exception as e:
    print(json.dumps({'error': str(e), 'chunks': [], 'count': 0}))
`;

// ── Python binary probe ───────────────────────────────────────────────────────

async function _findPython() {
  if (_resolvedPython !== null) return _resolvedPython || null;

  // [RUNTIM-12 2026-10-15] Prefer python-resolver discovery (bundled portable
  // python -> YOY venv) before ad-hoc system candidates. Bare "python" last —
  // on Windows it can hit the Microsoft Store alias stub.
  const candidates = [];
  try {
    const resolved = require("../python-resolver").findPython();
    if (resolved) candidates.push(resolved);
  } catch (_) { /* resolver unavailable — fall through */ }
  for (const c of PYTHON_CANDIDATES) if (!candidates.includes(c)) candidates.push(c);

  for (const candidate of candidates) {
    const ok = await new Promise((res) => {
      const p = execFile(
        candidate,
        ["-c", "from chonkie import SentenceChunker; print('ok')"],
        { timeout: 8000, stdio: ["ignore", "pipe", "ignore"], windowsHide: true },
        (err, stdout) => res(!err && stdout.includes("ok")),
      );
      p?.on?.("error", () => res(false));
    });
    if (ok) {
      _resolvedPython = candidate;
      logger.debug(`[Chunker] ✅ Chonkie ready at ${candidate}`);
      return candidate;
    }
  }

  _resolvedPython = ""; // empty string = "probed, not found"
  console.warn("[Chunker] ⚠️  Chonkie not found — using paragraph fallback");
  return null;
}

// ── Fallback: paragraph split (pure JS, zero deps) ───────────────────────────

function _fallbackChunk(text, maxChars = DEFAULT_MAX_CHARS) {
  if (!text) return [];
  if (text.length <= maxChars) return [text];
  const chunks = [];
  const paragraphs = text.split(/\n\n+/);
  let current = "";
  const flush = () => {
    if (current.trim().length >= MIN_CHUNK_CHARS) chunks.push(current.trim());
    current = "";
  };
  for (const para of paragraphs) {
    // [P6-EMBEDDING-PIPELINE] One paragraph can exceed maxChars on its own when
    // the source has no blank-line boundaries (e.g. a single giant line).
    // Hard-split it on word boundaries instead of emitting an oversized chunk:
    // oversized chunks crash the ONNX embedder. Pieces are pushed whole (no
    // MIN_CHUNK_CHARS filter) so no text is silently dropped.
    if (para.length > maxChars) {
      flush();
      for (const piece of _hardSplit(para, maxChars)) chunks.push(piece);
      continue;
    }
    if (current.length + para.length > maxChars && current.length > 0) flush();
    current += para + "\n\n";
  }
  flush();
  return chunks.length > 0 ? chunks : [text.slice(0, maxChars)];
}

function _hardSplit(text, maxChars) {
  const pieces = [];
  let remaining = text;
  while (remaining.length > maxChars) {
    let cutAt = remaining.lastIndexOf(" ", maxChars);
    if (cutAt <= 0) cutAt = maxChars;
    pieces.push(remaining.slice(0, cutAt));
    remaining = remaining.slice(cutAt).trimStart();
  }
  if (remaining.length > 0) pieces.push(remaining);
  return pieces;
}

// ── Public API ────────────────────────────────────────────────────────────────

/**
 * Chunk text into semantically coherent segments.
 *
 * @param {string} text - Raw text or Markdown content
 * @param {object} [opts] - { maxChars, overlap }
 * @returns {Promise<{ chunks: string[], chunkType: string }>}
 */
async function chunkText(text, opts = {}) {
  const maxChars = opts.maxChars || DEFAULT_MAX_CHARS;
  const overlap = opts.overlap || DEFAULT_OVERLAP;

  if (!text || text.length < 300) {
    // Too short to split — return as single chunk
    return { chunks: text ? [text] : [], chunkType: "single" };
  }

  const python = await _findPython();
  if (!python) {
    return { chunks: _fallbackChunk(text, maxChars), chunkType: "fallback" };
  }

  return new Promise((resolve) => {
    const _fallback = () => resolve({ chunks: _fallbackChunk(text, maxChars), chunkType: "fallback" });
    const inputJson = JSON.stringify({ text, max_chars: maxChars, overlap });

    const proc = execFile(python, ["-c", CHUNK_SCRIPT], { timeout: CHUNK_TIMEOUT_MS, windowsHide: true }, (error, stdout) => {
      if (error) {
        logger.debug(`[Chunker] ⚠️  Python error: ${error.message.slice(0, 80)} — fallback`);
        _fallback();
        return;
      }
      try {
        const result = JSON.parse(stdout.trim());
        if (result.error || !result.chunks?.length) {
          _fallback();
          return;
        }
        logger.debug(`[Chunker] ✅ ${result.count} chunks (${result.chunk_type}) from ${text.length} chars`);
        resolve({ chunks: result.chunks, chunkType: result.chunk_type });
      } catch (_) {
        _fallback();
      }
    });

    if (proc?.stdin) {
      proc.stdin.write(inputJson);
      proc.stdin.end();
    }
  });
}

/**
 * Probe Chonkie availability at startup (non-blocking warm-up).
 */
function warmUp() {
  _findPython().catch((err) => {
    logger.debug(`[Chunker] ⚠️  warmUp probe failed: ${String((err && err.message) || err).slice(0, 200)}`);
  });
}

module.exports = { warmUp, chunkText, _fallbackChunk, _hardSplit };
