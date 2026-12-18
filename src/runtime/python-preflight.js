/**
 * python-preflight.js — [G-PREFLIGHT 2026-10-28 two-day failure audit]
 * Boss directive: HQ fixes belong in PRODUCTION CODE, not just lessons.
 *
 * Two recurring failure classes this gate kills BEFORE the process spawns:
 *
 * M5 — Python heredoc syntax errors (10+ incidents in 2 days):
 *   EN924 Italian apostrophe `un'idea` broke a double-quoted Python string →
 *   mid-batch crash (id/it deployed, hi/ar/th silently skipped). A 1-second
 *   py_compile pre-flight catches these before any partial deployment.
 *
 * M2 — `timeout NNN` prefix (EXIT 127, recurred across 3 night shifts):
 *   macOS ships no GNU coreutils `timeout`. Command dies instantly with
 *   `command not found` and the model loops shell variations. On Windows,
 *   `timeout` is a PAUSE utility with different semantics — also wrong.
 */

const { execFileSync } = require("child_process");
const fs = require("fs");
const os = require("os");
const path = require("path");

let _pyBin = null; // null = undecided · "" = no usable interpreter · "<bin>" = resolved
// [P2 2026-11-11 laneb] Windows `py` launcher needs spawn args (`py -3`), so the
// resolved args live beside the sticky bin. Empty on every non-launcher path.
let _pyBinArgs = [];
// [AME W1110-A130] The probe used to cache "" for the WHOLE process on the first
// failure. One transient probe failure (3s timeout on a loaded box — vitest runs
// parallel workers and several agents share this machine — or EACCES/EMFILE)
// therefore turned the M5 python-syntax gate permanently DARK with zero signal,
// and looked EXACTLY like a host that simply has no python. Those are different
// facts and are now split: ENOENT-all = absent (stable, cache it), anything else
// = degraded (bounded backoff + one warn + machine-readable counters).
const _PY_TRANSIENT_BACKOFF_MS = 30000;
let _pyProbeRetryAt = 0; // 0 = no backoff pending
let _pyProbeWarned = false; // one warn per degraded episode (no log storm)

/** Machine-readable probe state (read by the pin test + heartbeat census). */
const _pyProbeState = {
  probes: 0, // interpreter probes actually executed
  absent: 0, // ENOENT-class misses (benign — this host has no python)
  failed: 0, // non-ENOENT failures — the gate is DARK, not "not applicable"
  degraded: 0, // degraded episodes entered
  lastCode: "", // last failure code (never the raw error object)
  lastAt: 0,
  warned: false, // true while the current degraded episode has been announced
};

/** Read err.code without trusting the object — a hostile getter can throw (A128). */
function _probeErrorCode(e) {
  try {
    if (!e || typeof e !== "object") return "NONOBJECT";
    const code = e.code;
    return typeof code === "string" && code ? code : "NOCODE";
  } catch (_) {
    return "UNREADABLE";
  }
}

/**
 * Resolve the python interpreter, classifying WHY a probe failed.
 * @param {Function} [_probe] test injection point (defaults to execFileSync)
 * @returns {string} "python3" | "python" | "" (no usable interpreter)
 */
