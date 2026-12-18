/**
 * YOY DNA Recall — error-triggered lesson pointers
 * ──────────────────────────────────────────────────────────────────────────
 * [DNA-T1 2026-11-02] Boss directive: lessons must surface AT THE MOMENT they
 * are needed ("適當時用"), not only when the model happens to browse the DNA
 * index in its system prompt.
 *
 * Design constraint (P3-184 lesson): a hint may not make claims it cannot
 * prove. A DNA recall line is a POINTER, not a diagnosis — it asserts only
 * that a curated lesson exists whose title matches tokens from this failure.
 * That cannot be false; worst case it is irrelevant. To keep relevance high:
 *   • score = distinct slug-token hits from cmd + failure text
 *   • threshold ≥ 2 tokens, or exactly 1 when it came from a hard error
 *     signature ("command not found", ENOENT, EACCES, …)
 *   • ONE line max, appended AFTER all specific hints
 *   • never fires on policy-block refusals or pre-execution shapes (the
 *     caller attachShellHints already returns before us in those cases)
 *
 * Telemetry (Phase B seed): every trigger bumps dataDir/dna-stats.json
 * {<slug>: {triggered: n}}; the read_file DNA fast-path bumps {reads: n}.
 * Best-effort only: never throw, never block a failing command's result.
 */

const fs = require("fs");
const path = require("path");
const logger = require("../../logger.js");
const { getPath } = require("../../paths.js");

// ── Keyword index (built once per process from the DNA manifest) ──────────
// minimal stoplist: articles/prepositions/conjunctions only. Words like
// "verify"/"file"/"run" ARE discriminative in lesson titles — keep them.
const STOP = new Set([
  "prod",
  "the",
  "a",
  "an",
  "of",
  "to",
  "in",
  "on",
  "for",
  "and",
  "or",
  "not",
  "with",
  "before",
  "after",
  "your",
  "you",
  "it",
  "its",
  "this",
  "that",
  "is",
  "are",
  "be",
  "never",
  "always",
  "use",
  "using",
  "when",
  "while",
  "into",
  "from",
  "by",
  "at",
  "as",
  "if",
  "then",
  "else",
  "no",
  "yes",
  "dna",
  "md",
  "lesson",
  "how",
  "why",
  // [DNA-T1b 2026-11-02] domain-neutral boilerplate — these appear in nearly
  // every tool error ("[ToolExecutor]", "Command failed", "Exit code") and in
  // too many slugs to carry any specific meaning. Without this list a token
  // like "tool" (df≤3) fires on EVERY tool error (measured: one lesson won
  // 285/300 rows — pure noise).
  "tool",
  "tools",
  "executor",
  "guard",
  "suggest",
  "command",
  "cmd",
  "error",
  "errors",
  "output",
  "exit",
  "code",
  "failed",
  "fail",
  "log",
  "logs",
  "run",
  "runs",
  "test",
  "tests",
  "file",
  "files",
  "path",
  "paths",
  "apply",
  "step",
  "steps",
  "agent",
  "session",
  "turn",
  "turns",
]);

