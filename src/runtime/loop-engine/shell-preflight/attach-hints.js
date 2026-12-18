/**
 * [AME C637] attachShellHints — carved byte-verbatim from shell-preflight.js
 * (was L507-L807, 301 lines).
 * The facade src/runtime/loop-engine/shell-preflight.js re-exports it unchanged.
 * Dependency wiring: `shellPreflightHints` lives in the host (it is the other
 * entry point) and is injected via _wireShellPreflightHints() at host load —
 * same closure-injection pattern as the u225 carve. METACHAR_MAX/METACHAR_REMEDY
 * moved here with the body (host no longer references them).
 *
 * [row 5.0 2026-11-18] attachShellHints was one 302-line body (sonarjs CC 74).
 * It is now a thin sequencer over single-owner helpers (_ah*): the push ORDER
 * of hint families is contractual (the block is joined in sequence) and is
 * preserved exactly — outputs are byte-identical.
 */

const { _dollarInsideDoubleQuotes, _platform } = require("./cmd-utils");
const { metacharRulesForCommand } = require("../../util/shell-metachar");
const { foreignShellText, isForeignShell, foreignShellHint } = require("./foreign-shell");
const { _runsRemoteBox } = require("./ssh");
const { _pipeSwallowedUpstream } = require("./pipes");
const { moduleResolutionHint, nodeCheckMissingFileHint } = require("./module-resolution");
const { _pythonShapeHint, measuredJsonShape } = require("./json-shape");
const {
  _iterTarget,
  _pythonShapeHintText,
  _stdinScriptSource,
  _stdinScriptLine,
  _stdinScriptHintText,
  _pyFormatCharHint,
} = require("./python-traceback");
const {
  _pdfHeaderHint,
  _pdfHeaderHintText,
  _fileTracebackHit,
  _fileTracebackHintText,
  _inlineTracebackHit,
  _inlineTracebackHintText,
} = require("./file-output-hints");
const { measuredMissingPath, _missingPathHintText } = require("./missing-path");
const { isPolicyBlockResult } = require("./policy-block");
const { classifyBashVarAssign } = require("./bash-var-assign");
const { classifyHeredocScope } = require("./heredoc-scope");
const { quoteBalanceHintText } = require("./quote-balance");
const { dnaRecallHint } = require("./dna-recall");

// lines, never a wall of them.
const METACHAR_MAX = 2;
const METACHAR_REMEDY = {
  "posix-head":
    "this box is Windows and there is no `head` — read the top N lines with `Get-Content <file> -TotalCount <n>` (or `Select-Object -First <n>` after a pipe)",
  "posix-tail":
    "this box is Windows and there is no `tail` — read the last N lines with `Get-Content <file> -Tail <n>`",
  "rm-rf": "this box is Windows and there is no `rm -rf` — use `Remove-Item -Recurse -Force <path>`",
  "home-tilde": "`~` is NOT expanded by cmd.exe — use `$env:USERPROFILE` or an absolute path",
  // "devnull-redirect" deliberately has NO entry here: shell-preflight already emits a
  // /dev/null line on win32 (the existing `2>$null` hint). The lib still DETECTS the rule
  // (the r199 guard depends on it); the host stays silent instead of saying it twice.
};

// Every appended block starts with this marker; re-entry detection strips at it.
const _HINT_MARK = "\n\n💡 shell preflight: ";

// Closure injection: host calls _wireShellPreflightHints(shellPreflightHints)
// right after requiring this module (function decl hoisting makes order safe).
let shellPreflightHints = () => {
  throw new Error("shell-preflight/attach-hints: host did not inject shellPreflightHints");
};
function _wireShellPreflightHints(fn) {
  shellPreflightHints = fn;
}

// [M1 single owner] ONE block-append shape for every early diagnosis and the
// final emit (was 3 duplicated Object.assign ternary blocks in the monolith).
function _ahAppendBlock(result, hasError, block) {
  if (hasError) {
    return Object.assign({}, result, { error: result.error + block });
  }
  return Object.assign({}, result, { output: result.output + block });
}

// An own-name diagnosis (var-assign / heredoc-scope) owns the failure: append
// its hint and stop — no other family may comment on it.
function _ahPreemptive(result, hint, hasError) {
  return hint ? _ahAppendBlock(result, hasError, _HINT_MARK + hint) : null;
}