function _findPy(_probe) {
  if (_pyBin !== null) return _pyBin;
  if (_pyProbeRetryAt && Date.now() < _pyProbeRetryAt) return ""; // backing off
  const run = typeof _probe === "function" ? _probe : execFileSync;
  // [P2 2026-11-11 laneb] Beyond the bare names: on default Windows 11 both
  // bare names resolve to Microsoft Store AppExecutionAlias stubs that exit
  // 9009, so real installs were unreachable and the M5 gate silently no-opped
  // (AUDIT slice 2 §2.9, proven by prepending the real 3.12 dir: 10 red → 0).
  // The canonical `py -3` launcher and common full paths close the gap. Every
  // candidate carries spawn args so `py` can request Python 3 explicitly.
  const candidates = [
    { bin: "python3", args: [] },
    { bin: "python", args: [] },
  ];
  if (process.platform === "win32") {
    candidates.push({ bin: "py", args: ["-3"] });
    const la = process.env.LOCALAPPDATA || "";
    const pf = process.env.ProgramFiles || "C:\\Program Files";
    const homes = [
      la ? path.join(la, "Programs", "Python") : "",
      path.join(pf, "Python312"),
      path.join(pf, "Python311"),
      path.join(pf, "Python310"),
    ].filter(Boolean);
    for (const home of homes) {
      // homes may be a per-user install ROOT (…/Programs/Python/Python312) —
      // probe the root directly plus each subdirectory, covers both layouts.
      candidates.push({ bin: path.join(home, "python3.exe"), args: [] });
      candidates.push({ bin: path.join(home, "python.exe"), args: [] });
      try {
        for (const sub of fs.readdirSync(home)) {
          if (/^python3\d+$/i.test(sub)) {
            candidates.push({ bin: path.join(home, sub, "python3.exe"), args: [] });
            candidates.push({ bin: path.join(home, sub, "python.exe"), args: [] });
          }
        }
      } catch (_) {
        /* home missing — bare probes above already cover this */
      }
    }
  }
  let sawNonAbsent = false;
  let probeFailures = 0; // catch-site counter: non-ENOENT probe failures
  let lastCode = "";
  for (const cand of candidates) {
    _pyProbeState.probes += 1;
    try {
      run(cand.bin, [...cand.args, "-c", "print(1)"], { timeout: 3000, stdio: "ignore" });
      _pyBin = cand.bin; // sticky success
      _pyBinArgs = cand.args.slice();
      _pyProbeRetryAt = 0;
      _pyProbeWarned = false; // recovered → a later degradation warns again
      _pyProbeState.warned = false;
      return cand.bin;
    } catch (e) {
      // Counted AT the catch site so the census sees real handling, not a helper.
      const code = _probeErrorCode(e);
      lastCode = code;
      _pyProbeState.lastCode = code;
      _pyProbeState.lastAt = Date.now();
      if (code === "ENOENT") {
        _pyProbeState.absent += 1;
      } else {
        sawNonAbsent = true;
        probeFailures += 1;
        _pyProbeState.failed += 1;
      }
    }
  }
  if (!sawNonAbsent) {
    _pyBin = ""; // every candidate missing — stable host fact, skip the gate
    return "";
  }
  _pyProbeState.degraded += 1;
  _pyProbeRetryAt = Date.now() + _PY_TRANSIENT_BACKOFF_MS;
  if (!_pyProbeWarned) {
    _pyProbeWarned = true;
    _pyProbeState.warned = true;
    console.warn(
      "[python-preflight] interpreter probe DEGRADED (code=" +
        lastCode +
        ") — M5 heredoc gate is dark for this command, retrying in " +
        Math.round(_PY_TRANSIENT_BACKOFF_MS / 1000) +
        "s (NOT cached permanently). probes=" +
        _pyProbeState.probes +
        " failed=" +
        probeFailures +
        " degraded=" +
        _pyProbeState.degraded
    );
  }
  return "";
}

/** Test-only: reset probe state so cases stay independent. */
function _resetPyProbe() {
  _pyBin = null;
  _pyBinArgs = [];
  _pyProbeRetryAt = 0;
  _pyProbeWarned = false;
  _pyProbeState.probes = 0;
  _pyProbeState.absent = 0;
  _pyProbeState.failed = 0;
  _pyProbeState.degraded = 0;
  _pyProbeState.lastCode = "";
  _pyProbeState.lastAt = 0;
  _pyProbeState.warned = false;
}

/**
 * Extract heredoc body for the python invocation that OWNS the heredoc:
 * `python3 [flags] <<[-]'DELIM'` on one line, body terminated by DELIM alone.
 * The redirection must belong to the same simple command — anything with
 * `; & | ( ) < >` or a backtick between the interpreter and `<<` belongs to a
 * different command and is NOT this python's body.
 *
 * [P3-193 2026-11-02] The interpreter match is deliberately COMMAND-POSITION
 * anchored (start of the command, after `; & | ( {` / a newline / `$(` /
 * backtick, or after a shell keyword), because the old unanchored
 * `python3?\b[^\n]*<<…` treated a FILENAME containing "python"
 * (creative-python-office-family.js) as the interpreter and sent a JavaScript
 * heredoc to py_compile, and separately handed a `cat` JSON heredoc to Python
 * when the line started with `$(python3 -c …)`. Fresh RegExp per call: no
 * shared `lastIndex` state between calls.
 * @returns {{delim:string, body:string, quoted:boolean, dash:boolean}|null}
 */
