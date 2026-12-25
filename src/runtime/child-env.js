/**
 * YOY Child Shell Environment — cross-platform PATH augmentation + heredoc pre-flight
 * ─────────────────────────────────────────────────────────────────────────────
 * ROOT-CAUSE FIX (2026-09-27): Electron GUI apps on macOS launch with
 * PATH=/usr/bin:/bin:/usr/sbin:/sbin. Homebrew-installed node / npx / python /
 * ffmpeg are INVISIBLE to every child shell, so `node -e`, `npx vitest` etc.
 * fail with "command not found" even though the binaries exist. Agents then
 * hand-bypass with absolute paths (/opt/homebrew/bin/node) — a per-session
 * workaround, not a fix. This module is the fix.
 *
 * getChildEnv() → full child env ({...process.env, PATH: augmented}) safe to
 * pass to exec/execSync/spawn opts.env. ADDITIVE ONLY: existing PATH entries
 * keep their order; candidates are prepended only if missing. Windows returns
 * an unchanged env copy (Program Files paths are already in PATH).
 *
 * bashSyntaxCheck(command) → cheap `bash -n` pre-flight for heredoc-bearing
 * commands. Heredocs + nested template literals are the #1 source of cryptic
 * shell SyntaxErrors (quote collision class — caused a 10-day misdiagnosis
 * loop). Fails FAST with the real bash error + actionable hint instead of
 * executing mangled garbage. Guard never blocks on its own failure.
 *
 * Usage:
 *   const { getChildEnv, bashSyntaxCheck } = require("./runtime/child-env");
 *   exec(cmd, { env: getChildEnv(), ... });
 */

const path = require("path");
const { scanQuotes, backslashQuoteTrap, lineCol } = require("./loop-engine/shell-preflight/quote-balance");
const { inlinePayloadDiagnosis } = require("./loop-engine/shell-preflight/inline-payload");

const _CACHE = new Map(); // "platform|agent" → env snapshot (PATH never changes at runtime)

/**
 * Git identity for an agent's child shells.
 *
 * WHY (2026-11-19): every agent on a host shares ONE clone, so `git commit` used that clone's user.name and the
 * history could not say who did what. Measured on main over 24h: 272 of ~350 commits were authored
 * the shared global git identity (inherited from a global config), 17 were a generic machine name,
 * and Fay appeared under four different names. With attribution broken, per-agent effectiveness is unmeasurable and
 * the only remaining signal is each agent's self-reported ticket rows.
 *
 * Deriving the identity from the agent's own name (YOY_AGENT_NAME, already set per instance) makes every commit
 * attributable regardless of the shared clone's git config. An explicitly configured GIT_AUTHOR_* still wins —
 * this only fills what is missing.
 */
/**
 * Which agent is this process? YOY_AGENT_NAME is the intended variable, but measured 2026-11-19 it is NOT set by any
 * launchd plist on the Mac fleet — the plists carry only PATH and YOY_BUILD_CONFIG. So an attribution fix that reads
 * YOY_AGENT_NAME alone does nothing in production, which is exactly what happened: commits kept arriving as
 * the shared global git identity after the fix was deployed.
 *
 * YOY_BUILD_CONFIG is set per instance by every launcher (./build-configs/yoy-brian.config.json,
 * ..\yoy-grace-win.config.json, …), so it is the reliable source. Falls back to YOY_AGENT_NAME for hosts that set it,
 * and to empty (no identity injected) when neither exists — a human clone must stay untouched.
 */
function resolveAgentName(env) {
  const source = env || process.env;
  const direct = String(source.YOY_AGENT_NAME || "").trim();
  if (direct && direct !== "YOY") return direct;
  const cfg = String(source.YOY_BUILD_CONFIG || "").replace(/\\/g, "/");
  const m = /yoy-([a-z0-9]+)(?:-win)?\.config\.json$/i.exec(cfg);
  if (m) return m[1].charAt(0).toUpperCase() + m[1].slice(1);
  return "";
}