// Hard error signatures: when one appears, it EXPANDS to a topical
// vocabulary (curated to mirror the lesson corpus themes) and any slug tokens
// hit by that expansion count double. Pure lexical overlap between raw error
// text and slugs is too weak ("verify" never appears in an ENOENT message);
// the expansion is the semantic bridge. Threshold: score ≥ 4 with ≥1 strong
// (signature-backed) hit, i.e. 2 strong, or 1 strong + 2 weak, or 4 weak.
const SIGNATURES = [
  {
    re: /command not found|is not recognized as/i,
    tok: "command-not-found",
    topics: ["command", "install", "exists", "path", "spelling", "bin"],
  },
  {
    re: /ENOENT|no such file or directory/i,
    tok: "no-such-file",
    topics: ["path", "exists", "missing", "file", "check", "read", "import", "require", "open"],
  },
  {
    re: /EACCES|permission denied/i,
    tok: "permission-denied",
    topics: ["permission", "chmod", "sudo", "ownership", "access", "write"],
  },
  {
    re: /EADDRINUSE|port \d+ is? (already )?in use|address already in use/i,
    tok: "port-in-use",
    topics: ["port", "socket", "bind", "listen", "address", "kill", "orphan", "stale"],
  },
  {
    re: /ModuleNotFoundError|Cannot find module/i,
    tok: "module-not-found",
    topics: [
      "module",
      "import",
      "require",
      "dependency",
      "install",
      "package",
      // [DNA-T1b] the real Hugo row was a RELATIVE resolution miss, not a torn
      // dependency: without these tokens that lesson could never win.
      "script",
      "relative",
      "resolve",
      "cwd",
      "dir",
    ],
  },
  {
    re: /SyntaxError|Unexpected token/i,
    tok: "syntax-error",
    topics: ["syntax", "quote", "parse", "escape", "heredoc", "newline", "token"],
  },
  {
    re: /merge conflict|CONFLICT \(content\)/i,
    tok: "merge-conflict",
    topics: ["merge", "conflict", "rebase", "branch", "resolve", "upstream", "clean", "base"],
  },
  {
    re: /detected race|race condition/i,
    tok: "race-condition",
    topics: ["race", "atomic", "lock", "concurrent", "write", "serial", "sequential"],
  },
  // [DNA-T2 2026-11-03] SPLIT (false-positive class, measured on Mac HQ):
  // `timeout` used to carry the shell-shaped topics background/nohup/long/…
  // as STRONG tokens unconditionally, so EVERY timeout-shaped failure — a
  // web_click selector timeout, a curl/http timeout, an npm test timeout —
  // won "long-shell-ops-background-nohup-avoid-timeout". The pointer told the
  // agent to go read an irrelevant shell lesson (wasted steps + tokens).
  // Fix: the timeout signature now contributes ONLY its own token; the
  // background vocabulary is gated behind a signature that requires the text
  // or command to actually mention a background/detached run.
  { re: /timed? ?out|ETIMEDOUT/i, tok: "timeout", topics: ["timeout"] },
  {
    re: /\bnohup\b|\bbackground\b|\bdisown\b|\bdaemon(?:ize)?\b|&\s*$/i,
    tok: "background-run",
    topics: ["background", "nohup", "long", "async", "batch", "wait", "slow"],
  },
  {
    re: /corrupt/i,
    tok: "corruption",
    topics: ["corrupt", "atomic", "verify", "write", "integrity", "disk", "rebuild"],
  },
  {
    re: /EPIPE|broken pipe/i,
    tok: "broken-pipe",
    topics: ["pipe", "stdin", "downstream", "consumer", "early", "exit"],
  },
  // [DNA-T1b 2026-11-02] font-rendering class (fleet: reportlab `Undefined
  // font: yoyuniI` killed 100% of PDF generation on every Mac). Maps to both
  // the CJK-tofu lesson and the font-face-registration lesson.
  {
    re: /undefined font|ttf|otf|glyph|font family|font cache/i,
    tok: "font-render",
    topics: ["font", "pdf", "face", "registration", "glyph", "tofu", "cjk", "unicode"],
  },
  // [P0-IMAGE-RATIO 2026-11-03] Any image pipeline that FAILS (PIL/ffmpeg/
  // ImageMagick/canvas) sits one step from the silent failure Boss keeps
  // hitting across agents: a resize/composite that distorts aspect ratio.
  // The pointer costs one line and lands exactly when an image op is in hand.
  {
    // Covers both the CLI/library layer (PIL, ffmpeg, ImageMagick, canvas) AND
    // the tool-name layer (generate_image / edit_image) because recallOnFailure
    // passes `trigger + " " + tool` as the command text. Image file extensions
    // are included for the same reason: an error naming a .png IS an image op.
    re: /\bPIL\b|Pillow|ImageMagick|\bmagick\b|\bffmpeg\b|\bscale=\d|\bresize\b|thumbnail|drawImage|img\.save|Image\.open|generate_image|edit_image|aspect[\s_-]?ratio|\.png\b|\.jpe?g\b|\.webp\b|\.gif\b|\.svg\b/i,
    tok: "image-op",
    topics: ["image", "aspect", "ratio", "resize", "distort", "thumbnail", "photo", "picture", "graphic"],
  },
];

let _idx = null; // [{slug, toks:Set}]
let _df = null; // token -> number of lessons whose slug carries it

const RARE_DF = 3; // a token in ≤3 slugs is specific — but one alone must NOT
// be enough to fire (threshold stays above it): rare=3, threshold=4.
const UNCOMMON_DF = 10;

