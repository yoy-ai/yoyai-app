/**
 * YOY Shell Preflight — attach recovery hints to FAILED shell commands
 * ──────────────────────────────────────────────────────────────────────────
 * Self-audit 2026-10-01 finding (C2 cluster): 24 wasted calls / 30 days from
 * shell syntax patterns this wrapper handles badly — `;` multi-statement
 * lines, heredocs, long `&&` chains, and unexpanded `~` in assignments. Each
 * failure costs a full LLM round-trip + a blind retry.
 *
 * Design (Boss rule: improve only, never break):
 *  • NEVER blocks, NEVER throws, NEVER mutates successful results.
 *  • Only APPENDS a hint to commands that ALREADY failed, teaching the exact
 *    recovery path proven during the audit (split calls / save_file scripts /
 *    $HOME paths).
 *  • Quote-aware: content inside 'single' or "double" quotes is stripped
 *    before pattern checks, so grep 'a;b' or sed 's/x;y/' are not flagged.
 *  • Zero dependencies, pure functions — fully unit-testable.
 *
 * [2026-10-26 P2-1] Windows fleet audit — PowerShell branch.
 * Evidence: 400 real failure-log rows pulled from the two Windows agents
 * (GraceRoy + HugoDay, 2026-10-23..26). 156/400 (39%) were PowerShell
 * PARSE errors — `At line:N char:M` 137, `The string is missing the terminator`
 * 11, `not recognized as the name of a cmdlet` 6, nested-ScriptBlock 2. The
 * dominant single cause is nesting a whole `powershell -Command "…"` call
 * INSIDE shell_exec (26 rows): on Windows shell_exec already runs PowerShell,
 * so the inner `"` closes the outer `-Command` argument at the first quote and
 * everything after it is parsed as garbage.
 *
 * The prior hint set was macOS-only and actively WRONG on Windows — it told
 * Windows agents that `;` is "unreliable in this shell wrapper" when `;` is
 * PowerShell's normal statement separator. Platform-aware hints now diverge.
 */

/* [AME C477] Monster split: 3,407L → facade. All families live in ./shell-preflight/*.
 * This file keeps ONLY the two entry points + re-exports the full public surface.
 * Consumers (tool-executor, executor-desktop-core-family) require this path — unchanged. */

const { _stripQuoted, _dollarInsideDoubleQuotes, _platform } = require("./shell-preflight/cmd-utils");
// [r204] single rule source, shared with the r199 guard (see shell-metachar.js).
const { metacharRulesForCommand } = require("../util/shell-metachar");

// [r204 2026-11-04] Wording lives in the HOST, not the detector: the lib says WHICH
// rule fired, this table says what to run instead. A rule with no entry is skipped
// rather than shown with generic text. Every line below is Windows-specific truth,
// which is exactly why the wiring is gated to win32 (on darwin `head -5` is legal
// and hinting it would be a false lead). Cap = 2: a failure gets the two most useful