function agentGitIdentity(agentName, baseEnv) {
  const env = baseEnv || process.env;
  const name = String(agentName || resolveAgentName(env) || "").trim();
  if (!name) return {};
  const slug =
    name
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "") || "agent";
  const email = slug + "@yoy.local";
  const out = {};
  if (!env.GIT_AUTHOR_NAME) out.GIT_AUTHOR_NAME = name;
  if (!env.GIT_AUTHOR_EMAIL) out.GIT_AUTHOR_EMAIL = email;
  if (!env.GIT_COMMITTER_NAME) out.GIT_COMMITTER_NAME = name;
  if (!env.GIT_COMMITTER_EMAIL) out.GIT_COMMITTER_EMAIL = email;
  return out;
}

function _candidates(homedir) {
  return [
    "/opt/homebrew/bin", // macOS Apple Silicon — homebrew (node/npx/python/ffmpeg)
    "/opt/homebrew/sbin",
    "/usr/local/bin", // macOS Intel homebrew / manual installs
    "/usr/local/sbin",
    path.join(homedir, ".local/bin"), // pip --user / pipx (Linux + macOS)
    "/snap/bin", // Linux snap
    "/usr/local/go/bin", // Go toolchain
  ];
}

/**
 * Augment a PATH string with common binary locations. Additive + deduped.
 * Pure function (testable): pass platform + currentPath explicitly.
 */
function augmentedPATH(currentPath, platform, homedir) {
  if (platform === "win32") return currentPath; // Windows PATH already covers Program Files
  const os = require("os");
  const home = homedir || os.homedir();
  const existing = String(currentPath || "")
    .split(path.delimiter)
    .filter(Boolean);
  const seen = new Set(existing.map((p) => p.toLowerCase()));
  const add = _candidates(home).filter((p) => !seen.has(p.toLowerCase()));
  return [...add, ...existing].join(path.delimiter);
}

/**
 * Full child-process environment with augmented PATH.
 * Cached per platform — env objects are read-only for spawn, safe to reuse.
 */
// [ROOT-CAUSE 2026-12-23] Non-interactive guarantees for EVERY child shell.
// Before this, a pager (`git log`), or an interactive prompt (`git push`, `npm`,
// `ssh`, `read`, `python -c input()`) blocked the pipe until the 120s shell
// timeout fired. Measured: 53 timeouts in 3 days = 106 idle minutes across two
// agents, and every agent hit it again because nothing blocked the SOURCE.
// Set ONCE here — this is the single env every shell_exec spawn goes through
// (shell-exec-engine-family.js passes env: getChildEnv()) — instead of patching
// each caller after the fact.
const NON_INTERACTIVE_ENV = Object.freeze({
  GIT_PAGER: "cat",
  GH_PAGER: "cat",
  PAGER: "cat",
  GIT_TERMINAL_PROMPT: "0",
  CI: "1",
  DEBIAN_FRONTEND: "noninteractive",
  NO_COLOR: "1",
});

function getChildEnv(platform) {
  const p = platform || process.platform;
  const agent = resolveAgentName();
  const key = p + "|" + agent;
  const identity = agentGitIdentity(agent);
  if (p === "win32") {
    if (_CACHE.has(key)) return _CACHE.get(key);
    const env = { ...process.env, ...identity, ...NON_INTERACTIVE_ENV };
    _CACHE.set(key, env);
    return env;
  }
  if (_CACHE.has(key)) return _CACHE.get(key);
  const env = { ...process.env, ...identity, PATH: augmentedPATH(process.env.PATH, p), ...NON_INTERACTIVE_ENV };
  _CACHE.set(key, env);
  return env;
}

/**
 * Pre-flight bash syntax check for heredoc-bearing commands (POSIX only).
 * Returns { ok: true } to pass through; { ok: false, error } to fail fast
 * with the real bash error + a fix hint. NEVER blocks on its own failure.
 */
