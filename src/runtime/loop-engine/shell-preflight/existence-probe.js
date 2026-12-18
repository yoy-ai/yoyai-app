/**
 * Index one past the `)` closing the `(` at `open` — nesting- and quote-aware.
 * Single owner: `_stripParens`, `_cmdSubs` and `_substitutions` each carried a
 * byte-identical copy of this scan, so a quote-handling fix had to be made 3x.
 * @param {string} text source
 * @param {number} open index of the opening `(`
 * @returns {number} index past the closer, or -1 when the span never closes
 */
function _balancedEnd(text, open) {
  let depth = 1;
  let q = null;
  for (let j = open + 1; j < text.length && depth > 0; j += 1) {
    const ch = text[j];
    if (q) {
      if (ch === "\\" && q === '"') j += 1;
      else if (ch === q) q = null;
      continue;
    }
    if (ch === "'" || ch === '"') q = ch;
    else if (ch === "(") depth += 1;
    else if (ch === ")") depth -= 1;
    if (depth === 0) return j + 1;
  }
  return -1;
}

/**
 * shell-preflight/existence-probe.js — [P3-149 2026-11-01] `Exit code 1 with no
 * stderr` where the failing step is an EXISTENCE PROBE the caller silenced on
 * purpose.
 *
 * P3-86 taught the model to "drop THAT ONE token and re-run the same command —
 * the cause is in the message you deleted". That is right when the deleted line
 * was `tesseract: missing traineddata` or `curl: (7) Failed to connect`. It is
 * useless when the deleted line is `ls: …: No such file or directory`, because
 * the empty output ALREADY answered the question the agent asked: "does this
 * path exist?" → no. The model pays a full round-trip to learn a string it had
 * already deduced, and the P3-50 white-turn loop restarts.
 *
 * Fleet evidence (local failure logs, 14 h window 2026-10-31T09:31Z..23:31Z,
 * Brian + DavidParker, `error` starting with `Exit code 1 with no stderr`):
 * 23 rows, 20 of them carrying P3-86's "drop THAT ONE token" text; in every one
 * of those the suppressor sat on a read-only probe:
 *   Brian 2026-10-31T12:12:09Z
 *     `ls -la …/missions/m-mvvw90pj/; cat …/ledger.json 2>/dev/null | head -80;
 *      tail -40 …/journal.md 2>/dev/null`
 *     → the `ls` above already shows ledger.json/journal.md are not in that dir.
 *   DavidParker 2026-10-31T12:47:34Z `ls ~/YOY/deploy-main/scripts/w291-phone-qa.js 2>/dev/null && head -30 …`
 *   DavidParker 2026-10-31T20:17:12Z `ls -lt …/m-chatlink-rnd-20261024/ | head -15; echo "====="; head -80 …/PLAN.md 2>/dev/null`
 *   Brian 2026-10-31T14:01:31Z `for f in ~/YOY/logs/charles*.log …; do [ -f "$f" ] && echo …; done`
 *     → no charles log exists; the loop's own guard is the exit code.
 *
 * Contract (additive; the caller uses this to WITHDRAW, never to add):
 *  1. Fires only when the wrapper itself said `with no stderr` and nothing
 *     timed out / was blocked — same gate as P3-86.
 *  2. Fires only when EVERY `2>/dev/null` on the line sits on a read-only
 *     existence probe. One `python3 x.py 2>/dev/null` anywhere → the deleted
 *     diagnostic could be real → return null and leave P3-86 in charge.
 *  3. stderr relocated into a real file is P3-124's case → return null.
 *  4. The advice is "act on the absence", never "re-run": a probe's exit code
 *     is its answer, and re-sending the line can only reproduce it.
 */
const { _stderrFileRedirect } = require("./stderr-silence");

/** Verbs whose ONLY output is "here is what exists / here are the bytes". */
const _PROBE_VERBS = new Set([
  "ls",
  "cat",
  "head",
  "tail",
  "stat",
  "file",
  "which",
  "type",
  "readlink",
  "md5",
  "md5sum",
  "shasum",
  "wc",
  "du",
  "test",
  "[",
]);