const { foreignShellText, isForeignShell, foreignShellHint } = require("./shell-preflight/foreign-shell");
const { _heredocVerdict } = require("./shell-preflight/heredoc-hints");
const { powershellHints, posixPowerShellHint } = require("./shell-preflight/powershell-hints");
const { _topLevelSegments, _isPythonStatement, _bashSyntaxTokenHint } = require("./shell-preflight/segments");
const { _curlSilenceToken, _selfSilencedStderrHint } = require("./shell-preflight/stderr-silence");
const { _existenceProbeHint } = require("./shell-preflight/existence-probe");
const { _findExecTerminatorHint } = require("./shell-preflight/find-exec");
const { _arithErrorHint } = require("./shell-preflight/arith-error");
const { _runsRemoteBox, _sshRemoteHint, _sshTransportHint, _connectRefusedHint } = require("./shell-preflight/ssh");
const {
  _commandRan,
  _stderrNamesStep,
  _benignStartupWarnings,
  _startupWarningHint,
  _emptySedRangeHint,
} = require("./shell-preflight/failure-basics");
const { _topLevelPipes, _pipeSwallowedUpstream } = require("./shell-preflight/pipes");
const { _osaScriptFile, _osaHint } = require("./shell-preflight/osa-hints");
const { moduleResolutionHint, nodeCheckMissingFileHint } = require("./shell-preflight/module-resolution");
const {
  _nullAfterDefaultGet,
  _pythonShapeHint,
  _jsonPathsInCmd,
  _jsonShapeOf,
  measuredJsonShape,
} = require("./shell-preflight/json-shape");
const {
  _iterTarget,
  _pythonShapeHintText,
  _stdinScriptSource,
  _stdinScriptLine,
  _stdinScriptHintText,
  _pyFormatCharHint,
} = require("./shell-preflight/python-traceback");
const {
  _pdfHeaderHint,
  _pdfHeaderHintText,
  _fileTracebackHit,
  _fileTracebackHintText,
  _inlineTracebackHit,
  _inlineTracebackHintText,
} = require("./shell-preflight/file-output-hints");
const { _missPathsInText, measuredMissingPath, _missingPathHintText } = require("./shell-preflight/missing-path");
const { isPolicyBlockResult } = require("./shell-preflight/policy-block");
const { classifyBashVarAssign } = require("./shell-preflight/bash-var-assign"); // [P3-208]
const { classifyHeredocScope } = require("./shell-preflight/heredoc-scope"); // [P3-211]
const { quoteBalanceHintText } = require("./shell-preflight/quote-balance");
const { _gitRepoHint } = require("./shell-preflight/git-repo");
const { _gitIgnoredAddHint } = require("./shell-preflight/git-ignored");
const { dnaRecallHint, bumpDnaStat } = require("./shell-preflight/dna-recall");
const { _grepRepeatLimitHint } = require("./shell-preflight/grep-repeat");
// [AME C637] attachShellHints moved to ./shell-preflight/attach-hints.js (byte-verbatim).
const { attachShellHints, _wireShellPreflightHints } = require("./shell-preflight/attach-hints");
_wireShellPreflightHints(shellPreflightHints); // closure injection (function decl is hoisted)

/**
 * [P3-184 2026-11-02] Every `&&` on this line sits inside a `for/while/until …
 * done` body?
 *
 * A loop body's `&&` chain does NOT own the shell's exit code — that is the
 * last command of the last iteration, or of a statement after `done`. Telling
 * the model "the `&&` chain ran, its exit code is the FIRST step that returned
 * non-zero" is unprovable there, so the `&&` shape hint stands down and the
 * probe / named-step / plain-exit-code readings take over.
 *

 * Deliberately textual (quote-stripped input, spans cut at `do`/`done`): the
 * goal is to WITHDRAW a claim, so a false negative only keeps the old hint.
 * @param {string} src quote-stripped command
 * @returns {boolean} true when loops exist and no `&&` escapes them
 */
function _onlyAmpersandsInsideLoop(src) {
  const spans = [];
  const open = /\b(?:for|while|until)\b[^;\n]*?\bdo\b/g;
  let m = open.exec(src);
  while (m) {
    const end = src.indexOf("done", m.index + m[0].length);
    if (end === -1) break;
    spans.push([m.index, end + 4]);
    open.lastIndex = end + 4;
    m = open.exec(src);
  }
  if (spans.length === 0) return false;
  const at = [];
  for (let i = src.indexOf("&&"); i !== -1; i = src.indexOf("&&", i + 2)) at.push(i);
  if (at.length === 0) return false;
  return at.every((i) => spans.some(([a, b]) => i >= a && i < b));
}

// [debt 2026-11-19 CC72->?] Boolean plumbing single-owners. Pure truthiness
// folds so shellPreflightHints reads as a hint pipeline, not an operator wall.
// _masked(...)  is EXACTLY `a || b || c` (first truthy wins / all-falsy -> false).
// _standDown(...) is EXACTLY `!a && !b && !c` (true only when every hit is absent).
function _masked(...hits) {
  return hits.some(Boolean);
}
function _standDown(...hits) {
  return hits.every((h) => !h);
}
// [debt 2026-11-19 CC72->bands] Shared preflight facts. `out` is the failure
// text verbatim ("" when absent); `bare` is cmd with quoted spans stripped.
function _preflightCtx(cmd, failureText) {
  return { out: typeof failureText === "string" ? failureText : "", bare: _stripQuoted(cmd) };
}