// [P3-167 2026-11-01 fleet audit] This used to skip the character after EVERY
// backslash, in every context — which is only correct outside quotes and inside
// "…". Inside '…' a backslash is literal, so `\'` CLOSES the string and flips
// every quote after it. The counter therefore scored the most common broken
// shape as balanced and skipped the `bash -n` gate for it.
// Fleet: Brian 2026-11-01T10:00:21Z
//   osascript -e 'tell … front window\'s active tab …'
// 3 raw `'` − 1 “escaped” = even ⇒ no pre-flight ⇒ real bash parse error ⇒ the
// model got “prefer writing the script to a file”, which cannot help.
// Parity is now delegated to the bash-accurate scanner (quote-balance.js).
function _oddUnescapedQuotes(command, q) {
  if (typeof command !== "string") return false;
  return scanQuotes(command).state === q;
}

// ── Which quote does bash actually blame? ──────────────────────────────────
// [P3-78 2026-10-29 fleet audit] bash reports the unmatched character as
//   unexpected EOF while looking for matching `''      <- single quote
//   unexpected EOF while looking for matching `"'      <- double quote
// i.e. bash WRAPS the offending char in a backtick + a trailing quote. The old
// extractor ran /([`"'])/ over the whole stderr, so it always hit bash's own
// leading backtick first and printed "check every ` has a partner" — naming a
// character that was never the problem. Fleet evidence: 16 of 16 guard rows
// across 3 machines (mini2 12, mini1 3, laptop 1) carry that backtick, and in
// every one the real unmatched char was a quote. A hint that names the wrong
// character is worse than no hint: the agent re-reads its backticks, finds them
// fine, and re-sends the same broken one-liner.
const _QUOTE_NAMES = { "'": "single quote (')", '"': 'double quote (")', "`": "backtick (`)" };