function _tokensOfSlug(slug) {
  return slug
    .replace(/\.md$/, "")
    .replace(/^\d{4}-\d{2}-\d{2}-/, "")
    .split(/[-_]/)
    .filter((t) => t.length >= 3 && !STOP.has(t));
}

function _ensureIndex(dnaDir) {
  if (_idx) return _idx;
  _idx = [];
  _df = new Map();
  try {
    const m = JSON.parse(fs.readFileSync(path.join(dnaDir, "manifest.json"), "utf8"));
    for (const e of m.entries || []) {
      const toks = new Set(_tokensOfSlug(e.out));
      // [TIER-AWARE 2026-12-05] carry the entry's tier so equal-score matches
      // prefer shape-perfect lessons (A) over shape-debt ones (B) — the hint
      // points the model at a lesson it can reliably follow.
      _idx.push({ slug: e.out.replace(/\.md$/, ""), toks, tier: e.tier === "B" ? "B" : "A" });
      for (const t of toks) _df.set(t, (_df.get(t) || 0) + 1);
    }
  } catch (err) {
    // A pack that fails to load silently disables every recall hint — that is
    // an observability hole, not a recoverable detail. Warn (never throw).
    logger.warn("[DNA] manifest unreadable at " + dnaDir + " — recall disabled: " + (err && err.message));
    _idx = [];
  }
  return _idx;
}

// test hook
function _resetIndex() {
  _idx = null;
  _df = null;
}

/** specificity weight of a slug token: rare tokens are the real signal */
function _dfWeight(tok) {
  if (!_df) return 1;
  const n = _df.get(tok) || 0;
  if (n <= RARE_DF) return 3; // specific, but needs a second signal to fire
  if (n <= UNCOMMON_DF) return 2;
  return 1;
}

function _textWords(s) {
  const out = new Set();
  for (const w of String(s || "")
    .toLowerCase()
    .split(/[^a-z0-9_]+/)) {
    if (w.length >= 3) out.add(w);
  }
  return out;
}

