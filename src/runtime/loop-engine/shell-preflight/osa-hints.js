/**
 * shell-preflight/osa-hints.js — osascript failure hints.
 * [AME C477] Extracted VERBATIM from shell-preflight.js (single-change split).
 * Behaviour contract: byte-identical outputs, facade re-exports everything.
 * [AME L170 2026-11-19] The 12-way inline branch cascade in _osaHint was split
 * into one single-owner helper per Apple error code (order preserved); every
 * branch body and fleet comment moved byte-verbatim. No behaviour change.
 */
const _OSA_SCRIPT_EXT = /\.(?:applescript|scpt|js)$/i;

/**
 * The script file an osascript invocation names, if any (`-e` bodies excluded).
 * @param {string} cmd raw command
 * @returns {string|null}
 */
function _osaScriptFile(cmd) {
  const m = /\bosascript\b[^\n]*/.exec(String(cmd || ""));
  if (!m) return null;
  const toks = m[0].match(/'[^']*'|"[^"]*"|\S+/g) || [];
  for (const t of toks.slice(1)) {
    const raw = t.replace(/^['"]|['"]$/g, "");
    if (!raw || /\s/.test(raw) || raw.startsWith("-")) continue; // an -e body is not a file
    if (_OSA_SCRIPT_EXT.test(raw)) return raw;
  }
  return null;
}

/**
 * A heredoc fed STRAIGHT to osascript (`osascript <<'TAG' … TAG`), if any.
 * Distinct from `_osaWrapperScript`, which needs a `.sh` file: this shape has no
 * file at all and no quoting step either, so the old catch-all line "the shell
 * stripped or kept a quote" was a claim about a shell that never touched the
 * body. Measured on this box (macOS 15, 2026-10-31): `osascript <<'EOF'` with a
 * body holding `$HOME` and `it's` returns both VERBATIM, while `osascript <<EOF`
 * expanded `$HOME` — so the delimiter's quoting tells us which one happened.
 * @param {string} cmd raw command
 * @returns {{delim:string, quoted:boolean}|null}
 */
function _osaHeredoc(cmd) {
  for (const line of String(cmd || "").split("\n")) {
    const at = line.search(/\bosascript\b/);
    if (at < 0) continue;
    const rel = /<<-?\s*(?:'([A-Za-z_][\w-]*)'|"([A-Za-z_][\w-]*)"|([A-Za-z_][\w-]*))/.exec(line.slice(at));
    if (!rel) continue;
    // `osascript -e 'cmd <<EOF'` puts the `<<` INSIDE the -e body: not a heredoc.
    const between = line.slice(at + "osascript".length, at + rel.index);
    if (/(?:^|\s)(?:-e|--)(?:\s|$)/.test(between)) continue;
    const delim = rel[1] || rel[2] || rel[3];
    if (!delim) continue;
    return { delim, quoted: Boolean(rel[1] || rel[2]) };
  }
  return null;
}

/**
 * The wrapper shell script that feeds a heredoc BODY to osascript, if the
 * command never names osascript itself. Measured (mini1, 2026-10-30):
 *   `.../gsc_overview_nav_0505.sh` is 1,129 B, `#!/bin/bash` + two
 *   `osascript <<'APPLESCRIPT'` blocks — so `bash foo.sh` compiles AppleScript
 *   while the command text contains no `osascript` anywhere.
 * @param {string} cmd raw command
 * @returns {string|null}
 */
function _osaWrapperScript(cmd) {
  const src = String(cmd || "");
  if (/\bosascript\b/.test(src)) return null; // the command names it: normal path
  const m = /'([^']*\.(?:sh|bash|zsh))'|"([^"]*\.(?:sh|bash|zsh))"|(\S*\.(?:sh|bash|zsh))/i.exec(src);
  if (!m) return null;
  const raw = (m[1] || m[2] || m[3] || "").trim();
  return raw || null;
}