function _extractHeredoc(command) {
  const c = String(command || "");
  if (!c.trim()) return null;
  // SECURITY NOTE (T2-BC wave-36, safe-regex audit): heuristically flagged for the nested
  // `(?:…[ \t]+)*` wrapper loop, but MEASURED LINEAR, not exponential: each outer iteration
  // must consume [ \t]+ before it can repeat, so the alternatives stay disjoint. Proof: x1.88-x2.16
  // per doubling 4k->64k (near-miss `env`/`time` wrappers, never `python3`; median of 5, hrtime.bigint()).
  const re =
    // eslint-disable-next-line security/detect-unsafe-regex
    /(?:^|[\n;|&(`{]|\bthen\b|\bdo\b|\belse\b)[ \t]*(?:(?:[A-Za-z_][A-Za-z0-9_]*=\S*|sudo|env|time|nohup|command)[ \t]+)*python3?\b/g;
  for (;;) {
    const m = re.exec(c);
    if (m === null) break;
    const after = m.index + m[0].length;
    const nl = c.indexOf("\n", after);
    if (nl === -1) break; // no body line left in the command
    const lineRest = c.slice(after, nl);
    const hm = lineRest.match(/^([^;&|`()<>\n]*?)<<(-?)[ \t]*(['"]?)([A-Za-z_]\w*)\3[ \t]*$/);
    if (!hm) continue; // this python has no heredoc of its own
    // `python3 script.py <<'DATA'` feeds the heredoc as STDIN DATA to a script
    // file — the body is not source code, so compiling it would be a false
    // positive. Only stdin-mode invocations (`python3 -`, `python3`) own source.
    if (/\.py\b/.test(hm[1])) continue;
    const dash = hm[2] === "-";
    const delim = hm[4];
    // `<<-` strips leading TABS from the terminator; plain `<<` requires the
    // delimiter alone on the line.
    const termRe = new RegExp(`^${dash ? "[ \\t]*" : ""}${delim}[ \\t]*$`);
    const lines = c.slice(nl + 1).split("\n");
    let bodyEnd = -1;
    for (let i = 0; i < lines.length; i++) {
      if (termRe.test(lines[i])) {
        bodyEnd = i;
        break;
      }
    }
    if (bodyEnd === -1) continue; // body never terminated — not ours to judge
    return { delim, body: lines.slice(0, bodyEnd).join("\n"), quoted: hm[3] !== "", dash };
  }
  return null;
}

/**
 * Neutralise unquoted-heredoc shell expansion before compiling.
 * With `<<EOF` (unquoted delimiter) bash expands `$VAR`, `$(…)`, `${…}` and
 * backticks BEFORE python sees the text, so compiling the raw body reports
 * syntax errors that can never happen at runtime (hugo 2026-10-31: `"beat":
 * $NOW_MS`). Substituting `X` keeps real apostrophe/indent errors detectable.
 * @returns {{body:string, substituted:boolean}|null} null = can't model it
 */
function _neutraliseShellExpansion(body) {
  const out = String(body || "")
    .replace(/\$\(\([^)]*\)\)/g, "0")
    .replace(/\$\([^()]*\)/g, "X")
    .replace(/\$\{[^}]*\}/g, "X")
    .replace(/\$[A-Za-z_][A-Za-z0-9_]*/g, "X")
    .replace(/\$[0-9@*#?!$-]/g, "X")
    .replace(/`[^`]*`/g, "X");
  if (/[$`]/.test(out)) return null; // leftover expansion we cannot model
  return { body: out, substituted: out !== String(body || "") };
}

/**
 * [P3-210 re-land 2026-11-11] Does this machine actually have a `timeout` binary
 * on PATH? Cached — the answer cannot change mid-run in a way that matters here.
 * @returns {boolean}
 */
let _timeoutProbe = null;
/** Test seam — reset the cached probe so a test can force a re-probe. */
function _resetTimeoutProbe() {
  _timeoutProbe = null;
}
/** Test seam — force the cached answer (true = has binary, false = absent). */
function _stubTimeoutBinary(v) {
  _timeoutProbe = v;
}
function _hasTimeoutBinary() {
  if (_timeoutProbe !== null) return _timeoutProbe;
  try {
    execFileSync("/usr/bin/which", ["timeout"], { stdio: "ignore", timeout: 2000 });
    _timeoutProbe = true;
  } catch {
    // expected: probe miss — `timeout` simply absent from PATH; cache false
    _timeoutProbe = false;
  }
  return _timeoutProbe;
}

/**
 * Pre-flight gate for shell commands.
 * @param {string} command
 * @param {string} [platform] platform override for tests
 * @returns {{success:false, error:string}|null} null = allow the command
 */