function _cmdTokens(cmd) {
  const toks = new Set();
  const words = String(cmd || "")
    .replace(/["']/g, " ")
    .split(/[^A-Za-z0-9._-]+/)
    .filter((w) => w.length >= 3 && !/^\d+$/.test(w));
  for (const w of words) {
    toks.add(w.toLowerCase());
    // command names themselves are strong: grep, sed, curl, git…
    const base = w.split("/").pop();
    if (base.length >= 3) toks.add(base.toLowerCase());
  }
  return toks;
}

/**
 * @param {string} cmd   the failed command
 * @param {string} out   failure text (error + stderr, or output)
 * @param {object} opts  { dnaDir } — resolved pack dir
 * @returns {string|null} one pointer line, or null
 */
function dnaRecallHint(cmd, out, opts) {
  let dnaDir = opts && opts.dnaDir;
  if (!dnaDir) {
    try {
      dnaDir = require("../dna-loader.js").resolveDnaDir();
    } catch (err) {
      logger.debug("[DNA] resolveDnaDir unavailable: " + (err && err.message));
      dnaDir = null;
    }
  }
  if (!dnaDir) return null;
  const idx = _ensureIndex(dnaDir);
  if (!idx.length) return null;

  const text = (String(out || "") + "\n" + String(cmd || "")).toLowerCase();
  // [DNA-T1b] WHOLE-WORD matching, not substring: `text.includes("some")`
  // matched the word "something" and fired an unrelated lesson on a generic
  // warning (measured). Word sets kill that class of false positive.
  const textWords = _textWords(text);
  const cmdToks = _cmdTokens(cmd);

  // signature expansion: strong (double-weight) topical vocabulary
  const strongToks = new Set();
  let sigFired = false;
  for (const s of SIGNATURES) {
    if (s.re.test(text)) {
      sigFired = true;
      strongToks.add(s.tok);
      for (const t of s.topics) strongToks.add(t);
    }
  }
  // [DNA-T1b 2026-11-02] Shape-gated signature: "Exit code 1 with no stderr"
  // alone is too broad (any failure with suppressed stderr), but combined with
  // a `&&` chain that has a silencer it is exactly the empty-amp-chain class
  // (fleet: same lock probe retried 8× / 7.5 h). The absence IS the answer.
  const _c = String(cmd || "");
  if (/Exit code 1 with no stderr|No output/i.test(text) && _c.includes("&&") && /2>\s*\/?dev\/null|-q\b/.test(_c)) {
    sigFired = true;
    strongToks.add("empty");
    strongToks.add("chain");
    strongToks.add("probe");
    strongToks.add("amp");
  }

  let best = null;
  let bestScore = 0;
  let bestStrong = 0;
  for (const e of idx) {
    let score = 0;
    let strong = 0;
    for (const t of e.toks) {
      const dfw = _dfWeight(t);
      if (strongToks.has(t)) {
        score += Math.max(2, dfw);
        strong += 1;
      } else if (cmdToks.has(t) || textWords.has(t)) {
        score += dfw;
      }
    }
    // [main-red fix 2026-12-05] r217: ties must not let a weak-only lesson
    // displace a strong-match lesson at the SAME score. Corpus rebuilds
    // (#4931: 600->502) shift df weights and re-order manifest entries, so
    // first-seen order is not evidence. Prefer: higher score, then more
    // signature-backed hits, then earlier manifest index.
    if (score > bestScore || (score === bestScore && strong > bestStrong)) {
      bestScore = score;
      best = e;
      bestStrong = strong;
    } else if (
      score === bestScore &&
      best &&
      // [main-red guard 2026-12-05] tier may only break a tie between lessons with
      // the SAME number of signature-backed hits. A weak-only tier-A lesson must
      // never displace a strong tier-B one: it would overwrite bestStrong with 0,
      // and the threshold below then turns the whole recall off for this failure.
      strong === bestStrong &&
      (e.tier || "A") < (best.tier || "A")
    ) {
      // [TIER-AWARE 2026-12-05] Equal-score tie: shape-perfect (A) beats
      // shape-debt (B) — "A" < "B" lexically. Only applies on ties, so
      // a strictly higher-scoring tier-B lesson still wins on merit.
      best = e;
      bestStrong = strong;
    }
  }

  // threshold: ≥4 points AND at least one signature-backed hit when a
  // signature fired (no signature → need 4 pure lexical/context points,
  // which in practice means the cmd itself names the topic).
  if (!best) return null;
  if (sigFired && bestStrong === 0) return null;
  if (bestScore < 4) return null;

  try {
    bumpDnaStat(best.slug, "triggered");
  } catch (err) {
    logger.debug("[DNA] triggered-stat write failed: " + (err && err.message));
  }

  return (
    `[DNA recall] A curated lesson matches this failure: ${best.slug} ` + `-> read_file("${best.slug} dna lesson")`
  );
}

// ── Telemetry (Phase B seed) ───────────────────────────────────────────────
function bumpDnaStat(slug, field) {
  const dataDir = process.env.YOY_DATA_DIR;
  if (!dataDir) return; // no data dir (tests) → skip silently
  const f = getPath("dnaStats", dataDir);
  let stats = {};
  try {
    stats = JSON.parse(fs.readFileSync(f, "utf8"));
  } catch (err) {
    if (err && err.code !== "ENOENT") {
      logger.debug("[DNA] stats file unreadable, starting fresh: " + err.message);
    }
    stats = {};
  }
  stats[slug] = stats[slug] || {};
  stats[slug][field] = (stats[slug][field] || 0) + 1;
  stats[slug].last = new Date().toISOString();
  try {
    fs.mkdirSync(dataDir, { recursive: true });
    fs.writeFileSync(f, JSON.stringify(stats, null, 2));
  } catch (err) {
    logger.debug("[DNA] stats write failed: " + (err && err.message));
  }
}

/** Generic failure-recall entry for ANY tool (desktop/browser/mcp), not just shell.
 * Zero-cost when nothing matches; never throws into the caller's error path.
 * Integration from any tool catch block:
 *   const { recallOnFailure } = require("./shell-preflight/dna-recall");
 *   const hint = recallOnFailure({ tool: "web_click", text: String(err), trigger: "tool_failure" });
 */
function recallOnFailure(context) {
  const ctx = context || {};
  const tool = ctx.tool || "tool";
  const trigger = ctx.trigger || "tool_failure";
  const text = ctx.text || "";
  if (!text) return null;
  try {
    return dnaRecallHint(trigger + " " + tool, text, ctx.opts);
  } catch (_e) {
    return null;
  }
}

module.exports = { recallOnFailure, dnaRecallHint, bumpDnaStat, _resetIndex, _tokensOfSlug, _dfWeight };
