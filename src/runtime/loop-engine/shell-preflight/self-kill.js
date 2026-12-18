/**
 * shell-preflight/self-kill.js — "does this command kill Electron?" must be a
 * question about STATEMENTS, not about substrings.
 *
 * [P3-163 2026-11-01] The self-kill guard was four unanchored regexes
 * (`/pkill.*electron/i`, `/kill.*electron/i`, `/killall.*electron/i`,
 * `/taskkill.*electron/i`) tested against the RAW command text. Any command that
 * merely *mentions* a kill and later *mentions* Electron is refused, even when
 * the words live inside a quoted argument that no shell will ever execute.
 *
 * Fleet evidence (6 h window, 2026-11-01T01:13–07:13Z, 116 failures):
 *
 *   04:41:43Z Brian `cd … && git push -u origin ops/keepalive-v22-… | tail -3
 *                    && gh pr create --head … --title "…" --body "…"`
 *             → "🛡️ SELF-KILL BLOCKED: … this would terminate the app."
 *   04:42:22Z Brian the same `gh pr create` alone  → SELF-KILL BLOCKED again
 *   06:05:31Z Brian `log show --last 5h --predicate 'eventMessage CONTAINS[c]
 *                    "killed" …' | grep -iE "electron|yoy|jetsam" | tail -15;
 *                    … memory_pressure | tail -3; vm_stat | head -4`
 *             → SELF-KILL BLOCKED
 *
 * Two of those three are pure READ-ONLY diagnostics and one is a `git push`
 * whose PR body happened to describe the keep-alive kill logic. Nothing in any
 * of them could terminate a process: `git`, `tail`, `gh`, `log`, `grep`,
 * `vm_stat` are not killers. The model was told "this would terminate the app —
 * to restart, ask the user to restart YOY manually", which is false twice over,
 * and lost three turns.
 *
 * Contract (improve-only — the guard is never made WIDER):
 *   • the old four regexes still decide WHETHER to look (anyElectronKill); this
 *     module only decides whether the match is real
 *   • a match is real only when some statement's COMMAND WORD is a killer
 *     (`pkill`, `killall`, `kill`, `taskkill`, …) — prefixes such as `sudo`,
 *     `timeout 5`, `xargs`, `nice -n 5` are skipped, so `sudo pkill -f Electron`
 *     and `… | xargs killall Electron` still block
 *   • a shell/interpreter wrapper (`bash -c …`, `osascript -e …`, `python -c …`,
 *     `eval …`) still blocks on the raw text, because the payload is code we
 *     cannot see through — this is the conservative half of the contract
 *   • everything else is inert text: quoted predicates, commit/PR bodies, echo
 *     banners, grep patterns, comments
 *   • pure, zero dependencies, never throws; a parse it cannot complete falls
 *     back to "block" (the pre-existing behaviour)
 *
 * Wiring: shell-run-command.js `_runCommand`, replacing the bare regex loop.
 */

const _KILLER_WORDS = new Set([
  "pkill",
  "killall",
  "killall5",
  "kill",
  "taskkill",
  "skill",
  "fuser", // `fuser -k` kills whatever holds a file/socket
]);

// Interpreters: their arguments ARE code, so the payload cannot be classified
// by command word. Conservative — always blocked when the raw text matches.
const _WRAPPER_WORDS = new Set([
  "bash",
  "sh",
  "zsh",
  "dash",
  "ksh",
  "fish",
  "osascript",
  "python",
  "python2",
  "python3",
  "node",
  "deno",
  "bun",
  "perl",
  "ruby",
  "php",
  "eval",
  "source",
]);

// Wrapper-ish prefixes that run the NEXT word as a command. Skipped so the real
// command word is found after them.
const _PREFIX_WORDS = new Set([
  "sudo",
  "doas",
  "command",
  "builtin",
  "env",
  "nohup",
  "time",
  "nice",
  "ionice",
  "stdbuf",
  "xargs",
  "caffeinate",
  "arch",
  "timeout",
  "gtimeout",
  "exec",
]);

// Prefixes whose first bare argument is a value, not a command
// (`timeout 30 pkill …`, `nice 5 pkill …`).
const _NUMERIC_PREFIX_ARGS = new Set(["timeout", "gtimeout", "nice", "ionice"]);

// Single-letter flags that carry a value: `sudo -u root pkill …`,
// `xargs -n 1 killall …` — skip the value so the real command word is next.
const _VALUE_FLAGS = new Set(["-u", "-g", "-n", "-p", "-s", "-i", "-I", "-d", "-e", "-L"]);

// ── statement scanner ────────────────────────────────────────────────────────
// Single-owner decomposition of the old 50-line loop (sonarjs CC 36 > 30 at
// this function): the scan state lives in one object, each folding rule owns
// exactly one helper, and _statements owns only the cursor loop plus the
// final trim/filter. Behaviour is verbatim-identical.