/** `git` is read-only for these subcommands (no index/worktree mutation). */
const _READONLY_GIT = new Set([
  "rev-parse",
  "reflog",
  "log",
  "status",
  "show",
  "branch",
  "cat-file",
  "merge-base",
  "ls-files",
  "describe",
  "remote",
  "diff",
]);

/** Any of these means the statement can WRITE → its stderr matters. */
const _SIDE_EFFECT =
  /\b(?:tee|rm|mv|cp|mkdir|touch|chmod|chown|chgrp|ln|dd|truncate|install)\b|(?:^|\s)-delete\b|(?:^|\s)-exec\b/;

/** A stdout redirect into a real file (not /dev/null) also hides the result. */
const _REAL_STDOUT_WRITE = /(?:^|[^0-9&>])>>?\s*(?!\/dev\/null\b|&\d)\S/;

const _STDERR_NULL = /(?:2|&)\s*>>?\s*\/dev\/null/;

/**
 * Length of the statement separator starting at `src[i]`, for depth-0 chars
 * only: 2 for `&&`/`||`, 1 for `;`/newline/`|`, 0 when not a separator
 * (a lone `&` returns 0 — it falls through and lands in the buffer, as before).
 * Single owner: `_statements` carried this test inline as three boolean chains
 * (the `||`-chain alone was 3 nested booleans), which pushed its Cognitive
 * Complexity to 34 over the 30 allowed.
 * @param {string} src raw command
 * @param {number} i index of the candidate separator
 * @returns {number} separator length in chars, 0 when none starts here
 */
function _separator(src, i) {
  const ch = src[i];
  if (ch === ";" || ch === "\n") return 1;
  if (ch === "&" && src[i + 1] === "&") return 2;
  if (ch === "|") return src[i + 1] === "|" ? 2 : 1;
  return 0;
}

/**
 * Split a line into command-position statements, quote- and `$()`-aware.
 * Separators: `;` newline `&&` `||` `|`. Text inside `$( … )` / `( … )` is kept
 * in the outer statement (depth guard) and returned separately via `inner`.
 * @param {string} src raw command
 * @returns {{text:string, inner:string[]}[]} statements in source order
 */
function _statements(src) {
  const out = [];
  let q = null;
  let buf = "";
  let depth = 0;
  let i = 0;
  const push = (sep) => {
    const text = buf.trim();
    if (text) {
      const inner = [];
      for (const m of _substitutions(text)) inner.push(..._statements(m));
      out.push({ text, inner, sep: sep || "" });
    }
    buf = "";
  };
  while (i < src.length) {
    const ch = src[i];
    if (q) {
      buf += ch;
      if (ch === "\\" && q === '"' && i + 1 < src.length) {
        buf += src[i + 1];
        i += 2;
        continue;
      }
      if (ch === q) q = null;
      i += 1;
      continue;
    }
    if (ch === "'" || ch === '"') {
      q = ch;
      buf += ch;
      i += 1;
      continue;
    }
    if (ch === "\\") {
      buf += ch + (src[i + 1] || "");
      i += 2;
      continue;
    }
    if (ch === "(") {
      depth += 1;
      buf += ch;
      i += 1;
      continue;
    }
    if (ch === ")") {
      if (depth > 0) depth -= 1;
      buf += ch;
      i += 1;
      continue;
    }
    if (depth === 0) {
      const sepLen = _separator(src, i);
      if (sepLen > 0) {
        push(src.slice(i, i + sepLen));
        i += sepLen;
        continue;
      }
    }
    buf += ch;
    i += 1;
  }
  push();
  return out;
}

/**
 * A statement's text with every balanced `( … )` / `$( … )` span removed — the
 * part whose `2>/dev/null` belongs to THIS statement.
 * @param {string} text statement text
 * @returns {string} text without substitution bodies
 */