// Band 1 — one-way named diagnoses (each computed early and standing down the
// shape claims in band 3), exactly in original evaluation order.
function _earlyDiagnosisHints(cmd, ctx, hints) {
  const { out } = ctx;
  // ── Heredoc ────────────────────────────────────────────────────────────
  // [P3-40 2026-10-28] The old hint claimed "this shell wrapper does not
  // support heredocs". Fleet proof that this is FALSE: 20 rows in the two
  // Mini2 logs carried that exact hint, and 14 of them contained
  // `File "<stdin>", line N` python tracebacks — the body reached the
  // interpreter intact, line numbering and all, so the heredoc WORKED and the
  // failure was inside the script. (Re-verified live: `exec(…, {shell:
  // "/bin/bash"})` delivers heredocs even with stdin on /dev/null, because the
  // heredoc supplies its own stdin.) Telling those agents to abandon a working
  // transport is how a one-line bug became a retry loop.
  // Now the advice is read off the FAILURE TEXT: only claim the heredoc broke
  // when the shell actually said so.
  // [P3-88] An osascript diagnosis owns this failure: the shell ran fine, so
  // every shape claim below (heredoc, `;`, `&&`) is a wrong lead that costs a
  // turn apiece. Compute it first and withdraw them.
  const osaHit = _osaHint(cmd, out);
  if (osaHit) hints.push(osaHit.text);

  // [P3-168 2026-11-01 fleet audit] `fatal: not a git repository` is a statement
  // about WHICH directory git ran in, proved by git itself after walking that
  // directory and every parent up to `/`. The shape claims below then describe a
  // transport that demonstrably worked: 10 of the 26 fleet rows got the P3-79
  // "Fix THAT step (a missing file, a directory that is not a git repo, …)"
  // three-way menu and answered it by guessing another path in the SAME tree
  // (david: …/projects/source → …/missions/<id> → …/projects, all identical),
  // and 4 more got the `;` claim. Computed here so both stand down.
  const gitRepo = osaHit ? null : _gitRepoHint(cmd, out);
  if (gitRepo) hints.push(gitRepo.text);

  // [P3-99] A refused loopback connect IS the whole diagnosis, so it is computed
  // before every shape claim below and withdraws them: a `;` chain that printed
  // `---exit: 0` and then hit `curl exit 7` did NOT have a transport problem, and
  // telling it "split into ONE command per call" is how 5 Brian turns were spent
  // rewriting probes that already worked.
  const refused = _connectRefusedHint(cmd, out);
  if (refused) hints.push(refused);

  // [P3-102] Same reasoning one layer up: when the REAL failure is upstream of a
  // pipe, every shape claim below is a wrong lead (the `;` line told GraceRoy's
  // row to split a command that was fine) — so this diagnosis is computed early
  // and withdraws them too.
  const pipeSwallowed = refused ? null : _pipeSwallowedUpstream(cmd, out);
  if (pipeSwallowed) hints.push(pipeSwallowed);

  // [P3-118] Same rule one layer out: when the failing step is `ssh`, the `;` /
  // `&&` / heredoc / self-silenced claims below are all about the LOCAL wrapper,
  // while the failure lives on the far side of the connection. Computed early so
  // it withdraws them (12 hint-less-or-misleading Eric rows, last 200).
  // [P3-120] …and when the connection never opened, even the P3-118 text ("the
  // quoted output came from the ssh/WSL layer — act on that line") is too vague:
  // the line names a dead peer, not a fix. Computed here for the same reason.
  const sshTransport = _masked(osaHit, refused, pipeSwallowed) ? null : _sshTransportHint(cmd, out);
  if (sshTransport) hints.push(sshTransport);
  const sshHit = _masked(osaHit, refused, pipeSwallowed, sshTransport) ? null : _sshRemoteHint(cmd, out);
  if (sshHit) hints.push(sshHit);
  const sshAny = sshTransport || sshHit;

  // [P3-165 2026-11-01] The mirror image of the Windows branch above: a
  // PowerShell cmdlet typed at THIS machine's bash. bash answers
  // `<name>: command not found`, which matches no shape claim, so the failure
  // either went out bare (Brian's pipe-only row: ZERO hints) or — worse —
  // carried only the `;` claim, which told the model to SPLIT a command whose
  // line shape was never the problem (it split, and failed identically 7 ms
  // later). Computed before the shape claims so they stand down, exactly like
  // P3-88/P3-99/P3-102/P3-118/P3-123/P3-144: a diagnosis that names the
  // dialect owns the failure.
  const posixPs = _masked(osaHit, refused, pipeSwallowed, sshAny) ? null : posixPowerShellHint(cmd, out);
  if (posixPs) hints.push(posixPs);

  // [P3-123] Computed before every shape claim below: a startup warning proves
  // nothing about the transport, so heredoc / `;` / `&&` accusations must stand
  // down (they sent Eric to rewrite a heredoc that had already written its file).
  const startupWarn = _masked(osaHit, refused, pipeSwallowed, sshAny) ? null : _benignStartupWarnings(out);
  if (startupWarn) hints.push(_startupWarningHint(startupWarn, cmd));

  // [P3-177 2026-11-02] A KILLED command produced no verdict: `kill` cut it off
  // mid-run, so every symptom in the captured partial output is evidence of how
  // far it got, never the cause. Computed here (before the heredoc and
  // missing-path families) because those two were the last ones still blaming a
  // command the timeout had already killed — the `;` and `&&` claims have gated
  // on `timedOut` since P3-79/P3-63, these two never did.
  // Measured on the fleet sample (6 agents × 200 rows, 120 kill rows): 2 carried
  // a kill plus a PARTIAL `cat: <log>: No such file or directory`, and the
  // preflight answered "path does not exist — verify with list_directory on the
  // parent dir … paths in memories may be stale" (David 2026-10-28T05:39:53Z,
  // GraceRoy 2026-11-01T20:47:30Z). That path was the log the killed script was
  // still writing, so both turns were sent to audit a path instead of the one
  // thing that fixes a 70/120 s ceiling: background the command.
  const timedOut = /Command timed out after|killed after \d+/i.test(out);

  // [P3-185 2026-11-02 fleet audit] `The following paths are ignored by one of
  // your .gitignore files:` after `git add`. 14 fleet rows, 6 agents, and every
  // one of them got the P3-79 three-way menu instead of the fact git printed:
  // David re-selected the `deploy/chat-web/…` pathspec three times in 36 min
  // (11:32→12:08), HugoDay hit `docs/` twice and `backups/` twice, Fay hit
  // `backups/` twice. Measured on this host: `git add docs/b.json src.js
  // deploy/other.js` → exit 1, tracked+ordinary paths STAGED, untracked ignored
  // path skipped, and a `git commit` on its own then succeeds. So the add did
  // its job; the exit 1 killed the `&&` chain before the commit. Computed here
  // so the `;` / `&&` shape claims and the P3-79 catch-all stand down.
  const gitIgnored = _masked(osaHit, refused, pipeSwallowed, sshAny, timedOut) ? null : _gitIgnoredAddHint(cmd, out);
  if (gitIgnored) hints.push(gitIgnored.text);

  Object.assign(ctx, { osaHit, gitRepo, refused, pipeSwallowed, sshAny, posixPs, startupWarn, timedOut, gitIgnored });
}