function pyPreflight(command, platform = process.platform) {
  const c = String(command || "");
  if (!c.trim()) return null;

  // ── M2: `timeout NNN` prefix — judged by the machine, not the platform name ──
  // [P3-210 2026-11-03, re-landed 2026-11-11] Stock macOS has no GNU `timeout`,
  // but this fleet installs /opt/homebrew/bin/timeout (GNU coreutils) — the
  // platform-name rule refused 9 working commands per 14 h (fleet audit).
  // Probe PATH once instead: an absent binary still refuses (with a fix hint);
  // win32 keeps its own PAUSE-utility refusal.
  if (/^\s*timeout\s+\d+/.test(c)) {
    if (platform === "darwin" && !_hasTimeoutBinary()) {
      return {
        success: false,
        error:
          "BLOCKED pre-spawn [M2 gate]: NOTHING RAN — this line was refused " +
          "before a shell was spawned, so there is no output to read and nothing " +
          "to clean up. This machine has no `timeout` binary (checked PATH), so " +
          "this line would exit 127 instantly. " +
          "Either install coreutils (`brew install coreutils`, then `timeout` exists) " +
          "or pass {timeout: NNN} to this tool, or enforce the limit inside the script. " +
          "Re-shaping the line (`;`, `&&`, a wrapper script) will be refused " +
          "again \u2014 the `timeout NNN` prefix itself is what is blocked.",
      };
    }
    if (platform === "win32") {
      return {
        success: false,
        error:
          "BLOCKED pre-spawn [M2 gate]: NOTHING RAN — this line was refused " +
          "before a shell was spawned, so there is no output to read. Windows " +
          "`timeout` is a PAUSE utility, not " +
          "GNU timeout — `timeout 60 cmd` waits for a keypress, it does not limit " +
          "runtime. Pass {timeout: NNN} to this tool, or use Start-Process with a " +
          "job timeout. Re-shaping the line will be refused again — the " +
          "`timeout NNN` prefix itself is what is blocked.",
      };
    }
    // linux: GNU timeout exists — allow
  }

  // ── M5: python heredoc — py_compile the body before spending the run ──
  const py = _extractHeredoc(c);
  if (py) {
    const bin = _findPy();
    if (!bin) return null; // cannot gate without python — let it run
    let body = py.body;
    let expansionNote = "";
    if (!py.quoted) {
      const sub = _neutraliseShellExpansion(py.body);
      if (!sub) return null; // unmodellable expansion — the raw body is not what python runs
      body = sub.body;
      if (sub.substituted) {
        expansionNote =
          "NOTE: this heredoc has an unquoted delimiter, so bash expands " +
          "`$VAR`/`$(…)`/backticks before Python ever sees the text. Those " +
          "expansions were replaced with `X` for this check — they are NOT the " +
          "syntax error.\n";
      }
    }
    // [P3-151 2026-11-01] Was `yoy-preflight-${Date.now()}.py` — a single shared
    // name in os.tmpdir(), which TWO CALLERS IN THE SAME MILLISECOND overwrite
    // for each other. Several agents share this machine's /tmp (and vitest runs
    // test files in parallel workers), so the gate could py_compile ANOTHER
    // command's body: it then blocks a valid script (white turn) or, far worse,
    // passes a broken one (the exact EN924 partial-deploy it exists to stop).
    // Observed 2026-11-01T00:32Z: parallel vitest workers reported each other's
    // compiler output verbatim. One private dir per call removes the shared name
    // entirely; py_compile's __pycache__ lands inside it and goes with it.
    let dir = null;
    try {
      dir = fs.mkdtempSync(path.join(os.tmpdir(), "yoy-preflight-"));
      const tmp = path.join(dir, "body.py");
      fs.writeFileSync(tmp, body);
      execFileSync(bin, [..._pyBinArgs, "-m", "py_compile", tmp], { timeout: 5000, stdio: "pipe" });
      return null; // syntax OK → allow
    } catch (e) {
      const detail = String(e.stderr || e.message || "")
        .split("\n")
        .slice(-4)
        .join("\n")
        .trim();
      return {
        success: false,
        error:
          "BLOCKED pre-spawn [M5 gate]: NOTHING RAN — this was refused before a " +
          "shell was spawned, so no partial side effects exist (nothing deployed, " +
          "nothing written). This is ALSO NOT a heredoc/quoting problem: " +
          "py_compile received the complete heredoc body, so the body did " +
          "terminate — the error below is a real PYTHON SYNTAX ERROR in the " +
          "py_compile'd body. Left " +
          "unchecked, the real run would crash mid-batch with partial side " +
          "effects (EN924 pattern: id/it deployed, hi/ar/th silently skipped). " +
          expansionNote +
          (detail ? `Compiler said:\n${detail}\n` : "") +
          "FIX pattern: keep multi-language text in a separate JSON file " +
          "(json.load), or write the script to a .py file first and py_compile it — " +
          "never inline apostrophe-heavy text (it', un'idea, Thai/Arabic quotes) " +
          "inside shell heredocs.",
      };
    } finally {
      if (dir) {
        try {
          fs.rmSync(dir, { recursive: true, force: true });
        } catch (_) {
          // cleanup: throwaway py_compile temp dir under os.tmpdir() — a failed
          // rm here loses no user data and must never hide the gate verdict.
        }
      }
    }
  }
  return null;
}

module.exports = {
  pyPreflight,
  _extractHeredoc,
  _findPy,
  _resetTimeoutProbe,
  _stubTimeoutBinary,
  _neutraliseShellExpansion,
  _pyProbeState,
  _resetPyProbe,
};