// [2026-10-27 eval forensics] real _runCommand failures resolve as
// {success:false, error, stderr} — NOT {output}. The old output-only read
// silently skipped EVERY error-shaped failure (PS/bash parse errors), so
// the teaching layer below never fired for exactly the failure class it
// was built for. Analyze the union; append to whichever carrier exists.
function _ahCarriers(result) {
  if (typeof result.error !== "string" && typeof result.output !== "string") return null; // nothing to append to
  return { hasError: typeof result.error === "string" };
}

// [f0125 2026-11-04] THE DETECTION INPUT IS EVIDENCE, NOT OUR OWN PROSE.
// `out` below feeds ~40 detectors (traceback shape, missing path, foreign shell, the
// win32 parse-error families...). After a pass it also contained the hint block this
// function had appended, so on a retry those detectors re-read OUR OWN sentences and
// emitted a fresh hint ABOUT THEM. Measured by f0124-reentry-probe.cjs: 5 of 11
// families gained exactly one extra line on pass 2, plateauing on pass 3 — a self-
// referential hint, which is noise dressed as evidence.
// So: `out` = the failure text with any previously appended block removed (the evidence);
// `_rawFailure` = the accumulated text INCLUDING prior blocks, used ONLY by the dedupe
// sites, which must be able to see what was already said.
// On pass 1 no marker exists, so out === _rawFailure and behaviour is byte-identical.
function _ahEvidence(result, hasError) {
  const rawFailure = hasError ? result.error + "\n" + String(result.stderr || "") : result.output;
  const markAt = rawFailure.indexOf(_HINT_MARK);
  const out = markAt === -1 ? rawFailure : rawFailure.slice(0, markAt);
  return { rawFailure, markAt, out };
}

// Classify the failure ONCE: killed runs, foreign shells, PDF headers — and seed
// the hint array from the host table (or the transport fix, which replaces it).
function _ahContext(cmd, opts, out) {
  // [P3-177 2026-11-02] Same predicate as shellPreflightHints: this file's tail
  // (missing-path, quote/heredoc) is the last place that blamed a KILLED run.
  const killOut = /Command timed out after|killed after \d+/i.test(out);
  // [P3-37] When the failure text can only have come from a foreign shell, the
  // local platform's shape hints are advice about a shell that never saw this
  // command. Replace them with the transport fix instead of adding to the noise.
  const foreign = foreignShellText(out);
  const foreignHit = isForeignShell(foreign, _platform(opts));
  // [P3-68] The first bytes decide this one; everything about shell shape is
  // noise here, so the `;` line (which fires on the `;` inside a quoted python
  // body) is dropped instead of piling another wrong lead on top.
  const pdfHit = foreignHit ? null : _pdfHeaderHint(out);
  const hints = (foreignHit ? [foreignShellHint(foreign)] : shellPreflightHints(cmd, opts, out)).filter(
    (h) => !(pdfHit && /multi-statement lines are unreliable/.test(h)),
  );
  return { killOut, foreignHit, pdfHit, hints };
}

// [r204 2026-11-04] Last link of the r199→r204 chain: the shell-metachar rule set
// (r199 guard / r201 lib / r202 relocation / r203 platform narrowing) now reaches the
// one place it can help — the FAILURE path. Success never gets here (early return at
// the top of this function), so successful results stay byte-identical and hint-free.
// win32-gated on purpose: the narrowed set is Windows truth only.
// Stand-down rule inherited from P3-37: with a foreign-shell failure text, shape
// claims describe a shell that never saw this command — the transport fix owns it.
function _ahMetacharRemedies(hints, cmd, opts, rawFailure, foreignHit) {
  if (foreignHit || _platform(opts) !== "win32") return;
  let _metaAdded = 0;
  for (const _hit of metacharRulesForCommand(cmd, "win32")) {
    if (_metaAdded >= METACHAR_MAX) break;
    const _txt = METACHAR_REMEDY[_hit.rule];
    // [f0110 2026-11-04] RE-ENTRY DEDUPE. On a retry the remedy from pass 1 is already
    // inside `.error`, but `hints` is rebuilt empty every call -> the array check below is
    // structurally blind to it, and pass 2 appended the same sentence a second time
    // (measured twice, f0109 §3). `out` is the accumulated failure text: the only carrier
    // the previous pass left, and the one place the model actually reads. Scanning it is
    // what makes this dedupe honest across passes; `hints.includes` still covers duplicates
    // introduced WITHIN this pass (unreachable via the lib's own collapse today — kept as
    // cheap defence-in-depth, and the D3 guard no longer claims to test it).
    if (!_txt || hints.includes(_txt) || rawFailure.includes(_txt)) continue;
    hints.push(_txt);
    _metaAdded += 1;
  }
}