// Band 2 — heredoc verdict + named-failure families (find-exec, grep/sed repeat
// cap, bash arithmetic, existence probes) + the chain-fact scalars band 3 gates on.
function _namedFailureFamilyHints(cmd, ctx, hints) {
  const { out, bare } = ctx;
  const hasHeredoc = /<<\s*-?\s*['"]?[A-Za-z_]/.test(bare);
  // [P3-106] A `syntax error near unexpected token` means bash parsed the line
  // and refused it: NOTHING ran. Every `;`/`&&`/heredoc shape claim below would
  // then be advice about a transport that was never exercised, so this is
  // computed first and withdraws them (fleet: 17 rows, 4 agents, all misled).
  const syntaxTok = _masked(ctx.osaHit, ctx.refused, ctx.pipeSwallowed, hasHeredoc)
    ? null
    : _bashSyntaxTokenHint(cmd, out);
  if (syntaxTok) hints.push(syntaxTok);

  if (hasHeredoc && _standDown(ctx.osaHit, ctx.sshAny, ctx.startupWarn, ctx.timedOut)) {
    const verdict = _heredocVerdict(out, cmd);
    if (verdict.state === "broke") {
      hints.push(
        "the heredoc BODY never terminated (the shell said so) — the delimiter line must repeat the opening word exactly, alone on its line. Write the script with the save_file tool, then execute it (e.g. `python3 /path/script.py`).",
      );
    } else if (verdict.state === "ran") {
      const where = verdict.line
        ? ` (\`${verdict.target && verdict.target !== "<stdin>" ? verdict.target : "<stdin>"}\` line ${verdict.line})`
        : verdict.target && verdict.target !== "<stdin>"
          ? ` (it ran \`${verdict.target}\`)`
          : "";
      hints.push(
        `the heredoc body DID reach the interpreter${where} — the transport worked, the error is INSIDE the script. Fix that line; if you need several passes, \`save_file\` it first so you can edit in place instead of resending the whole body.`,
      );
    } else {
      hints.push(
        "multi-line heredocs are the most brittle shape here — a body that never terminates, or that mixes quotes, fails with confusing errors. For anything longer than a couple of lines, write it with `save_file` and run the file (`python3 /path/script.py`).",
      );
    }
  }

  // `;` multi-statement lines — unstable on this wrapper (macOS evidence:
  // `ls … ; echo …` and `cat …; md5 …` both failed 2026-09-21..25).
  // [P3-37] NOT when a heredoc is present: a `;` inside the heredoc BODY is just
  // script text, and "split into one command per call" would be advice to break
  // the one call that must stay whole.
  // [P3-63 2026-10-29] …but NOT when the failure text proves the command ran:
  // a `;` chain that printed its statements worked, and "unreliable" is the
  // kind of false claim that sends the model to rewrite correct shell.
  // [P3-79 2026-10-29] …and NOT when the child's own stderr names the broken
  // step: a `;` chain that printed `fatal: not a git repository` delivered its
  // output fine, and "unreliable transport" sends the model to rewrite shell
  // that already worked. A timeout is likewise not a shape problem.
  const ranOk = _commandRan(out);
  const namedStep = !ctx.startupWarn && _stderrNamesStep(out);
  // [P3-184 2026-11-02] A `&&` chain that lives INSIDE a `for/while … done`
  // body is not the thing that owns the exit code: the loop's status is the
  // last command of the last iteration (or of a statement after `done`), so
  // "its exit code is the FIRST step that returned non-zero" is a claim the
  // wrapper text cannot support. Fay 2026-11-02T00:26:42.379Z hit both this and
  // P3-86 on one row:
  //   `for f in …; do [ -f "$f" ] && echo … && python3 -c "…" 2>/dev/null; done; echo …; ls -d …`
  //   → the model was told the chain owned the code AND that it had thrown the
  //     diagnostic away; neither was true (the trailing `ls -d` owned it).
  const chainInLoop = _onlyAmpersandsInsideLoop(bare);
  // [P3-149 2026-11-01] Computed BEFORE the shape claims and before P3-86: when
  // every `2>/dev/null` on the line sits on a read-only existence probe, the
  // deleted stderr is `No such file or directory` — a string the empty output
  // already implies. P3-86's "drop THAT ONE token and re-run" then buys a full
  // round-trip to learn nothing, and the `;`/`&&` shape claims describe a
  // transport that worked (23 fleet rows / 14 h, 20 of them misled this way).
  const probeHit = _masked(ctx.osaHit, ctx.refused, ctx.sshAny, ctx.startupWarn, syntaxTok, ctx.timedOut)
    ? null
    : _existenceProbeHint(cmd, out);
  // [P3-150 2026-11-01] `find: -exec: no terminating ";" or "+"` — find's own
  // stderr, quoting `";"`, is the whole diagnosis and the P3-79 catch-all does
  // not survive it: 5 HugoDay rows in 90 s (23:15:24..44) were the same `\";`
  // terminator rewritten, because no hint ever said the shell ate it. Computed
  // before the shape claims so they stand down — and the fix is one token.
  const findExec = _masked(
    ctx.osaHit,
    ctx.refused,
    ctx.pipeSwallowed,
    ctx.sshAny,
    syntaxTok,
    ctx.startupWarn,
    ctx.timedOut,
  )
    ? null
    : _findExecTerminatorHint(cmd, out);
  if (findExec) hints.push(findExec);
  // [P3-173 2026-11-02] `maximum repetition exceeds 255` — BSD grep/sed cap the
  // repeat count at 255 for BRE *and* ERE, and the P3-79 catch-all cannot say
  // that: 6 Fay/GraceRoy rows got "read the stderr and fix that step", and Fay
  // re-typed the identical `sed 's/\(.\{300\}\)…'` 46 minutes later. Computed
  // before the shape claims so `;`/`&&` accusations stand down for a named
  // failure (same one-way rule as P3-150/P3-168).
  const grepRepeat = _masked(
    ctx.osaHit,
    ctx.refused,
    ctx.pipeSwallowed,
    ctx.sshAny,
    syntaxTok,
    ctx.startupWarn,
    ctx.timedOut,
  )
    ? null
    : _grepRepeatLimitHint(cmd, out);
  if (grepRepeat) hints.push(grepRepeat);
  // [P3-176 2026-11-02] `syntax error in expression (error token is "…")` —
  // bash 3.2 refusing a NON-NUMERIC value inside `$(( ))` (a lock file holding
  // `<epoch> <label>`, or a float millisecond stamp). 6 fleet rows / 2 agents /
  // one evening, and every one got the `;`-is-unreliable hint: GraceRoy rewrote
  // the same maths 4× in 27 min and HugoDay re-sent `$(( NOW*1000 - BEAT ))`
  // 75 min later. bash names the exact token, so the shape claims are the wrong
  // lead by construction — same one-way rule as P3-150/P3-168/P3-173.
  const arithErr = _masked(
    ctx.osaHit,
    ctx.refused,
    ctx.pipeSwallowed,
    ctx.sshAny,
    syntaxTok,
    ctx.startupWarn,
    ctx.timedOut,
  )
    ? null
    : _arithErrorHint(cmd, out);
  if (arithErr) hints.push(arithErr);

  Object.assign(ctx, {
    hasHeredoc,
    syntaxTok,
    ranOk,
    namedStep,
    chainInLoop,
    probeHit,
    findExec,
    grepRepeat,
    arithErr,
  });
}

// Band 3 — the shape claims (`;` / `&&`) with their truthful variants, plus the
// P3-79 named-step catch-all. Every gate is the original conjunction, folded.
function _shapeClaimHints(ctx, hints) {
  const {
    osaHit,
    refused,
    pipeSwallowed,
    sshAny,
    hasHeredoc,
    ranOk,
    namedStep,
    timedOut,
    syntaxTok,
    startupWarn,
    probeHit,
    findExec,
    grepRepeat,
    arithErr,
    posixPs,
    gitRepo,
    gitIgnored,
    chainInLoop,
    bare,
  } = ctx;
  if (
    !osaHit &&
    !refused &&
    !pipeSwallowed &&
    !sshAny &&
    !hasHeredoc &&
    !ranOk &&
    !namedStep &&
    !timedOut &&
    !syntaxTok &&
    !startupWarn &&
    !probeHit &&
    !findExec &&
    !grepRepeat &&
    !arithErr &&
    !posixPs &&
    !gitRepo &&
    !gitIgnored &&
    /;/.test(bare)
  ) {
    hints.push("`;` multi-statement lines are unreliable in this shell wrapper — split into ONE command per call.");
  }

  // Long `&&` chain — a single failing step reports the whole chain as
  // failed, hiding which step broke (evidence: 2026-09-25..10-01 chains
  // failed because one ENOENT `ls` killed the rest).
  if (
    !osaHit &&
    !refused &&
    !pipeSwallowed &&
    !sshAny &&
    !syntaxTok &&
    !startupWarn &&
    !probeHit &&
    !findExec &&
    !grepRepeat &&
    !arithErr &&
    !posixPs &&
    !gitRepo &&
    !gitIgnored &&
    (bare.match(/&&/g) || []).length >= 2 &&
    !chainInLoop &&
    !timedOut
  ) {
    // [P3-63] Truthful variant when the output proves the chain ran: the code
    // belongs to the first non-zero step, and everything before it DID run.
    // [P3-79] Second truthful variant: the child's stderr already NAMES the
    // step — splitting is then useless and drops the `cd` the later steps need.
    hints.push(
      ranOk
        ? "the `&&` chain ran — its exit code is the FIRST step that returned non-zero, and every step before it succeeded (their output is above). Read that output first: a `grep` with no match or a false `[ … ]` test is a normal non-zero, so re-running the same text will not change it."
        : namedStep
          ? "the `&&` chain stopped at the step whose stderr is quoted above — that line names it, and every step before it succeeded. Fix THAT step (a missing file, a directory that is not a git repo, a refused connection); re-splitting the call will not change it, and splitting would drop the `cd` the later steps rely on."
          : "in a `&&` chain, ANY failing step fails the whole chain and hides which one broke — split into separate calls.",
    );
  }

  // [P3-79] If every shape claim above was withdrawn for a named failure, say
  // the true thing instead of going silent (ZERO silent failures).
  if (namedStep && !ranOk && hints.length === 0) {
    hints.push(
      "this command DID run and the stderr above names what failed — that message is the actionable one: read it and fix that step rather than re-sending the same shell.",
    );
  }

  // [P3-86 2026-10-29] …and when the empty stderr is the agent's OWN redirect,
}

// Band 4 — self-silenced stderr (P3-86/P3-202), last-resort P3-63, `~`
// assignment, and the empty sed-range tail.
function _silenceAndTailHints(cmd, ctx, hints) {
  const { out, bare } = ctx;
  // say so BEFORE the P3-63 catch-all: "read the output above" is unusable
  // advice once the output above is the one thing the caller deleted.
  // [P3-124 2026-10-31] Withdrawn in two cases where that accusation is false:
  //  (1) `osaHit` — a runtime diagnosis (osascript -1700/-10006) already NAMED
  //      the cause and says re-sending cannot fix it. P3-86 then appended "drop
  //      THAT ONE token and re-run the same command", the model obeyed, and
  //      GraceRoy re-sent the identical bytes 23 s later (2026-10-30T06:40:37Z →
  //      06:41:00Z) for the same -1700. Two hints, one of them wrong.
  //  (2) a stderr redirect into a real file — the diagnostic was relocated, not
  //      deleted, so name the file instead of asking for a re-run.
  // [P3-149] …and stands down entirely when the suppressor was a read-only
  // probe: "the cause is in the message you deleted" is false there, because
  // the message is the absence the probe just proved.
  if (ctx.probeHit) hints.push(ctx.probeHit);
  // [P3-176 2026-11-02] …and stands down for the three families whose OWN
  // diagnosis came from the child's visible stderr (find-exec, grep/sed repeat
  // cap, bash arithmetic). "no stderr because your own `2>/dev/null`" is then
  // doubly false: the stream we were told about IS the one that answered, and
  // its advice ("drop that token and re-run") repeats the re-run the loud hint
  // just forbade. Measured: HugoDay 2026-11-01T20:11:50Z got both blocks on one
  // row, the arithmetic one correct and the `2>/dev/null` one (on an unrelated
  // python line) telling it to send the identical bytes again.
  const selfSilenced =
    ctx.refused || ctx.sshAny || ctx.osaHit || ctx.probeHit || ctx.arithErr || ctx.findExec || ctx.grepRepeat
      ? null
      : _selfSilencedStderrHint(cmd, out);
  if (selfSilenced && selfSilenced.file) {
    hints.push(
      `this failure says \`no stderr\` because your OWN redirect moved the child's stderr into \`${selfSilenced.file}\` — the wrapper only captures the streams it still owns, so stderr arrived empty and only the exit code survived. ` +
        `The diagnostic was WRITTEN to that file, not deleted: \`tail -n 40 ${selfSilenced.file}\` (or \`grep -n -i 'error\\|traceback\\|failed' ${selfSilenced.file}\`) and act on that line. ` +
        `Re-running the same command overwrites the same file and shows you the same empty output, so read it first.`,
    );
  } else if (selfSilenced && selfSilenced.count > 1) {
    // [P3-202 2026-11-02] The P3-86 advice presumes ONE suppressor, on the step
    // that broke. With N of them the model cannot tell which to drop. Fleet rows
    // (1200 shell rows, 6 agents, replayed): of the 28 rows where P3-86 fires,
    // **19 silence 2–5 steps** — DavidParker 2026-11-01T17:54:08Z
    // (`… && git -C desktop branch --show-current 2>/dev/null && git -C desktop
    // log … 2>/dev/null && … 2>/dev/null && … 2>/dev/null`) and Fay
    // 2026-11-01T06:08:08Z (5×) both got "drop THAT ONE token" for a token that
    // does not exist — dropping any one of four leaves three still deleting the
    // message, so the identical blank failure returns. Name the count, refuse to
    // pretend the failing step is identifiable, and give a recipe that recovers
    // every suppressed stream in a single re-run.
    hints.push(
      `this failure says \`no stderr\` because your OWN command throws stderr away in **${selfSilenced.count}** places (\`${selfSilenced.token}\` ×${selfSilenced.count}). ` +
        `That is more than one, so there is no single token to drop: the failing step is unidentified and removing any one of them leaves the other ${selfSilenced.count - 1} deleting its message. ` +
        `Re-run ONCE with EVERY version of that redirect replaced by \`2>>/tmp/step.err\` (stdout stays parseable, nothing is deleted), then \`grep -n . /tmp/step.err\` — whatever lands there names the step that broke. ` +
        `Splitting the chain into separate calls works too: the first call that returns non-zero is the one whose stderr you were throwing away.`,
    );
  } else if (selfSilenced) {
    hints.push(
      `this failure says \`no stderr\` because your OWN command threw it away (\`${selfSilenced.token}\`). ` +
        "The failing step's diagnostic went to /dev/null, so only the exit code survived" +
        (ctx.ranOk ? " (the command DID run — this is the last step's own status)" : "") +
        ": drop THAT ONE token and re-run the same command with everything else unchanged — the cause is in the message you deleted. " +
        "If you suppressed stderr only to keep stdout parseable, use `2>&1` instead (keeps both, changes no exit code).",
    );
  }

  // [P3-63] Last resort for the same shape: the wrapper said only "Exit code
  // N", nothing above matched, and the plain reading is that the command ran
  // and returned non-zero. Without this the model gets a bare failure and
  // retries blind (the P3-50 white-turn pattern).
  if (ctx.ranOk && hints.length === 0) {
    hints.push(
      "this command DID run — the exit code is simply the last command's own status (a `grep` with no match, a false `[ … ]` test, `diff` on differing files all exit non-zero by design). Nothing here is a quoting or wrapper problem: read the output above and act on it instead of re-sending the same text.",
    );
  }

  // `~` on the right side of a variable assignment is NOT expanded by bash.
  if (/=\s*~\/|\bexport\s+\w+=~\//.test(bare)) {
    hints.push("`~` is NOT expanded on the right side of assignments — use `$HOME` or an absolute path.");
  }

  // Empty `$(…)` → malformed sed range (P3-43). Uses the RAW cmd: the
  // substitution lives inside the quotes that `bare` strips.
  const emptyRange = _emptySedRangeHint(cmd, out);
  if (emptyRange) hints.push(emptyRange);
}

// Thin orchestrator — evaluation order and hint push order are byte-identical
// to the pre-band function; only the plumbing moved into the band helpers.
function shellPreflightHints(cmd, opts, failureText) {
  if (typeof cmd !== "string" || cmd.length === 0) return [];
  const platform = _platform(opts);
  // On Windows the whole bash-shaped hint set below is noise or actively
  // wrong (`;` is PowerShell's normal separator, heredocs never reach a
  // POSIX shell), so the PowerShell set fully replaces it.
  if (platform === "win32") return powershellHints(cmd);
  const ctx = _preflightCtx(cmd, failureText);
  const hints = [];
  _earlyDiagnosisHints(cmd, ctx, hints);
  _namedFailureFamilyHints(cmd, ctx, hints);
  _shapeClaimHints(ctx, hints);
  _silenceAndTailHints(cmd, ctx, hints);
  return hints;
}

module.exports = {
  shellPreflightHints,
  powershellHints,
  posixPowerShellHint,
  attachShellHints,
  moduleResolutionHint,
  nodeCheckMissingFileHint,
  foreignShellText,
  isForeignShell,
  _stripQuoted,
  _stdinScriptSource,
  _pyFormatCharHint,
  _fileTracebackHit,
  _inlineTracebackHit,
  _inlineTracebackHintText,
  _pdfHeaderHint,
  _osaHint,
  _osaScriptFile,
  _topLevelPipes,
  _pipeSwallowedUpstream,
  measuredJsonShape,
  measuredMissingPath,
  _missingPathHintText,
  _missPathsInText,
  _jsonPathsInCmd,
  _jsonShapeOf,
  _nullAfterDefaultGet,
  _connectRefusedHint,
  _curlSilenceToken,
  _bashSyntaxTokenHint,
  _gitRepoHint,
  _gitIgnoredAddHint,
  _isPythonStatement,
  _topLevelSegments,
  _runsRemoteBox,
};