/** True when an UNQUOTED character ends the current statement. */
function _isUnquotedBreak(ch) {
  return ch === "\n" || ch === ";" || ch === "&" || ch === "|";
}

/**
 * Fold one QUOTED character into the scan. Owns escape handling inside double
 * quotes and quote closing. Returns the next cursor (i+2 when an escaped pair
 * was consumed).
 */
function _foldQuotedChar(st, src, i) {
  const ch = src[i];
  st.cur += ch;
  if (ch === "\\" && st.quote === '"' && i + 1 < src.length) {
    st.cur += src[i + 1];
    return i + 2;
  }
  if (ch === st.quote) st.quote = null;
  return i + 1;
}

/**
 * Fold one UNQUOTED character into the scan. Owns backslash consumption,
 * quote opening, `$( … )`/backquote depth tracking and statement breaks
 * (including the second char of `&&`/`||`). Returns the next cursor.
 */
function _foldUnquotedChar(st, src, i) {
  const ch = src[i];
  if (ch === "\\" && i + 1 < src.length) {
    st.cur += ch + src[i + 1];
    return i + 2;
  }
  if (ch === '"' || ch === "'") {
    st.quote = ch;
    st.cur += ch;
    return i + 1;
  }
  if (ch === "$" && src[i + 1] === "(") {
    st.depth++;
    st.cur += "$(";
    return i + 2;
  }
  if (st.depth > 0 && (ch === "(" || ch === ")")) {
    st.depth += ch === "(" ? 1 : -1;
    st.cur += ch;
    return i + 1;
  }
  if (ch === "`") {
    st.depth = st.depth > 0 ? st.depth - 1 : st.depth + 1;
    st.cur += ch;
    return i + 1;
  }
  if (st.depth === 0 && _isUnquotedBreak(ch)) {
    st.out.push(st.cur);
    st.cur = "";
    // swallow the second char of && and ||
    if ((ch === "&" || ch === "|") && src[i + 1] === ch) return i + 2;
    return i + 1;
  }
  st.cur += ch;
  return i + 1;
}

/** Split a command on unquoted `; && || | &` and newlines. */
function _statements(cmd) {
  const st = { src: String(cmd || ""), out: [], cur: "", quote: null, depth: 0 };
  for (let i = 0; i < st.src.length; ) {
    i = st.quote ? _foldQuotedChar(st, st.src, i) : _foldUnquotedChar(st, st.src, i);
  }
  st.out.push(st.cur);
  return st.out.map((s) => s.trim()).filter((s) => s.length > 0);
}

/** Split one statement into whitespace-separated tokens, keeping quoting. */
function _tokens(stmt) {
  const out = [];
  let cur = "";
  let quote = null;
  let started = false;
  const src = String(stmt || "");
  for (let i = 0; i < src.length; i++) {
    const ch = src[i];
    if (quote) {
      if (ch === "\\" && quote === '"' && i + 1 < src.length) {
        cur += src[++i];
        continue;
      }
      if (ch === quote) {
        quote = null;
        continue;
      }
      cur += ch;
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
      started = true;
      continue;
    }
    if (/\s/.test(ch)) {
      if (started) {
        out.push(cur);
        cur = "";
        started = false;
      }
      continue;
    }
    cur += ch;
    started = true;
  }
  if (started) out.push(cur);
  return out;
}

/** Basename, lowercased, for command-word comparison. */
function _word(tok) {
  const s = String(tok || "").trim();
  if (!s) return "";
  const base =
    s
      .split("/")
      .filter((p) => p.length > 0)
      .pop() || s;
  return base.toLowerCase();
}

/**
 * The command word of one statement, with env assignments and wrapper prefixes
 * (`sudo`, `timeout 30`, `xargs`, …) skipped.
 *
 * @param {string} stmt one statement
 * @returns {string} lowercased command word ("" when the statement is empty)
 */
function commandWordOf(stmt) {
  const toks = _tokens(stmt);
  let i = 0;
  while (i < toks.length) {
    const t = toks[i];
    if (/^[A-Za-z_][A-Za-z0-9_]*=/.test(t)) {
      i++;
      continue;
    }
    const w = _word(t);
    if (!_PREFIX_WORDS.has(w)) return w;
    // Consume the prefix plus its own flags/values, then judge the next word.
    i++;
    if (_NUMERIC_PREFIX_ARGS.has(w)) {
      if (i < toks.length && /^-?\d+$/.test(toks[i])) i++;
    }
    while (i < toks.length && /^-/.test(toks[i])) {
      const flag = toks[i];
      i++;
      if (_VALUE_FLAGS.has(flag) && i < toks.length) i++;
      else if (!_VALUE_FLAGS.has(flag) && i < toks.length && /^-?\d+$/.test(toks[i])) {
        // `xargs -n 1`, `nice -n 5`: numeric value after a short flag
        if (/-[a-zA-Z]$/.test(flag)) i++;
      }
    }
  }
  return "";
}

