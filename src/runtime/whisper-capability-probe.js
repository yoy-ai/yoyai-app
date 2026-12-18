/**
 * whisper-capability-probe — 2026-11-06 STT outage hotfix (Boss-reported)
 * ─────────────────────────────────────────────────────────────────────────
 * OUTAGE: p25-U05 added upstream whisper.cpp anti-hallucination flags
 * (-nc -sns -nth -et -lpt -tp -tpi). The Windows custom whisper build this
 * machine actually runs does NOT know `-nc` (and its whisper-server also
 * lacks -tp/-tpi). Result: CLI printed usage and exited without producing a
 * .txt; the warm server died at spawn — EVERY PTT press returned an empty
 * transcript → "🎤 No speech detected" on every press.
 *
 * FIX: never hard-assume a flag exists. Probe the real binary once with
 * --help (cheap: prints usage, exit 0, no model load), cache per binary,
 * then emit only flags the binary supports — unsupported flags drop.
 * [CANTO-PROMPT 2026-11-07] -nc/-mc 0 intentionally NOT emitted: max-context 0
 * nullifies the per-request prompt (the Cantonese bias vector). Verified by
 * A/B + flag bisect: PLAIN -> prompt honoured; "-mc 0" -> prompt discarded.
 *   -tp/-tpi            →  dropped (server carries temperature per-request
 *                           as form fields; CLI-only where supported)
 * Probe failure (spawn error / timeout) → conservative legacy arg set
 * (proven to work on every build we have ever shipped).
 */
const { execFile } = require("child_process");

const HELP_TIMEOUT_MS = 15000;
const CACHE_TTL_MS = 10 * 60 * 1000; // re-probe at most every 10 min per binary

/** exePath -> { tokens:Set<string>|null, at:number } */
const _cache = new Map();

/**
 * U05 anti-hallucination tune set, expressed as capability rules.
 * anyOf: tokens accepted as "supported" (short or long form in --help).
 * args:  exact argv chunk to emit when supported.
 * fallback: argv chunk emitted instead when NOT supported (optional).
 */
const U05_TUNE_RULES = [
  // [CANTO-PROMPT 2026-11-07] The -nc / -mc 0 rule was REMOVED on purpose.
  // Bisected on whisper-bin-x64 b5454 (and true for the 8/20 custom build too):
  // max-context=0 (-mc 0) and -nc both zero out the initial prompt/context
  // window, which is EXACTLY where the per-request Cantonese prompt lands.
  // With -mc 0 present, fd.append("prompt", ...) is silently discarded ->
  // Cantonese STT regresses to Mandarin written Chinese (Boss-reported).
  // Ghost-text hallucination defence is owned by the r7 composite guard
  // (STTGhostScrubber); the remaining U05 flags below stay anti-hallucination.
  { anyOf: ["-sns", "--suppress-nst"], args: ["-sns"] },
  { anyOf: ["-nth", "--no-speech-thold"], args: ["-nth", "0.6"] },
  { anyOf: ["-et", "--entropy-thold"], args: ["-et", "2.4"] },
  { anyOf: ["-lpt", "--logprob-thold"], args: ["-lpt", "-1.0"] },
  { anyOf: ["-tp", "--temperature"], args: ["-tp", "0"] },
  { anyOf: ["-tpi", "--temperature-inc"], args: ["-tpi", "0.2"] },
];

/** Extract "-x"/"--xyz" style option tokens from --help text. */
function _tokensFromHelp(text) {
  const set = new Set();
  if (!text) return set;
  const re = /(^|\s)(-{1,2}[A-Za-z][A-Za-z0-9-]*)/g;
  let m;
  while ((m = re.exec(text))) set.add(m[2]);
  return set;
}

/**
 * Probe a whisper binary's supported option tokens via --help.
 * Resolves Set<string> of tokens, or null when the probe itself failed
 * (binary missing / spawn error / timeout) — callers must then fall back
 * to the conservative legacy arg set.
 */
async function probeWhisperFlags(exePath) {
  if (!exePath) return null;
  const hit = _cache.get(exePath);
  if (hit && Date.now() - hit.at < CACHE_TTL_MS) return hit.tokens;
  let tokens = null;
  try {
    const { stdout, stderr } = await new Promise((resolve, reject) => {
      const child = execFile(
        exePath,
        ["--help"],
        { timeout: HELP_TIMEOUT_MS, windowsHide: true, maxBuffer: 4 * 1024 * 1024 },
        (err, out, errOut) => {
          // whisper examples print usage to stderr on some builds, stdout on
          // others; exit 0 either way. An err with output is still usable.
          if (out || errOut) resolve({ stdout: out || "", stderr: errOut || "" });
          else reject(err || new Error("no help output"));
        },
      );
      // Guard: child may be null in exotic embeds
      if (!child) reject(new Error("spawn failed"));
    });
    tokens = _tokensFromHelp(String(stdout) + "\n" + String(stderr));
    if (tokens.size === 0) tokens = null; // empty parse == treat as unknown
  } catch (_) {
    tokens = null;
  }
  _cache.set(exePath, { tokens, at: Date.now() });
  return tokens;
}

/**
 * Emit the U05 tune set for THIS binary.
 * @param {Set<string>|null} tokens  probe result (null = unknown/failed)
 * @returns {string[]} argv chunk — supported flags as-is, `-nc` → `-mc 0`
 *                   fallback, unsupported flags silently dropped; empty array
 *                   when the probe failed entirely (legacy-args mode).
 */
function u05TuneArgs(tokens) {
  if (!tokens) return []; // probe failed → conservative legacy set
  const out = [];
  for (const rule of U05_TUNE_RULES) {
    const supported = rule.anyOf.some((t) => tokens.has(t));
    if (supported) out.push(...rule.args);
    else if (rule.fallback && rule.fallback.filter((t) => t.startsWith("-")).every((t) => tokens.has(t)))
      out.push(...rule.fallback); // only check flags; values (e.g. "0") never appear in help tokens
    // else: unsupported with no viable fallback → drop silently
  }
  return out;
}

/** Test-only: clear the probe cache. */
function _clearCacheForTests() {
  _cache.clear();
}

module.exports = {
  probeWhisperFlags,
  u05TuneArgs,
  U05_TUNE_RULES,
  _clearCacheForTests,
};