function _stripParens(text) {
  let out = "";
  for (let i = 0; i < text.length; i += 1) {
    if (text[i] !== "(") {
      out += text[i];
      continue;
    }
    const end = _balancedEnd(text, i);
    out += " ";
    if (end < 0) break; // unclosed span swallowed the rest — as before
    i = end - 1;
  }
  return out;
}

/**
 * Bodies of `$( … )` COMMAND substitutions inside `text` (arithmetic `$(( … ))`
 * is skipped as a command but scanned for nested `$( … )`).
 * @param {string} text source
 * @returns {string[]} command bodies
 */
function _cmdSubs(text) {
  const found = [];
  for (let i = 0; i + 1 < text.length; i += 1) {
    if (text[i] !== "$" || text[i + 1] !== "(") continue;
    if (text[i + 2] === "(") continue; // arithmetic header — keep scanning inside
    const start = i + 2;
    const end = _balancedEnd(text, i + 1);
    if (end > 0) found.push(text.slice(start, end - 1));
    i = end > 0 ? end - 1 : text.length - 1;
  }
  return found;
}

/**
 * Bodies of balanced `$( … )` / `( … )` spans inside one statement.
 * @param {string} text statement text
 * @returns {string[]} inner command text
 */
function _substitutions(text) {
  const found = [];
  for (let i = 0; i < text.length; i += 1) {
    if (text[i] !== "(") continue;
    const bodyStart = i + 1;
    const end = _balancedEnd(text, i);
    if (end > 0) {
      const body = text.slice(bodyStart, end - 1);
      // [P3-192] `$(( … ))` is ARITHMETIC, not a command list: its body is
      // `NOW - 1793596315`, so `_asProbe("( NOW - $(cat lock) )")` answered null
      // and the whole P3-149 hint bailed out — silently. That is how GraceRoy's
      // 3 later re-checks (`echo $(( $(date +%s) - $(cat /tmp/group_ame_lock
      // 2>/dev/null || echo 0) ))`) fell through to P3-86's "drop THAT ONE
      // token and re-run", the exact advice that restarts the loop. Skip the
      // span — unless it silenced a redirect, in which case the deleted
      // diagnostic could be real and the conservative bail must stand.
      const arith = text[i - 1] === "$" && body.startsWith("(");
      if (arith) {
        // `$(( … ))` bodies are arithmetic: only the `$( … )` commands inside
        // them can hide stderr, so surface exactly those to the silence audit.
        for (const sub of _cmdSubs(body)) for (const st of _statements(sub)) found.push(st.text);
      } else {
        found.push(body);
      }
    }
    i = end > 0 ? end - 1 : text.length - 1;
  }
  return found;
}

/** Whitespace tokens, keeping quoted runs intact. */
function _tokens(text) {
  return String(text).match(/'(?:[^']*)'|"(?:[^"\\]|\\.)*"|\S+/g) || [];
}

/**
 * Is this statement a read-only existence probe (no write, no side effect)?
 * @param {string} text one statement
 * @returns {{verb:string, target:string}|null} parsed probe or null
 */