// [P3-42] Most-specific first: a resolution failure is fully explained, and
// the generic "script had a runtime error" line below would send the model to
// rewrite a script that is already correct.
// [P3-109] `node --check <missing file>` wears the missing-package costume.
// Measured stat() decides it, so this only fires when the path is truly gone.
function _ahResolutionHints(hints, cmd, out, opts, foreignHit) {
  const _modHint = foreignHit ? null : moduleResolutionHint(cmd, out, opts);
  if (_modHint) hints.push(_modHint);
  const _nodePathHint = foreignHit ? null : nodeCheckMissingFileHint(cmd, out, opts);
  if (_nodePathHint) hints.push(_nodePathHint);
}

// [M2 single owner] The python-family suppression predicate shared by BOTH
// generic lines: a fully-explained failure must not also get advice that
// contradicts the diagnosis (P3-50 rule). Was two duplicated negation chains.
// NOTE: the inline-traceback guard additionally requires !foreignHit (P3-37:
// shape claims stand down under a transport diagnosis) — kept at the call site
// so the two historical predicates stay distinct and byte-identical.
function _ahFullyExplained(s) {
  return !!(s.shapeHit || s.stdinHit || s.fmtHit || s.fileTbHit || s.pdfHit || s.pipeSwallowed);
}

// [Fleet audit 2026-10-23 — 14-day retrospective, 1000 failures] outcome-
// adaptive hints: read the FAILURE TEXT itself and teach the fastest retry
// (top fleet pains: 106× python/bash syntax, 100× missing-file, 26× empty cmd)
// [P3-50] A wrong-shape accessor is fully explained by its own hint; the
// generic "write it to a file" line would send the model to re-save a script
// whose bug is its assumption (it was already a file in 4 of the 9 rows).
// [P3-102] …and the generic "write your script to a file" line is equally
// wrong here: the script is fine, its INPUT never arrived.
// [P3-57] A script fed from a real file is not an "inline script" — name the
// file and map the line instead of advising a copy. This REPLACES the generic
// line below (same reasoning as P3-50: a fully-explained failure must not also
// get advice that contradicts the diagnosis). Fires only when the failure text
// proves the body ran from stdin (`<stdin>` / `bash: line N`), never on a
// redirect alone.
// [P3-65] A file-backed traceback is fully explained by naming the file+line;
// the generic "write it to a file" line would contradict it (as in P3-50/P3-57).
// [P3-68] pypdf refused the header: the file is not a PDF. Fully explained,
// so it also suppresses the generic re-save line below.
// [P3-133] The generic re-save line is only the truth for a PARSE failure.
// Once python got as far as raising, it is a statement about a value.
function _ahPythonLadder(hints, cmd, out, opts, ctx) {
  const state = {
    pipeSwallowed: ctx.foreignHit ? null : _pipeSwallowedUpstream(cmd, out),
    shapeHit: ctx.foreignHit ? null : _pythonShapeHint(out),
    stdinHit: null,
    fmtHit: null,
    fileTbHit: null,
    pdfHit: ctx.pdfHit,
  };
  if (state.shapeHit) {
    const _measured = measuredJsonShape(cmd, opts);
    hints.push(
      _pythonShapeHintText(state.shapeHit, _measured, _iterTarget(cmd, out, _measured, opts), {
        remote: _runsRemoteBox(cmd),
      }),
    );
  }
  const stdinSrc = ctx.foreignHit ? null : _stdinScriptSource(cmd);
  const stdinLine = stdinSrc ? _stdinScriptLine(out) : null;
  state.stdinHit = stdinSrc && stdinLine !== null ? Object.assign({}, stdinSrc, { line: stdinLine }) : null;
  if (state.stdinHit) hints.push(_stdinScriptHintText(state.stdinHit));
  state.fmtHit = ctx.foreignHit ? null : _pyFormatCharHint(out);
  if (state.fmtHit) hints.push(state.fmtHit);
  state.fileTbHit = ctx.foreignHit ? null : _fileTracebackHit(out);
  if (state.fileTbHit) hints.push(_fileTracebackHintText(state.fileTbHit));
  if (state.pdfHit) hints.push(_pdfHeaderHintText(state.pdfHit));
  const inlineTbHit = ctx.foreignHit || _ahFullyExplained(state) ? null : _inlineTracebackHit(out);
  if (inlineTbHit) hints.push(_inlineTracebackHintText(inlineTbHit));
  if (
    !inlineTbHit &&
    !_ahFullyExplained(state) &&
    /Traceback \(most recent call last\)|SyntaxError|line \d+, in /.test(out)
  ) {
    hints.push(
      "your inline script hit a syntax/runtime error — write it to a file first (save_file /tmp/task.py) then run `python3 /tmp/task.py`: files survive quoting issues, keep line numbers, and are re-editable in one step",
    );
  }
}