/**
 * [Grace self-kill 2026-11-29] `numericKillTargets` only reads POSITIVE pids, so
 * a PROCESS-GROUP kill walks straight through every guard:
 *
 *   Grace (mini1, 04:50Z) ran `kill -TERM -68006 2>/dev/null; kill -TERM 67370`
 *   while cleaning up a 300 s shell timeout. The negative operand signals the
 *   whole process group — and a shell child shares the app's group (the exec
 *   path never sets `detached`), so the GPU process died (exit_code=15) and the
 *   Electron main went with it. launchd restarted her; the turn's work was lost.
 *
 * Group/whole-session kills are never a legitimate cleanup for an agent: the
 * blast radius includes the app that is running the turn. Refuse them and tell
 * the model the safe shape (kill explicit positive PIDs, one at a time).
 *
 * @param {string} command
 * @returns {{verdict:"allow"|"block", token:string, statement:string}}
 */
function classifyGroupKill(command) {
  const inert = { verdict: "allow", token: "", statement: "" };
  // Redirections are stripped BEFORE the statement split: `2>&1` contains an
  // unquoted `&`, which _statements treats as a statement break — so
  // `kill -TERM 2>&1 -68006` used to parse as `kill -TERM 2` plus a fragment,
  // hiding the group operand exactly like the documented 49064 case.
  const cleaned = String(command || "")
    .replace(/\d*>&?\d*/g, " ")
    .replace(/\d*>\s*\S+/g, " ");
  const stmts = _statements(cleaned);
  for (const stmt of stmts) {
    const w = commandWordOf(stmt);
    const isKill = w === "kill" || w === "skill";
    const isPkill = w === "pkill" || w === "killall";
    if (!isKill && !isPkill) continue;
    const toks = _tokens(stmt).slice(1);
    let afterDoubleDash = false;
    for (const t of toks) {
      if (t === "--") {
        afterDoubleDash = true;
        continue;
      }
      // Signals are short (1-2 digits: -9, -15, -64) or names (-TERM). A process
      // GROUP id in practice is 4+ digits, and the unambiguous spellings
      // (`kill -- -N`, `kill 0`, `kill %1`, `-$$`/`-$PPID`) are judged directly.
      const negativeGroupPid = /^-\d{4,}$/.test(t);
      const groupZero = t === "0";
      const jobSpec = /^%\d*$/.test(t);
      const dynamicGroup = /^-\$/.test(t);
      const groupOperand =
        (isKill && (negativeGroupPid || groupZero || jobSpec || dynamicGroup)) ||
        (isKill && afterDoubleDash && /^-?\d+$/.test(t)) ||
        (isPkill && (/^-g$/.test(t) || /^--pgroup\b/.test(t)));
      if (groupOperand) {
        return { verdict: "block", token: t, statement: stmt.slice(0, 120) };
      }
    }
  }
  return inert;
}

/** The old guard's "mentions a kill and mentions Electron" pre-test. */
function anyElectronKill(command) {
  const cmd = String(command || "");
  return (
    /pkill.*electron/i.test(cmd) ||
    /kill.*electron/i.test(cmd) ||
    /killall.*electron/i.test(cmd) ||
    /taskkill.*electron/i.test(cmd)
  );
}

/**
 * Classify a command against the self-kill guard.
 *
 * @param {string} command raw command as the model sent it
 * @returns {{verdict:"allow"|"block", commandWord:string, statement:string}}
 *   `block` when a killer (or a shell wrapper) is the command word of some
 *   statement; `allow` when the Electron/kill words are inert text.
 */
function classifySelfKill(command) {
  const inert = { verdict: "allow", commandWord: "", statement: "" };
  if (!anyElectronKill(command)) return inert;

  const stmts = _statements(command);
  for (const stmt of stmts) {
    const w = commandWordOf(stmt);
    if (_KILLER_WORDS.has(w) || _WRAPPER_WORDS.has(w)) {
      return { verdict: "block", commandWord: w, statement: stmt.slice(0, 120) };
    }
  }
  return { verdict: "allow", commandWord: "", statement: "" };
}

/**
 * Numeric PIDs a statement would signal: `kill 123`, `kill -9 123 456`,
 * `kill -TERM 123`. `killall`/`pkill` name processes, not PIDs, so they are
 * excluded here (they are already judged by command word).
 *
 * @param {string} command
 * @returns {number[]} deduped positive integer PIDs
 */