/**
 * Single owner for the JXA-likelihood derivation (three independent signals,
 * was a 3-way `||` chain inline in _osaHint). [AME L170] verbatim move.
 * @param {string} src raw command
 * @param {string|null} file osascript script file, if any
 * @param {string} s failure text
 * @returns {boolean}
 */
function _osaLooksJxa(src, file, s) {
  return (
    /\bosascript\b[^\n]*?(?:-l\s*(?:js|JavaScript)\b|--language=JavaScript)/i.test(src) ||
    // A `.js` script file IS JXA, and a runtime error prefixed `execution error:
    // Error:` is JavaScriptCore's wording (AppleScript says `NSAppleScript`).
    /\.js$/i.test(file || "") ||
    /execution error: Error:/.test(s)
  );
}

/**
 * Single owner for the (-2741) compile-failure family: file / wrapper /
 * unclosed-source / heredoc / inline — five shapes, one error code.
 * [AME L170] branch bodies moved byte-verbatim from _osaHint.
 * @param {string} s failure text
 * @param {string} src raw command
 * @param {string|null} file osascript script file, if any
 * @param {string|null} wrapper wrapper shell script, if any
 * @returns {{kind:string, text:string}|null}
 */
function _osaSyntaxHint(s, src, file, wrapper) {
  // (-2741) the AppleScript/JXA SOURCE did not compile. osascript prints the
  // CHARACTER range, not a line number — so "line 566" advice would be wrong.
  // [P3-107] Verified on macOS 15 (2026-10-30), same source, two transports:
  //   file  → `/tmp/t.applescript:45:46: script error: Expected class name but found “&”. (-2741)`
  //   stdin → `45:46: syntax error: Expected class name but found “&”. (-2741)`
  // The file form says `script error:`, not `syntax error:` — the old regex only
  // matched the stdin spelling, so every `osascript <file>.applescript` compile
  // failure fell through to the P3-63 line "this command DID run — the exit code
  // is simply the last command's own status (a `grep` with no match …)", which is
  // the OPPOSITE of what happened: nothing compiled, nothing ran.
  // Fleet: 23 rows carry (-2741) across 4 agents; after the 15 that already hit,
  // the remainder are 4 `osascript <file>.applescript` rows (GraceRoy
  // 2026-10-28T20:34:31Z, 2026-10-29T08:19:20Z/08:20:00Z/08:21:49Z) and 4 wrapper
  // `.sh` rows (18:07:49Z + its 71-second identical retry 18:09:00Z = a proven
  // white turn, 20:33:33Z, 08:12:41Z).
  const syn = /(\d+):(\d+): (?:syntax|script) error: ([^\n(]*?)\(-2741\)/.exec(s);
  if (!syn) return null;
  const at = Number(syn[1]);
  if (file) {
    return {
      kind: "osa-syntax-file",
      text:
        `\`${file}\` did NOT compile: ${syn[3].trim()} at CHARACTER ${at} of the file ` +
        "(osascript reports character offsets, not line numbers). Read the source AROUND that offset instead of guessing: " +
        `\`python3 -c "p='${file}';s=open(p).read();print(repr(s[max(0,${at}-120):${at}+40]))"\` — ` +
        "the unbalanced quote is almost always opened just BEFORE that point. Fix that file and re-run the SAME command; the shell part already worked.",
    };
  }
  if (wrapper) {
    // Nothing ran, so the shell half of the command is fine — but the body is
    // NOT in this file's own syntax: osascript was handed a heredoc from it and
    // counts characters from the first line AFTER the `osascript <<'TAG'` line.
    return {
      kind: "osa-syntax-wrapper",
      text:
        `\`${wrapper}\` did NOT compile: ${syn[3].trim()} at CHARACTER ${at} of the script osascript received. ` +
        `That script is the heredoc BODY inside \`${wrapper}\` (an \`osascript <<'TAG'\` block), so ${at} is a character offset that restarts at the first line AFTER that \`osascript\` line — it is NOT line ${at} of the file, and the shell part of this command already worked. ` +
        "Do not re-send the same command: nothing executed and the source is unchanged. Print the offset in place with " +
        `\`python3 -c "L=open('${wrapper}').read().split(chr(10));print([(i+2, repr(chr(10).join(L[i+1:])[max(0,${at}-90):${at}+50])) for i,l in enumerate(L) if 'osascript' in l])"\` ` +
        "— each pair is the line where a heredoc body starts plus the text around the offset; the unbalanced quote is almost always opened just BEFORE it. Fix that line, then re-run the same command.",
    };
  }
  // [P3-135 2026-10-31] `found end of script` is a fact about the SOURCE, not
  // about the transport: the parser walked off the end of what it was given
  // while it still expected something. Measured on this box, same command
  // shape, two holes:
  //   unclosed `tell` → 39:39: Expected “end” or “end tell” but found end of script.
  //   unclosed string → 14:14: Expected “\"” but found end of script.
  // Fleet: 2 rows (GraceRoy 2026-10-29T10:04:09Z, Fay 2026-10-31T00:25:01Z)
  // were both told "This is a QUOTING error in the source … write the body
  // with `save_file`" — neither claim can add a missing `end`, so each was a
  // guaranteed white turn (Fay's body had `repeat with w in windows` opened
  // and never closed).
  if (/found end of script/i.test(syn[3])) {
    const wantQuote = /Expected\s+[“"']/.test(syn[3]);
    return {
      kind: "osa-unclosed-source",
      text:
        `osascript ran out of SOURCE: the body ended at character ${at} while the parser still expected more — "${syn[3].trim()}". ` +
        "Nothing executed, so the shell, the quoting, the heredoc and the app state are all irrelevant: this is a grammar hole at the very END of the body. " +
        (wantQuote
          ? 'It expected a closing quote: a string literal was opened and never closed. Every `"` must come in a pair, and one stray `"` (inside a comment or around a path) swallows the rest of the file. '
          : "It expected a block to be closed: `tell … end tell`, `repeat … end repeat`, `if … then … end if`, `try … end try` and `on … end` each need BOTH halves, and the usual cause is a nested block whose `end` went missing when the body was edited. ") +
        "Count the openers against the closers in the body you just sent and add the missing one — re-sending the same body, reshaping the quoting, or rewriting it into a file cannot produce a missing `end`.",
    };
  }

  // [P3-135] A heredoc fed straight to osascript has NO quoting step at all,
  // so the catch-all line below ("This is a QUOTING error in the source: the
  // shell stripped or kept a quote the AppleScript parser needed") is false for
  // every one of these rows. Fleet: GraceRoy 2026-10-31T05:34:11Z sent
  // `osascript << 'EOF' 2>&1` and got `552:558: Expected “if”, etc. but found
  // “repeat”` — a quoted delimiter means the bytes arrived untouched, so the
  // only surviving diagnosis is a grammar error in the body.
  const hd = _osaHeredoc(src);
  if (hd) {
    return {
      kind: hd.quoted ? "osa-syntax-heredoc" : "osa-syntax-heredoc-unquoted",
      text:
        `osascript could not compile the body it was handed — "${syn[3].trim()}" at character ${at}. ` +
        (hd.quoted
          ? `That body is a heredoc with a QUOTED delimiter (\`<<'${hd.delim}'\`), which the shell passes to osascript BYTE FOR BYTE: no expansion, and no quote could have been stripped or added, so this is a GRAMMAR error in the body itself — not a quoting or shell problem. `
          : `That body is a heredoc with an UNQUOTED delimiter (\`<<${hd.delim}\`), so the shell DID expand \`$…\`, backticks and \`\\\` inside it BEFORE osascript saw a byte: a \`$\` you meant literally is already gone and a backtick would have run a command. Check those first, or switch to \`<<'${hd.delim}'\` to stop expansion. `) +
        `\`${at}\` is a CHARACTER RANGE into that body — counted from the first line AFTER the \`osascript\` line, not a line:col and not a byte offset. ` +
        "Fix the construct the parser names at that offset and re-send: repeating the body unchanged reproduces the same error, because nothing ran the first time.",
    };
  }

  return {
    kind: "osa-syntax-inline",
    text:
      `osascript could not compile the AppleScript/JS source it was given — ${syn[3].trim()} at character ${at}. ` +
      "This is a QUOTING error in the source, not a shell error: the shell stripped or kept a quote the AppleScript parser needed, and the offset points into the body it finally saw. " +
      "Do not retry the same one-liner reshaped — write the body with `save_file` to `/tmp/task.applescript` (single quotes and newlines survive untouched) and run " +
      "`osascript /tmp/task.applescript`, which also reports offsets you can inspect in the file.",
  };
}

/**
 * Single owner for (-1719) "searched the PROCESS list with a window/page title".
 * [AME L170] branch body moved byte-verbatim from _osaHint.
 * @param {string} s failure text
 * @returns {{kind:string, text:string}|null}
 */
function _osaProcessNameMissHint(s) {
  // [P3-131 2026-10-31] (-1719) is TWO different mistakes and they need
  // opposite advice. The index version (below) is "the tab/window moved"; this
  // one is "you searched the PROCESS list with a window/page title".
  // Fleet rows (hand-written osascript, not the focus_window tool — that one was
  // fixed in P3-113): Brian 2026-10-27T03:00:10Z `first process whose name
  // contains "Supabase"`, GraceRoy 2026-10-28T11:44:02Z + 2026-10-29T06:28:43Z
  // (`"Translate & Adapt"`, `"Example App · Translate & Adapt"`), all
  // AppleScript pages titles. Every one was told "Chrome renumbers tabs as they
  // open and close … read the bounds INSIDE the same script", which is a wrong
  // lead: no loop over windows can ever make a page title match a process name.
  // Reproduced on this Mac 2026-10-31:
  //   osascript -e 'tell application "System Events" to set frontmost of first
  //     process whose name contains "Translate & Adapt" to true'
  //   → System Events got an error: Can't get process 1 whose name contains
  //     "Translate & Adapt". Invalid index. (-1719)
  if (!(/(?:Can’|Can')t get process\b/.test(s) && /\(-1719\)/.test(s))) return null;
  return {
    kind: "osa-process-name-miss",
    text:
      "no PROCESS matches that name (-1719) — this is NOT a stale tab/window index. " +
      "`first process whose name contains " +
      '"<query>"' +
      ' searches the list of RUNNING APPS ("Safari", "Google Chrome", "Finder"), so a window or page title ' +
      '("Translate & Adapt", "Supabase", "URL Configuration") can never match it, and re-sending the same command with a different page title fails identically. ' +
      "Read the real names first, in the same turn: " +
      "`osascript -e 'tell application \"System Events\" to get name of every process whose background only is false'`. " +
      "A browser TAB is raised by its window, not by a process lookup: use `get_windows` (measured window titles) then `focus_window`, or the browser lane (`safari_control` / `chrome_control` / `browser_*`).",
  };
}

/**
 * Single owner for (-1719) "the window/tab index does not exist at run time"
 * (Chrome reports the same condition as `Invalid tab index entered. (9)`).
 * [AME L170] branch body moved byte-verbatim from _osaHint.
 * @param {string} s failure text
 * @returns {{kind:string, text:string}|null}
 */
function _osaInvalidIndexHint(s) {
  if (
    !/Invalid index\. \(-1719\)|Can’t get tab \d+ of window \d+|Can't get tab \d+ of window \d+|Invalid tab index entered/.test(
      s,
    )
  )
    return null;
  return {
    kind: "osa-invalid-index",
    text:
      "the window/tab index does not exist when the script runs (-1719) — Chrome renumbers tabs as they open and close, so a count you read in an EARLIER call (or `window 1` from a screenshot) is already stale. " +
      "Read the bounds INSIDE the same script and loop over them: `repeat with w from 1 to (count of windows)` / `repeat with t from 1 to (count of tabs of window w)`. " +
      "Never iterate a hardcoded range.",
  };
}

/**
 * Single owner for (-1728) "addressed a window by its TITLE".
 * [AME L170] branch body moved byte-verbatim from _osaHint.
 * @param {string} s failure text
 * @returns {{kind:string, text:string}|null}
 */
function _osaWindowTitleHint(s) {
  if (!(/Can’t get window "|Can't get window "/.test(s) && /\(-1728\)/.test(s))) return null;
  return {
    kind: "osa-window-title",
    text:
      "that window was addressed BY TITLE and no window carries that exact string (-1728) — Chrome's window title is the page title plus ` - Google Chrome – <profile>`, and it changes the moment the page navigates. " +
      'Address windows by index or id, and enumerate first in one call: `tell application "Google Chrome" to get {id, title} of every window`.',
  };
}

/**
 * Single owner for (-2700) "the body was handed to the JavaScript parser".
 * [AME L170] branch body moved byte-verbatim from _osaHint.
 * @param {string} s failure text
 * @param {boolean} jxa JXA-likelihood (see _osaLooksJxa)
 * @returns {{kind:string, text:string}|null}
 */
function _osaJxaInAppleScriptHint(s, jxa) {
  // (-2700) the body was handed to the JavaScript parser (JS idioms in a `tell`).
  if (!(/\(-2700\)/.test(s) || /Return statements are only valid inside functions/.test(s))) return null;
  return {
    kind: "osa-jxa-in-applescript",
    text:
      "the body reached a JAVASCRIPT parser while being run as AppleScript (-2700): `return`, `const`, `=>`, `function`, `if (…) { }` are JXA syntax and mean nothing inside `tell … end tell`. " +
      (jxa
        ? "Pick one language for the whole file — with `-l JavaScript` every statement is JS, so drop the `tell application` wrapper and call `Application('Google Chrome')` instead."
        : "Either write pure AppleScript (`set x to …`, `on run … end run`, `if … then … end if`) or run JXA explicitly with `osascript -l JavaScript /path/task.js` — never mix the two in one body."),
  };
}

/**
 * Single owner for (-1700) "compiled and RAN, then a value could not be coerced".
 * [AME L170] branch body moved byte-verbatim from _osaHint.
 * @param {string} s failure text
 * @param {boolean} jxa JXA-likelihood (see _osaLooksJxa)
 * @returns {{kind:string, text:string}|null}
 */
function _osaTypeCoercionHint(s, jxa) {
  // (-1700) the script COMPILED and RAN, then a value could not be coerced to
  // the type the operation demanded. Fleet rows (2026-10-30 02:30Z / 02:41Z,
  // GraceRoy): two JXA probes died on `Can't convert types (-1700)` while
  // `String(...)`-ing an AX attribute, and both were told "multi-line heredocs
  // are the most brittle shape here" — advice to rewrite a transport that had
  // already delivered the file and executed it. Measured before this rule: 27
  // rows got that heredoc line, 11 of them provably false.
  if (!(/\(-1700\)/.test(s) || /Can(?:’|')t convert types|Can(?:’|')t make [^\n]+ into type/.test(s))) return null;
  const at = /(\d+):(\d+): (?:execution|run) error:/.exec(s);
  return {
    kind: "osa-type-coercion",
    text:
      "osascript reached RUN time and threw (-1700 Can't convert types) — the script compiled and executed, so the heredoc/file/shell transport is NOT the problem and re-sending the body cannot fix it. " +
      "-1700 means one value could not be coerced to the type the operation needs: " +
      (jxa
        ? "in JXA an AX attribute arrives as an ObjC object (an array, a number, sometimes nil), and `String(v)` / `v.length` / `v.slice()` on a non-text one is what throws. "
        : "in AppleScript an implicit coercion of an object/record to text or a number is what throws. ") +
      (at ? `osascript names CHARACTER ${at[1]} of the source. ` : "") +
      "Print the shape BEFORE coercing — `out.push(typeof v + ' :: ' + v)` or `ObjC.unwrap(v)` — then coerce explicitly at the one line that throws (JXA: `String(ObjC.unwrap(v))`, `Number(...)`; AppleScript: `(x as text)`, `(x as integer)`).",
  };
}

/**
 * Single owner for "Accessibility, not Automation: System Events cannot see the
 * UI tree". [AME L170] branch body moved byte-verbatim from _osaHint.
 * @param {string} s failure text
 * @returns {{kind:string, text:string}|null}
 */
function _osaAssistiveAccessHint(s) {
  if (!/is not allowed assistive access|isn’t allowed assistive access|not allowed assistive access/.test(s))
    return null;
  return {
    kind: "osa-assistive-access",
    text:
      "that AppleScript drives the UI through `System Events`, and the agent process has no Accessibility permission — this is a different toggle from Automation, and no shell command can grant it. " +
      "Either grant it in System Settings → Privacy & Security → Accessibility for the process running the agent, or stop scripting the UI: use the browser tool / CDP, which needs no assistive access.",
  };
}

/**
 * Single owner for (-1743) "macOS Automation permission has never been granted".
 * [AME L170] branch body moved byte-verbatim from _osaHint.
 * @param {string} s failure text
 * @returns {{kind:string, text:string}|null}
 */
function _osaNotAuthorizedHint(s) {
  if (!/Not authori[sz]ed to send Apple events|\(-1743\)/.test(s)) return null;
  return {
    kind: "osa-not-authorized",
    text: "macOS blocked the Apple event (-1743) — the process running the agent has no Automation permission for that app. This cannot be fixed from the shell: it needs System Settings → Privacy & Security → Automation, or avoid Apple events entirely (drive the app over CDP / its HTTP API). Do not retry the same command.",
  };
}

/**
 * Single owner for (-10006) "the script COMPILED and RAN; the target app
 * refused the write". [AME L170] branch body moved byte-verbatim from _osaHint.
 * @param {string} s failure text
 * @returns {{kind:string, text:string}|null}
 */
function _osaCantSetHint(s) {
  // (-10006) the script COMPILED and RAN; the target app refused the write.
  // Live-reproduced on this Mac 2026-10-30:
  //   osascript -e 'tell application "Google Chrome" to set version to "9.9"'
  //   → Google Chrome got an error: Can't set version of application to "9.9". (-10006)
  // Fleet: 5 rows / 3 agents, 2026-10-24..30 — 3× `set (value of) attribute
  // "AXManualAccessibility" … to true`, 2× `set index of tab id … to index of
  // tab id …`. Every one fell through to a SHELL-SHAPE lead ("this command DID
  // run … read the output above" / "`;` multi-statement lines are unreliable —
  // split into ONE command per call"), so the next turn re-sent the same write.
  const cantSet = /Can(?:'|’)t set ([^\n(]{1,160}?)\s*\(-10006\)/.exec(s);
  if (!cantSet) return null;
  const what = cantSet[1]
    .replace(/\s+/g, " ")
    .trim()
    .replace(/[.,;\s]+$/, "");
  const isAX = /attribute|\bAX[A-Z]/.test(what);
  return {
    kind: "osa-cant-set",
    text:
      `the script compiled and RAN — the app itself rejected the write (-10006): \`set ${what}\` is not a writable property of that object, ` +
      "either because it is READ-ONLY for that class or because the value's type does not fit. " +
      "Nothing about the transport is wrong: re-sending it, splitting it into one command per call, moving the body into a `.applescript` file, or rewording the same `set` reproduces this error exactly — change WHAT is being set, not how it is sent. " +
      (isAX
        ? "System Events exposes AX attributes for READING; the app that owns the tree rejects writes to them. Do not try to switch accessibility on by setting an attribute — read the tree instead (`a11y_snapshot`, then `a11y_click` on the element you want), which needs no write at all. "
        : "A tab/window index is not writable this way. To activate or reorder tabs use the browser lane (`browser_*` / `web_*`, or `a11y_snapshot` + `a11y_click`) — it speaks CDP, not Apple events. ") +
      "If a value really must be written, `sdef <AppName>` lists which properties of that class are writable.",
  };
}

/**
 * Diagnose a failed osascript run from its error text.
 * [AME L170] Order-preserving dispatcher: one single-owner helper per Apple
 * error code; the first non-null match wins, exactly as the old inline
 * if-cascade did. Byte-identical outputs.
 * @param {string} cmd raw command
 * @param {string} out failure text
 * @returns {{kind:string, text:string}|null}
 */
function _osaHint(cmd, out) {
  const s = String(out || "");
  const src = String(cmd || "");
  // [P3-107 2026-10-30] A `<line>:<col>: … error: … (-2741)` row is osascript's
  // own signature and nothing else on this box prints it — bash says
  // `line N: syntax error near unexpected token`, python says `line N`, node
  // says `SyntaxError:` + a stack. It has to be readable WITHOUT the word
  // `osascript`, because a script invoked through a wrapper `.sh` never has it.
  const osaSig = /\d+:\d+: (?:syntax|script) error: [^\n]*\(-2741\)/.test(s);
  // `execution error:` only ever comes from osascript, and it shows up even when
  // the logged command is truncated before the `osascript` word (the -1700 row
  // below is exactly that: a 1421-char `cat > … <<EOF` whose tail was cut).
  if (!osaSig && !/osascript/.test(src) && !/osascript/.test(s) && !/execution error:/.test(s)) return null;
  const file = _osaScriptFile(src);
  const wrapper = file ? null : _osaWrapperScript(src);
  const jxa = _osaLooksJxa(src, file, s);
  return (
    _osaSyntaxHint(s, src, file, wrapper) ||
    _osaProcessNameMissHint(s) ||
    _osaInvalidIndexHint(s) ||
    _osaWindowTitleHint(s) ||
    _osaJxaInAppleScriptHint(s, jxa) ||
    _osaTypeCoercionHint(s, jxa) ||
    _osaAssistiveAccessHint(s) ||
    _osaNotAuthorizedHint(s) ||
    _osaCantSetHint(s)
  );
}

/**
 * [P3-106 2026-10-30] `syntax error near unexpected token` — the one thing that
 * message always contains is the TOKEN, and the hint set never read it.
 *
 * Fleet 2026-10-26..30 (1,200 mirrored rows, 6 agents) has 17 rows from 4 agents
 * carrying this string; every single one got a `;`/`&&` shape claim instead:
 *   GraceRoy 2026-10-30T03:29:21Z `python3 -c "…"; [print('---') ] && tail -4 …`
 *   HugoDay  2026-10-27T22:26:19Z `for d in a b c 2>/dev/null; do …`
 *   DavidP   2026-10-27T22:41:33Z `./w250-d18-stall.sh > out 2>&1 { echo RC=$? ; } ; tail …`
 * and the advice they got ("`;` multi-statement lines are unreliable — split
 * into ONE command per call") is provably false: bash exits 2 at PARSE time and
 * executes NOTHING, so there is no partial run and no transport problem.
 * Measured on this box 2026-10-30:
 *   bash -c 'echo A; [print("x") ]; echo B'        → syntax error, no `A` printed
 *   bash -c 'echo hi > f { echo RC=$?; }'          → syntax error near `}`
 *   bash -c 'for d in /tmp /var 2>/dev/null; do …' → syntax error near `2`
 * Same class as P3-36/P3-78 but the opposite direction: here bash was NOT fed
 * python — a Python STATEMENT was left at shell level.
 */

module.exports = {
  _OSA_SCRIPT_EXT,
  _osaScriptFile,
  _osaHeredoc,
  _osaWrapperScript,
  _osaHint,
};