function _blamedQuote(err, command) {
  // bash's canonical form — the first char after "matching `", up to the last `'`.
  const m = /looking for matching `([\s\S])'/.exec(err);
  if (m && _QUOTE_NAMES[m[1]]) return m[1];
  // Newer bash: ./file: line 2: unexpected EOF while looking for matching `"'
  const m2 = /unterminated quoted string|unexpected EOF[^\n]*matching ([`'"])/.exec(err || "");
  if (m2 && _QUOTE_NAMES[m2[1]]) return m2[1];
  // Fall back to what the COMMAND is actually short of, not what bash printed.
  if (typeof command === "string") {
    if (_oddUnescapedQuotes(command, '"')) return '"';
    if (_oddUnescapedQuotes(command, "'")) return "'";
    if (_oddUnescapedQuotes(command, "`")) return "`";
  }
  return null;
}

// ── Did the newlines collapse into the two characters `\` + `n`? ────────────
// [P3-153 2026-11-01 fleet audit] HugoDay 2026-10-31T23:15:52Z sent
//   python3 - <<'EOF'\nimport json,time\nlock=json.load(open('…'))\n…\nEOF
// as ONE line: every intended line break arrived as a literal backslash + n. bash
// therefore read `<<'EOF'` followed by the word `EOFnimport`, never opened a body,
// and parsed the Python as shell — dying at `(` in `json.load(open(...))`. The
// guard repeated bash's blame on `(`, the model "fixed" the paren, and 8 seconds
// later re-sent a 33 KB command mangled with `\\\\"` escapes: one white turn, one
// wasted turn. A heredoc that never got a body is decidable from the bytes, so
// the guard states it instead of letting bash's offset point at Python.
function _escapedNewlineCollapse(command) {
  if (typeof command !== "string" || !command) return false;
  if (command.includes("\n")) return false; // real line breaks present
  if (!/<<-?\s*['"]?[A-Za-z_]/.test(command)) return false; // no heredoc opened
  return command.includes("\\n"); // literal backslash + n in the payload
}

// [P3-10 2026-10-27 fleet audit] Cheap pre-filters decide whether the $ bash -n
// spawn is worth it. Fleet had 7×/6h "shell_exec | syntax" — e.g.
// /bin/bash: -c: line 0: unexpected EOF while looking for matching `"` —
// and the old guard only fired for heredocs, so plain one-liners with a
// stray quote still executed as garbage and burned the turn.
function _needsBashCheck(command) {
  return (
    command.includes("<<") ||
    _oddUnescapedQuotes(command, '"') ||
    _oddUnescapedQuotes(command, "'") ||
    // [P3-167] backticks are the third pairing bash refuses at parse time; the
    // counter is bash-accurate now, so this costs a spawn only when it is real.
    _oddUnescapedQuotes(command, "`")
  );
}

// Single owner of the $ bash -n spawn: temp copy, parse, cleanup. Returns
// { failed, err } — failed=false ALSO on the guard's own failure, so the
// caller pass-through { ok: true } semantics never change.
function _runBashN(command) {
  const fs = require("fs");
  const os = require("os");
  const { spawnSync } = require("child_process");
  const tmp = path.join(os.tmpdir(), "yoy-bashn-" + process.pid + "-" + Date.now() + ".sh");
  try {
    fs.writeFileSync(tmp, command, "utf8");
    const r = spawnSync("/bin/bash", ["-n", tmp], { timeout: 3000, encoding: "utf8" });
    if (r.status !== 0) {
      const raw = String(r.stderr || "bash -n reported a syntax error").trim();
      // bash names the temp copy we wrote; the model never created that path and
      // cannot read it (it is unlinked in finally). Say whose lines it counted.
      const err = tmp ? raw.split(tmp).join("<copy of your command>") : raw;
      return { failed: true, err };
    }
    return { failed: false, err: null };
  } catch (e) {
    return { failed: false, err: null }; // guard must never block execution on its own failure
  } finally {
    try {
      fs.unlinkSync(tmp);
    } catch (_) {
      /* best effort */
    }
  }
}

// [P3-167] A `\'` inside '…' is the trap that produced this row: name it
// with its measured line:column, because “count the quotes” is exactly
// what the caller already did (and got wrong).
function _quoteCauseFix(_q, command, _nested) {
  const _trap = _q === "'" ? backslashQuoteTrap(command) : null;
  const _at = _trap ? lineCol(command, _trap.index) : null;
  const _cause =
    (_trap
      ? "CAUSE FOUND — the unpaired " +
        _QUOTE_NAMES[_q] +
        " is a `\\'` INSIDE a single-quoted string: line " +
        (_at ? _at.line : 1) +
        ", column " +
        (_at ? _at.col : 1) +
        " (`" +
        _trap.snippet +
        "`). bash treats a backslash as a LITERAL character inside '…', so that apostrophe ENDED the string and every quote after it flipped. "
      : "CAUSE FOUND — a quote that was never closed: an odd number of " +
        _QUOTE_NAMES[_q] +
        " characters — that is the one bash could not pair. ") +
    (_nested
      ? "NESTED QUOTES: this command nests quotes across ssh/wsl/bash -lc, so fixing one layer still leaves the other unbalanced. Do not nest: put the inner payload in a file on the target host and run that file.\n"
      : _trap
        ? "Close and re-open the string (`'window'\\''s'`), or make the outer string double-quoted and escape the inner \\\".\n"
        : "Quotes inside the payload must be escaped (\\\") or the whole command wrapped in '…'.\n");
  const _fix = _nested
    ? "FIX: un-nest (see above). Re-sending the same bytes cannot work."
    : "FIX: pair or escape THAT quote and re-send once. Writing these same bytes to a file will NOT help — " +
      "the guard already ran `bash -n` on a byte-identical copy and got this exact error.";
  return { cause: _cause, fix: _fix };
}

// [P3-153] Cause-specific, strongest-provable first. The old tail told every
// caller to "write the script with save_file and execute that file", which is
// impossible advice for the dominant cause: an unpaired quote rejects the
// file byte-for-byte identically — this guard already ran that check on a
// copy. Fleet: 9 of 18 guard rows carried "unbalanced quote/heredoc — prefer
// writing the script to a file", and 6 carried a false `;`/heredoc shape
// claim, on commands that never reached a shell at all.
function _diagnose(command, err) {
  const _q = /matching|unexpected EOF|unterminated/i.test(err) ? _blamedQuote(err, command) : null;
  const _collapsed = _escapedNewlineCollapse(command);
  const _lineCount = typeof command === "string" ? command.split("\n").length : 1;
  const _nested =
    typeof command === "string" &&
    command.includes("'") &&
    command.includes('"') &&
    /(^|[\s;|&(])(ssh|wsl|bash\s+-lc|sh\s+-c)\b/.test(command);
  let _cause;
  let _fix;
  if (_collapsed) {
    _cause =
      "CAUSE FOUND — this command is ONE line (" +
      String(command).length +
      " bytes): the newlines never arrived as line breaks, they arrived as the two characters backslash + n. " +
      "So `<<'…'` was followed by the word `…nimport` instead of a body, no heredoc opened, and your Python was parsed as shell — " +
      "that is why bash blames a parenthesis inside the script.\n";
    _fix =
      "FIX: do not repair the parenthesis. Send real line breaks (a genuinely multi-line command), or the shape that cannot collapse — " +
      "write the script with save_file and run that file (`python3 /path/script.py`).";
  } else if (_q) {
    const _d = _quoteCauseFix(_q, command, _nested);
    _cause = _d.cause;
    _fix = _d.fix;
  } else if (_lineCount > 1 && /unexpected end of file|unexpected EOF/i.test(err)) {
    _cause =
      "No unmatched quote to blame: bash ran out of input after " +
      _lineCount +
      " lines (an unclosed heredoc body, `do`/`done`, or `if`/`fi`).\n";
    _fix =
      "FIX: for anything past a couple of lines write it with save_file and run the file (`bash /path/script.sh`) — an inline heredoc body is the most brittle shape here.";
  } else {
    // [P3-204 2026-11-02] The generic tail was the one lie left in this
    // guard: it asserts a misplaced token on the line bash blamed, but that
    // line is often a line of the caller's OWN script — bash only saw it
    // because the string holding the script closed earlier than intended.
    // When the bytes prove one of those two shapes, name it (and name the
    // line as downstream noise); otherwise keep the generic tail but stop
    // pretending the blamed line must contain the defect.
    const _payload = inlinePayloadDiagnosis(command, err);
    if (_payload) {
      _cause = _payload.cause;
      _fix = _payload.fix;
    } else {
      _cause = "";
      _fix =
        "FIX: one token in that line is in the wrong place (a quote, paren, redirect or operator). Fix THAT offset; re-sending the same line cannot work. " +
        "If that line is text from a script you meant to pass inline (`-c`/`-e`), the string holding the script closed EARLIER than you think — check the quote that opens it before editing this line.";
    }
  }
  return { cause: _cause, fix: _fix };
}

// Single owner of the guard's rejection envelope — the fixed prefix every
// cause-specific diagnosis is wrapped in.
function _guardErrorEnvelope(err, _cause, _fix) {
  return {
    ok: false,
    error:
      "SHELL SYNTAX GUARD: NOTHING RAN — `/bin/bash -n` rejected this command at parse time, so none of it executed and no step of it needs re-running.\n" +
      "bash -n says: " +
      err.substring(0, 300) +
      "\n`line N` numbers the lines of the command you sent (1-based); `<copy of your command>` is the guard's " +
      "temporary byte-identical copy of it, already deleted — there is nothing to read at that path.\n" +
      _cause +
      _fix +
      "\nNEXT STEP: do NOT re-send the same command — it will be refused again for the same byte offset. " +
      "Fix the offset named above, or (for anything past a couple of lines) write the script with " +
      "save_file and run `bash /abs/path/script.sh` — a file is not re-parsed as an inline payload.",
  };
}

function bashSyntaxCheck(command) {
  if (process.platform === "win32") return { ok: true };
  if (typeof command !== "string" || !command) return { ok: true };
  if (!_needsBashCheck(command)) return { ok: true };
  if (command.length > 500_000) return { ok: true }; // refuse to parse absurd payloads
  const r = _runBashN(command);
  if (!r.failed) return { ok: true };
  const { cause, fix } = _diagnose(command, r.err);
  return _guardErrorEnvelope(r.err, cause, fix);
}

module.exports = { getChildEnv, bashSyntaxCheck, agentGitIdentity, resolveAgentName };