function numericKillTargets(command) {
  const pids = new Set();
  for (const stmt of _statements(command)) {
    const w = commandWordOf(stmt);
    if (w !== "kill" && w !== "skill") continue;
    // read the argument run: flags, then one or more numbers. Redirections
    // (`2>&1`, `>/dev/null`) sit between the PIDs and the terminator and are
    // stripped first — otherwise the real GraceRoy row (`kill 49064 2>&1`)
    // parses as "no PIDs" and walks straight through, which is the whole bug.
    const cleaned = stmt.replace(/\d*>&?\d*/g, " ").replace(/\d*>\s*\S+/g, " ");
    // SECURITY NOTE (T2-BC wave-23): security/detect-unsafe-regex (safe-regex star-height heuristic)
    // fires here, but this pattern is provably BOUNDED — measured empirically, not asserted: the literal
    // below was extracted verbatim and timed against adversarial shapes at 4k/8k/16k/32k chars, best-of-3.
    // Doubling ratio stayed ~x2 (WORST_LAST_RATIO=2.01), so there is no superlinear blowup.
    // eslint-disable-next-line security/detect-unsafe-regex -- measured linear, see SECURITY NOTE above: `((?:\s+\d+)+)` nests quantifiers, but `\s`/`\d` are disjoint so iterations cannot compete for the same characters; the trailing `\s*` follows a mandatory `\d`, which it cannot consume. Measured x1.85-x1.99 per doubling to 32k adversarial chars (digitRun / flagRun / digitBlob), i.e. linear. Input is one shell statement, already split by the caller.
    const m = cleaned.match(/\b(?:kill|skill)\b((?:\s+-{1,2}[A-Za-z0-9_-]+)*)((?:\s+\d+)+)\s*(?:[;&|]|$)/i);
    if (!m) continue;
    for (const n of m[2].trim().split(/\s+/)) {
      const pid = parseInt(n, 10);
      if (Number.isInteger(pid) && pid > 1) pids.add(pid);
    }
  }
  return [...pids];
}

/** Resolve a PID to {pid, ppid, comm} using ps. Never throws. */
function _defaultResolvePid(pid) {
  try {
    const { execFileSync } = require("child_process");
    const out = execFileSync("ps", ["-p", String(pid), "-o", "ppid=,comm="], {
      encoding: "utf8",
      timeout: 2000,
    }).trim();
    if (!out) return null;
    const idx = out.indexOf(" ");
    const ppid = idx > 0 ? parseInt(out.slice(0, idx), 10) : 0;
    const comm = idx > 0 ? out.slice(idx + 1).trim() : out;
    return { pid, ppid, comm };
  } catch {
    return null;
  }
}

/**
 * [P3-201 2026-11-02] A bare `kill <pid>` was invisible to every guard: the
 * regexes only look for the WORD electron, and a number carries no word.
 *
 * Fleet evidence: GraceRoy (mini1) crash-looped every ~30 min all day. Her log
 * ends with `kill 49064 2>&1` and the crash reports (20:53:46, 21:03:51) show
 * SIGABRT / "abort() called" from an Electron process: the stale Chrome PID she
 * aimed at had been recycled onto her own app, so the turn she was running
 * killed the app running it. launchd restarted her 30 s later and she re-ran the
 * same mission — restarts at 19:21, 19:51, 20:22, 20:53, 21:03, zero completed
 * work in ~24 h.
 *
 * The fix looks at the TARGET, not the text: resolve each PID and refuse when it
 * belongs to this app. Resolution is injected so the classifier stays pure.
 *
 * @param {string} command
 * @param {{resolve?: Function, selfPid?: number, selfComm?: string}} [opts]
 * @returns {{verdict:"allow"|"block", pid:number, comm:string}}
 */
function classifyPidKill(command, opts = {}) {
  const pids = numericKillTargets(command);
  if (!pids.length) return { verdict: "allow", pid: 0, comm: "" };

  const resolve = opts.resolve || _defaultResolvePid;
  const selfPid = opts.selfPid || (typeof process !== "undefined" ? process.pid : 0);
  const OURS = /electron|yoy|openclaw/i;

  for (const pid of pids) {
    if (pid === selfPid) return { verdict: "block", pid, comm: "this process" };
    let info = null;
    try {
      info = resolve(pid);
    } catch {
      info = null; // unresolvable → no proof, keep the old behaviour
    }
    if (!info || !info.comm) continue;
    const comm = String(info.comm).trim();
    if (OURS.test(comm)) return { verdict: "block", pid, comm };
  }
  return { verdict: "allow", pid: 0, comm: "" };
}

module.exports = {
  classifySelfKill,
  classifyGroupKill,
  anyElectronKill,
  commandWordOf,
  classifyPidKill,
  numericKillTargets,
};