// Missing paths (measured first, generic only as fallback), the killed-run
// verdict, and the unbalanced quote/heredoc family.
function _ahPathHints(hints, cmd, out, opts, ctx) {
  // [P3-98] Measure the disk before advising "go look for it": the failure text
  // names the path, so stat()/readdir() can say exactly where it lives. A
  // measurement REPLACES the generic advice below (P3-50/P3-75 same rule).
  // [P3-177] …and NOT on a killed command: the partial output's
  // `cat: …: No such file or directory` is a log the script was about to
  // read/write, and stat() on the kill path is measuring a run that never
  // finished. The kill is the whole diagnosis, so neither the measured nor
  // the generic claim is true here (P3-104 owns timeouts — same rule the
  // ssh/pipes/existence-probe families already apply).
  const missHit = ctx.foreignHit || ctx.killOut ? null : measuredMissingPath(cmd, out, opts);
  if (missHit) {
    hints.push(_missingPathHintText(missHit));
  } else if (!ctx.killOut && /ENOENT|No such file or directory|no such file or directory/.test(out)) {
    hints.push(
      "path does not exist — verify with list_directory on the parent dir (or search_code for the filename) before reading/editing; paths in memories may be stale",
    );
  }
  // [P3-177] Withdrawing two leads must not leave the model with nothing (P3-79
  // rule: a named failure says the true thing instead of going silent). Fires
  // only on the rows that HAD a false lead — the other 109 kill rows already
  // carry the timeout FIX block and need no second paragraph.
  if (
    ctx.killOut &&
    hints.length === 0 &&
    (/<<\s*-?\s*['"]?[A-Za-z_]/.test(cmd) || /ENOENT|No such file or directory/i.test(out))
  ) {
    hints.push(
      "the timeout KILLED this command — it never reached a verdict, so the heredoc shape and the missing paths in the partial output above are evidence of how far it got, not the cause. Re-run it backgrounded (`nohup <cmd> > /tmp/task.log 2>&1 &`, then `tail -5 /tmp/task.log`) or raise timeout to 300/600; re-typing the same line shape will hit the same 70/120 s ceiling.",
    );
  }
  // [P3-167 2026-11-01 fleet audit] This used to push one line for both shapes:
  // "unbalanced quote/heredoc — prefer writing the script to a file (save_file)".
  // For a QUOTE the advice cannot work — the file receives the same bytes and is
  // rejected identically (P3-50/P3-75/P3-153 rule: a measurement beats generic
  // advice). Fleet: 45 quote-shaped rows in 6 days; the `\'`-inside-'…' family
  // (Brian 11-01, Eric 10-27, GraceRoy 11-01 ×2) all got that dead end.
  // Now: an unpaired quote is named with its line:column (and the `\'` trap when
  // that is what opened it); the file advice survives only where it is true — an
  // unclosed heredoc / compound body, where bash never even saw the content.
  if (/unexpected EOF while looking for matching|unexpected end of file/.test(out)) {
    const quoteHint = quoteBalanceHintText(out, cmd);
    hints.push(
      quoteHint ||
        "unbalanced quote/heredoc — the command ran to end-of-input with something still open (a heredoc body, `do`/`done`, `if`/`fi`). Write it to a file (save_file) and run the file; an inline heredoc body is the most brittle shape here",
    );
  }
}

// [2026-10-26 P2-1] PowerShell parse-error signatures. 156/400 Windows
// failure rows were parser rejections, and the OLD hint set said nothing —
// so the agent retried the same quote shape blind. These read the failure
// TEXT, so they fire even when a Mac agent drives a Windows box over SSH.
// [2026-10-27 Windows eval forensics — web2-04/web2-06, 2 wasted retries]
// PowerShell parses the whole command as script: `$name` inside DOUBLE
// quotes interpolates AT PARSE TIME. Undefined $vars (or literal "$5")
// become EMPTY STRINGS and can gut method arguments — the agent sees
// cryptic `Missing ')' in method call` / `Unexpected token` parse errors
// and misdiagnoses it as "the wrapper stripped my $". Win32-only: bash
// agents expect $-expansion in double quotes; this hint would be noise.
function _ahPowerShellHints(hints, out, cmd, foreignHit) {
  if (foreignHit) return;
  if (/At line:\d+ char:\d+|CategoryInfo\s*:\s*ParserError|ParserError:\s*\(\d+\)/.test(out)) {
    hints.push(
      'PowerShell rejected the command at that character — it is a PARSING error, not a runtime error, so retrying the same text will fail identically. Do one statement per call, and drop any nested `powershell -Command "…"` wrapper (shell_exec is already PowerShell on Windows).',
    );
  }
  if (/The string is missing the terminator|Missing closing '\?'/.test(out)) {
    hints.push(
      "unbalanced quote in a PowerShell string — write the script with save_file to a .ps1 file, then run `powershell -NoProfile -File C:\\path\\script.ps1` (a file survives quoting; an inline nested -Command does not)",
    );
  }
  if (/ScriptBlock should only be specified as a value of the Command parameter/.test(out)) {
    hints.push(
      "that error means `-Command` was nested inside another script — pass the whole command as ONE string, or use `-File` for multi-line work",
    );
  }
  if (/is not recognized as the name of a cmdlet|not recognized as an internal or external command/.test(out)) {
    hints.push(
      "that verb does not exist on this platform — this is Windows: use `Get-ChildItem` (ls), `Select-String` (grep), `Get-Content` (cat), `$null` (>/dev/null), `$env:USERPROFILE` (~)",
    );
  }
  if (
    process.platform === "win32" &&
    (/Missing '\)'/.test(out) || /Missing '\]'/.test(out) || /Unexpected token/.test(out)) &&
    _dollarInsideDoubleQuotes(cmd)
  ) {
    hints.push(
      "PowerShell expands `$name` inside DOUBLE quotes when your command is parsed — undefined variables become empty strings and gut method arguments (→ `Missing ')'`). Fix: SINGLE quotes for literal text ('...'), define and use variables in the SAME command, escape literal `$` as `` `$ ``. Bare $var outside quotes is safe.",
    );
  }
}

// [f0124 2026-11-04] RE-ENTRY DEDUPE AT THE CHOKEPOINT — every family, not just metachar.
// f0110 fixed the metachar remedy by scanning `out` inside its own loop. But `hints` is
// rebuilt empty on EVERY call, so that fix could only ever protect the one family that
// opted in. Measured by projects/ame/monster-clearance/f0124-reentry-probe.cjs (11 trigger
// families, synthetic retry): 7 of 11 duplicated on pass 2, and the block count grew
// 1 -> 2 -> 3 linearly with each pass. A retry is the normal case (the model re-runs the
// same command), so this was steady hint inflation, not a corner case.
// `out` is the accumulated failure text: after a pass it CONTAINS the previous hint block,
// and it is the only carrier the model actually reads. Dropping any hint already present
// there is exact, not approximate — and it is a single chokepoint instead of N opt-ins.
// First pass is untouched by construction: `out` holds no hints yet, so nothing is filtered.
// Purity contract (r206 D3c): re-entry must still hand back a NEW object, never the caller's,
// even when it has nothing new to say: handing back the caller's object failed that test.
function _ahEmit(result, hints, hasError, rawFailure, markAt) {
  if (!hints.length) return markAt === -1 ? result : Object.assign({}, result); // nothing detected; pure on re-entry
  const _freshHints = hints.filter((h) => typeof h === "string" && h.length > 0 && !rawFailure.includes(h));
  if (!_freshHints.length) return Object.assign({}, result); // a retry: nothing fresh to say
  return _ahAppendBlock(result, hasError, _HINT_MARK + _freshHints.join(" • "));
}

function attachShellHints(result, cmd, opts) {
  if (!result || result.success !== false) return result; // success → untouched
  const carriers = _ahCarriers(result);
  if (!carriers) return result;
  // [P3-144 2026-11-01] A PRE-EXECUTION refusal never reached a shell: nothing was
  // parsed, nothing ran, no transport was used. Every hint family below then
  // describes a command that does not exist — and the `;` family does real
  // damage, because "`;` multi-statement lines are unreliable" tells the model to
  // rewrite the line shape and KEEP the blocked path. Fleet: 3 of Brian's 6
  // protected-zone turns carried that hint, and all three were retried with the
  // same path in a new shape. Same rule as P3-88/P3-99/P3-102/P3-118/P3-123: a
  // stronger diagnosis owns the failure and the shape claims stand down — here
  // the refusal itself is the whole diagnosis, so nothing is appended at all.
  if (isPolicyBlockResult(result)) return result;
  // [P3-208 2026-11-03] `$repo=/path` — measured 22 fleet failures/14h (14 syntax +
  // 8 missing-binary, 4 agents). Every generic hint below misreads it (the `;`
  // line says "split the statement", the path line says "verify the directory"),
  // and the retry keeps the same broken assignment. This shape owns the failure.
  const _varAssigned = _ahPreemptive(result, classifyBashVarAssign(cmd), carriers.hasError);
  if (_varAssigned) return _varAssigned;
  const ev = _ahEvidence(result, carriers.hasError);
  // [P3-211 2026-11-03] `root='/x'; python3 - <<'PY' … pathlib.Path(root) …` → NameError.
  // A quoted heredoc passes the body verbatim and a shell name is not a Python
  // name; the retry must define/pass the value, never just re-quote.
  const _heredocScoped = _ahPreemptive(result, classifyHeredocScope(cmd, ev.out), carriers.hasError);
  if (_heredocScoped) return _heredocScoped;
  const ctx = _ahContext(cmd, opts, ev.out);
  _ahMetacharRemedies(ctx.hints, cmd, opts, ev.rawFailure, ctx.foreignHit);
  // [P3-75 2026-10-29] The P3-63 catch-all asserts "this command DID run … nothing
  // here is a quoting or wrapper problem: read the output above and act on it".
  // That is right for a bare exit code and actively wrong once the caller has
  // already attached a symptom-specific cause (the shell-hints.js table: a
  // permission toggle, a missing module, an unpicklable object). A catch-all
  // that says "nothing is wrong" must never out-shout a named cause.
  // Fleet row: Brian 2026-10-29T02:15:38Z received BOTH "one-time macOS browser
  // setting … or use CDP instead of osascript" (class hint) and "nothing here is
  // a quoting or wrapper problem" (catch-all) in one result, and spent two more
  // turns on osascript. 9 apple-event rows/14h carry this shape.
  const _classHint = typeof result.hint === "string" ? result.hint.trim() : "";
  if (_classHint) {
    const _catchAll = ctx.hints.findIndex((h) => /^this command DID run/.test(h));
    if (_catchAll >= 0) ctx.hints.splice(_catchAll, 1); // keep the named cause, drop the claim
  }
  _ahResolutionHints(ctx.hints, cmd, ev.out, opts, ctx.foreignHit);
  _ahPythonLadder(ctx.hints, cmd, ev.out, opts, ctx);
  _ahPathHints(ctx.hints, cmd, ev.out, opts, ctx);
  _ahPowerShellHints(ctx.hints, ev.out, cmd, ctx.foreignHit);
  // [DNA-T1 2026-11-02] Error-triggered lesson POINTER — asserts only that a
  // curated lesson exists whose title matches this failure (never a claim
  // about cause, so it cannot be false; high threshold keeps it relevant).
  // Fires alone too: when no specific hint matched, the right lesson is still
  // the single most useful line we can add.
  const _dnaHint = dnaRecallHint(cmd, ev.out, opts);
  if (_dnaHint) ctx.hints.push(_dnaHint);
  return _ahEmit(result, ctx.hints, carriers.hasError, ev.rawFailure, ev.markAt);
}

module.exports = { attachShellHints, _wireShellPreflightHints };