function _asProbe(text) {
  const toks = _tokens(text);
  let idx = 0;
  // skip `do`/`then`/`else` lead-ins and leading VAR=value assignments
  while (idx < toks.length && /^(?:do|then|else|\{)$|^[A-Za-z_][A-Za-z0-9_]*=/.test(toks[idx])) idx += 1;
  if (idx >= toks.length) return null;
  const head = toks[idx].replace(/^.*\//, "").replace(/^["']|["']$/g, "");
  let verb = head;
  if (head === "git") {
    const sub = toks.slice(idx + 1).find((t) => !t.startsWith("-"));
    if (!sub || !_READONLY_GIT.has(sub.replace(/^["']|["']$/g, ""))) return null;
    verb = `git ${sub}`;
  } else if (!_PROBE_VERBS.has(head)) {
    return null;
  }
  if (_SIDE_EFFECT.test(text) || _REAL_STDOUT_WRITE.test(text)) return null;
  const target = _probeTarget(toks.slice(idx + 1));
  return { verb, target };
}

/**
 * The path a probe asked about: the last non-flag, non-redirect argument.
 * `[ -f X ]` / `[ -n "$X" ]` are read as their tested operand.
 * @param {string[]} args tokens after the verb
 * @returns {string} bare path ("" when the probe tests no path)
 */
function _probeTarget(args) {
  const keep = args
    .filter((t) => !/^["']?-{1,2}[\w-]*["']?$/.test(t))
    .filter((t) => !/^\d*>>?/.test(t) && !/^&\d$/.test(t))
    .filter((t) => !/^["']?\/dev\/null["']?$/.test(t) && !/^["']?\]?["']?$/.test(t))
    .map((t) => t.replace(/^["']|["']$/g, ""));
  return keep.length ? keep[keep.length - 1] : "";
}

/**
 * `for f in <glob>; do [ -f "$f" ] && …; done` — the loop's guard IS the exit
 * code. Nothing was broken; the glob matched nothing.
 * @param {string} src raw command
 * @returns {{target:string}|null} the guarded test, or null
 */
function _guardLoop(src) {
  if (!/\bfor\s+\w+\s+in\b/.test(src) || !/\bdone\s*$/.test(src.trim())) return null;
  const m = /\[\s+-(?:[fderxs])\s+("[^"]*"|'[^']*'|\S+)\s*\]/.exec(src);
  if (!m) return null;
  return { target: m[1].replace(/^["']|["']$/g, "") };
}

/**
 * [P3-192 2026-11-02] Who owns the exit code of a pure `&&` chain that printed
 * NOTHING? The first statement — because bash short-circuits on its failure and
 * no later `echo`/`date`/`cat` ever ran. That is decidable, and it is the one
 * thing the P3-149 text never said: it named the probes but left "which step"
 * open, so a lock-check loop kept re-phrasing the TAIL of a chain whose HEAD
 * was already false.
 *
 * Fleet evidence (local failure logs 2026-10-28T13:11Z..2026-11-02T05:11Z):
 * GraceRoy 8 rows over 7.5 h, every one the same AME shift-lock probe:
 *   2026-11-01T14:16:18Z `ls -la /tmp/group_ame_lock 2>/dev/null && echo "--- AGE ---"
 *     && echo $(( $(date +%s) - $(cat /tmp/group_ame_lock) )) && …`
 *   14:49:15Z, 14:54:36Z, 17:02:00Z, 17:14:24Z, 19:43:03Z, 20:19:36Z, 21:43:05Z
 *   → each reply was `Exit code 1 with no stderr. No output.` plus the P3-149
 *     text (and sometimes P3-79's "split into separate calls"), so she rewrote
 *     the arithmetic and the echo labels — anything but the `ls` — while the
 *     answer (no lock file → no AME shift lock held) sat in the exit code.
 * Splitting costs MORE turns than the chain did, so P3-79's advice is withdrawn
 * here too: the chain's shape was never the problem.
 *
 * @param {string} src raw command
 * @returns {{verb:string, target:string}|null} the chain's first silenced probe, or null
 */
function _ampChainOwner(src) {
  const stmts = _statements(src);
  if (stmts.length < 2) return null;
  // A loop/heredoc body is not a `&&` chain we can attribute (P3-184's rule).
  if (stmts.some((s) => /^(?:for|while|until|do|done|then|else|fi|case|esac)\b/.test(s.text))) return null;
  // Every join must be `&&` — a `;` chain keeps running after a failure, so its
  // empty output does not tell us which statement owned the exit code.
  for (let k = 0; k < stmts.length - 1; k += 1) if (stmts[k].sep !== "&&") return null;
  const head = stmts[0];
  if (!_STDERR_NULL.test(_stripParens(head.text))) return null;
  const probe = _asProbe(head.text);
  if (!probe) return null;
  // P3-149's veto still applies line-wide: one silenced REAL command (`python3
  // … 2>/dev/null` inside a `$(( … ))`, say) means the deleted diagnostic could
  // be the actual cause, and the head is then only a guess.
  const all = [];
  const walk = (list) => {
    for (const s of list) {
      const own = _stripParens(s.text);
      if (_STDERR_NULL.test(own)) all.push(own);
      walk(s.inner);
    }
  };
  walk(stmts);
  if (all.some((t) => !_asProbe(t))) return null;
  return probe;
}

/**
 * The corrective hint for a silenced existence probe, or null to stay silent.
 * @param {string} cmd raw shell command
 * @param {string} out failure text from the wrapper
 * @returns {string|null} one paragraph, or null
 */
function _existenceProbeHint(cmd, out) {
  if (typeof out !== "string" || !/with no stderr/i.test(out)) return null;
  if (/Command timed out after|killed after \d+|BLOCKED pre-spawn/i.test(out)) return null;
  const src = typeof cmd === "string" ? cmd : "";
  if (!src) return null;
  if (_stderrFileRedirect(src)) return null; // P3-124 owns the relocated stream

  const loop = _guardLoop(src);
  if (loop) {
    return (
      "the loop ended on its own `[ -f … ]` guard: the last iteration's test was false, so the body never ran and exit 1 is that test's status. " +
      `The glob matched no files (${loop.target || "nothing"}) — that IS the answer, not a shell or quoting failure. ` +
      "Do not re-run the same loop: list the parent directory to find the real name, or create the file."
    );
  }

  const flat = [];
  let loopDepth = 0;
  const walk = (list) => {
    for (const s of list) {
      const opensLoop = /^(?:for|while|until)\b/.test(s.text);
      const closesLoop = /^done\b/.test(s.text);
      if (closesLoop) loopDepth = Math.max(0, loopDepth - 1);
      // [P3-192] Judge the suppressor on the statement's OWN text: a `$( … )`
      // body is audited separately by the recursive `walk`, so
      // `echo $(( $(cat /x 2>/dev/null || echo 0) ))` must not appear as a
      // silenced `echo` — that veto is what silently dropped the hint on 3 of
      // GraceRoy's 8 lock rows.
      flat.push({ text: s.text, own: _stripParens(s.text), loop: loopDepth > 0 });
      walk(s.inner);
      if (opensLoop && !closesLoop) loopDepth += 1;
    }
  };
  walk(_statements(src));

  const silencedAll = flat.filter((e) => _STDERR_NULL.test(e.own));
  if (silencedAll.length === 0) return null;
  // [P3-149] A suppressor inside a `for`/`while` body is NOT attributable: the
  // loop's status is its last iteration's last command, the body may have
  // printed plenty (so the probe obviously worked), and a no-match glob runs it
  // zero times. Measured false claim: GraceRoy's mission row
  // `for f in $M/*.json; do echo "--- $f ---"; head -100 "$f" 2>/dev/null; done`
  // printed JSON and still exited 1 — "the deleted line is No such file" was
  // wrong there, so loops defer to P3-63's plain reading (the guarded
  // `[ -f ]` loop above is the one loop shape we CAN attribute).
  //
  // [P3-184 2026-11-02] …but that rule was applied to the WHOLE line: one
  // silenced command inside a loop body vetoed a silenced probe OUTSIDE it,
  // which is exactly the statement that owns the exit code of a `;` chain.
  // Fay 2026-11-02T00:26:42.379Z (verbatim):
  //   `for f in …/missions/*.json …; do [ -f "$f" ] && echo … && python3 -c "…" 2>/dev/null; done;
  //    echo '=== dirs ==='; ls -d …/*mission* …/*mission* 2>/dev/null`
  //   → 1 line of output, `Exit code 1 with no stderr`, and the model was told
  //     "drop THAT ONE token — the cause is in the message you deleted". The
  //     real owner is the LAST statement (`ls -d` on a glob that matched one of
  //     two paths), and its deleted line is a `No such file` that the partial
  //     output had already answered. The suppressor in the loop body was
  //     irrelevant: that `&&` chain never ran (the `[ -f ]` guard was false).
  // So: attribute only the statements OUTSIDE every loop; when every
  // suppressor sits inside a loop body, defer exactly as before (N9).
  const silenced = silencedAll.filter((e) => !e.loop);
  if (silenced.length === 0) return null;
  // [P3-184] `silenced` can now be a strict subset, so a phrasing that claims to
  // have surveyed the WHOLE line would be false — say which suppressor owns
  // the code instead.
  const loopOnlyDropped = silenced.length !== silencedAll.length;
  const probes = silenced.map((e) => _asProbe(e.own));
  if (probes.some((p) => !p)) return null; // a real command's error was deleted → P3-86 stays

  const mine = probes[probes.length - 1];

  // [P3-192] A pure `&&` chain that printed nothing has ONE owner the wrapper
  // text can prove: its first statement. Naming it (and the absence as a
  // verdict) is the difference between one turn and GraceRoy's 8.
  const chainOwner = /\bNo output\./.test(out) ? _ampChainOwner(src) : null;
  if (chainOwner) {
    const head = `\`${chainOwner.verb}${chainOwner.target ? ` ${chainOwner.target}` : ""} 2>/dev/null\``;
    const what = chainOwner.target ? `${chainOwner.target} does not exist` : "the path it probed does not exist";
    return (
      `${head} sits on a READ-ONLY probe and is the FIRST step of this \`&&\` chain, so it exited 1 and bash stopped there — not one later step ran ` +
      "(no `echo`, no `date`, no `$(( … ))`, no `cat`), which is exactly why the whole result is empty; this was not mis-quoted and no step failed silently. " +
      `The first test IS the answer: ${what}. ` +
      "If you were checking whether a lock / flag / marker file is held, its absence is the answer: nothing holds it — act on that and carry on. " +
      "Re-wording the rest of the chain cannot produce the age or contents you wanted, because that data exists only once the file does."
    );
  }
  const anyGit = probes.some((p) => /^git\b/.test(p.verb));
  const lost =
    probes.length === 1
      ? /^git\b/.test(mine.verb)
        ? "git's own `unknown revision` / `not a git repository` line"
        : "`No such file or directory` for that path"
      : anyGit
        ? "`No such file or directory` (or git's own `unknown revision`) for the path it probed"
        : "`No such file or directory` for the path it probed";
  // [P3-149] Several silenced probes on one line: which one owned the exit code
  // is not decidable from the wrapper text (a `;` chain blames the last step, an
  // `&&` chain the first failing one), so name them all and let the output say
  // which produced nothing. Naming a single "owner" there was measurably wrong:
  // Brian 2026-10-31T17:26:19Z blamed `git reflog 2>/dev/null`, which never ran
  // because `ls supabase/functions/trial-relay/ 2>/dev/null` stopped the chain.
  const label =
    probes.length === 1
      ? `\`${mine.verb}${mine.target ? ` ${mine.target}` : ""} 2>/dev/null\``
      : probes
          .slice(-3)
          .map((p) => `\`${p.verb}${p.target ? ` ${p.target}` : ""} 2>/dev/null\``)
          .join(", ");
  const tailNote =
    probes.length === 1
      ? ""
      : ` (${probes.length} probes were silenced here — the one that printed nothing is the missing one; read every empty result the same way.)`;
  return (
    `${probes.length === 1 ? (loopOnlyDropped ? "the stderr suppressor that owns this exit code sits" : "the only stderr suppressor on this line sits") : "every stderr suppressor on this line sits"} on a READ-ONLY probe (${label}), ` +
    `so the message you lost is ${lost} — which the empty result already tells you: it is not there. ` +
    "Nothing was mis-quoted and no step failed silently: this exit code is the probe's answer, not a wrapper problem. " +
    "Do NOT re-run it with the token dropped (that can only print the same absence) — " +
    "use a name that appears in the output above, or create it, and carry on." +
    tailNote
  );
}

module.exports = {
  _PROBE_VERBS,
  _READONLY_GIT,
  _statements,
  _ampChainOwner,
  _stripParens,
  _asProbe,
  _probeTarget,
  _guardLoop,
  _existenceProbeHint,
};
