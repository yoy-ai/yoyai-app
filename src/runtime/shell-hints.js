/**
 * shell-hints.js — [P3-11 2026-10-27 fleet audit] name the failure class.
 *
 * The 6h audit's two biggest categories after timeouts were the agent's own
 * broken one-liners: 14× "script-error" (dominated by Python
 * `TypeError: cannot pickle '_thread.RLock'`) and 12× "exit-nonzero", all with
 * real stderr attached. The stderr is accurate but generic — nothing in it says
 * "this shape of command cannot work", so the model retries a near-identical
 * script and burns another turn.
 *
 * This table maps a small, high-confidence set of signatures to one actionable
 * line. It is additive: results gain a `hint` field, existing fields (error,
 * stderr, exitCode) are untouched, and an unknown signature yields null so
 * nothing changes for cases we have not proven.
 */

const {
  pythonInShellHint,
  pythonTracebackHint,
  moduleNotFoundHint,
  MODULE_DISTRIBUTIONS,
} = require("./shell-hints-python-family");

const HINTS = [
  {
    re: /cannot pickle .*(RLock|lock|_thread|socket|SSL|connection|client|module)/i,
    hint:
      "Python multiprocessing cannot pickle that object (locks, sockets, API clients). " +
      "Put only plain data (str/dict/list) across the process boundary — build the client inside the worker function.",
  },
  {
    // [P3-134 2026-10-31] This entry used to answer with one template:
    //   "Install it for THIS interpreter (<python> -m pip install --user <name>)"
    // Two measured facts make that template a dead end on this fleet:
    //  1. Every Homebrew python here ships PEP 668 `EXTERNALLY-MANAGED`, so the
    //     literal remedy is REFUSED before it installs anything. Measured on
    //     macmini1 2026-10-31: `python3 -m pip install --user pyobjc-framework-Quartz`
    //     → `error: externally-managed-environment … See PEP 668`. The marker is
    //     real: `sysconfig.get_path("stdlib")/EXTERNALLY-MANAGED` exists on 3.15.
    //     The same install inside `python3 -m venv /tmp/venv` succeeds and
    //     `import Quartz` prints QUARTZ_OK (python 3.15.0, wheel available).
    //  2. `<name>` is the IMPORT name, and for a large class of modules it is not
    //     the PyPI DISTRIBUTION: `pip install Quartz` installs an unrelated
    //     package, `pip install PIL`/`cv2` fail outright. So the follow-the-hint
    //     move always costs a second failing turn.
    // Fleet rows: GraceRoy `No module named 'Quartz'` twice in 3.5h
    // (2026-10-31T00:18:18Z, 03:34:37Z), plus `PIL` 10-28T11:40Z,
    // `ApplicationServices` 10-28T15:25Z, Hugo `matplotlib` 10-28T07:53Z,
    // Fay `fitz`/`pdfminer` 10-27T23:17Z.
    re: /ModuleNotFoundError: No module named '([^']+)'/i,
    // The static line stays as the fallback (and keeps the P3-122 single-line
    // invariant meaningful); `build` gives the module-specific answer.
    hint:
      "That module is not in the interpreter you invoked. Do NOT use `-m pip install --user` here — " +
      "Homebrew python on this fleet is PEP 668 externally-managed and refuses it. " +
      "Install the DISTRIBUTION into a venv: `python3 -m venv /tmp/venv && /tmp/venv/bin/pip install <dist>`, then run the script with `/tmp/venv/bin/python`. " +
      "The pip name is often not the import name (PIL→pillow, cv2→opencv-python, fitz→PyMuPDF, Quartz→pyobjc-framework-Quartz).",
    build: (hay) => moduleNotFoundHint(/ModuleNotFoundError: No module named '([^']+)'/i.exec(hay)?.[1]),
  },
  {
    re: /EADDRINUSE|address already in use/i,
    hint:
      "A process already holds that port. Find it with `lsof -nP -iTCP:<port> -sTCP:LISTEN`, " +
      "either reuse it or kill the PID — do not start a second instance.",
  },
  {
    re: /Permission denied \(publickey|publickey,password\)/i,
    hint:
      "SSH rejected the key. Pass the identity explicitly: ssh -i ~/.ssh/<key> <user>@<host> " +
      "and confirm the key is in the remote authorized_keys.",
  },
  {
    re: /fatal: not a git repository/i,
    hint:
      "That path is not inside a git work tree. Run `git rev-parse --show-toplevel` first and pass " +
      "the repo root (dirPath) rather than a file path.",
  },
  {
    re: /npm ERR! code ERESOLVE|ERESOLVE could not resolve/i,
    hint:
      "Dependency graph conflict. Try `npm install --legacy-peer-deps` (or fix the peer range); " +
      "do not loop on plain `npm install`.",
  },
  {
    re: /(zsh|bash|sh): (command )?not found: ([\w.@/-]+)/i,
    hint:
      "The binary is not on PATH for a GUI-launched child shell. Resolve it with " +
      "`command -v <name> || ls /opt/homebrew/bin/<name> /usr/local/bin/<name>` and call the absolute path.",
  },
  {
    re: /command not found: ([\w.-]+).*?(npx|node|pnpm|yarn)/i,
    hint: "Node tooling is outside this shell's PATH — use /opt/homebrew/bin/node|npx with absolute paths.",
  },
  {
    re: /ENOENT: no such file or directory, (open|scandir|stat) '([^']+)'/i,
    hint:
      "Path does not exist at that exact location. Print the parent directory first " +
      "(`ls -la <parent>`) and use a name that actually appears — do not re-run the same path.",
  },
  {
    re: /No such file or directory.*\.(sh|js|py)\b|can't open file '([^']+)': \[Errno 2\]/i,
    hint: "The script file itself is missing — write it with save_file to an absolute path, then execute that path in a separate call.",
  },
  // ── [P3-102 2026-10-30] EMPTY payload ≠ malformed payload ──────────────────
  // This entry must stay ABOVE the `JSONDecodeError|Expecting value: line 1`
  // entry below, which used to own it: first match wins.
  // Fleet evidence (all six logs, byte-exact): 7 rows where the parser got ZERO
  // bytes and was told "the payload is not the format you assumed" — advice to
  // re-inspect a payload that does not exist. The producer had failed and its
  // error was invisible (swallowed by a pipeline: bash reports only the LAST
  // stage's status — or by the caller's own `2>/dev/null`):
  //   GraceRoy 2026-10-28T11:39:27Z `curl -s http://localhost:9222/json 2>/dev/null | python3 -c "…json.load(sys.stdin)…"`
  //   Brian    2026-10-27T12:08:13Z `gh api repos/…/check-runs/… 2>&1 | python3 -c "…json.load(sys.stdin)…"`
  //   EvalInstance 2026-10-20T04:48Z `curl -s "https://api.openalex.org/…" | python3 -c "…"`
  //   Fay      2026-10-27T02:52:39Z `cat ~/tasks/scheduled.json 2>/dev/null | python3 -c "…"`
  // `char 0` is a MEASUREMENT: zero bytes arrived. Nothing was parsed, so
  // nothing can be "the wrong format".
  {
    re: /Expecting value: line 1 column 1 \(char 0\)|Unexpected end of JSON input|premature end of input/i,
    hint:
      "The payload was EMPTY (0 bytes) — `char 0` means the parser never saw a single byte, so this is not a " +
      "format problem. Whatever was supposed to produce that input produced nothing; find that producer's own " +
      "exit code and stderr (a failed step before a `|` hides its status behind the last stage's, and `2>/dev/null` " +
      "deletes the message entirely). Do NOT wrap the parse in try/except or default to `{}` — that hides the real failure.",
  },
  {
    re: /SyntaxError: Unexpected token|JSONDecodeError|Expecting value: line 1/i,
    hint:
      "Parsing failed — inspect the first bytes of the input (`head -c 200 <file>`) before re-parsing; " +
      "the payload is not the format you assumed.",
  },
  // ── [P3-122 2026-10-30] A CONNECT timeout is not a slow op ────────────────
  // 14h fleet audit: 47 of 53 failures were ONE shape — Eric re-issuing
  // `ssh -o ConnectTimeout=20 … <hq-host>` every ~5 minutes against a Windows
  // peer that `tailscale status` listed as offline. The generic entry below
  // answered that with "Long op: background it … or raise timeout": advice that
  // cannot work (backgrounding a TCP SYN does not boot a machine) and that was
  // visibly obeyed the wrong way — the agent raised `timeout` 60 → 90 while every
  // attempt still died at 20 054 ms inside ssh's own ConnectTimeout. Nothing in
  // the command can fix an unreachable peer, so this must name the peer instead of
  // blaming the op. Transport shapes sit ABOVE the generic timeout entry (first
  // match wins in shellHint()).
  {
    re: /ssh: connect to host \S+ port \d+:|ping ["']?[A-Za-z0-9_.:\-]+["']? timed out|Request timeout for icmp_seq|curl: \(28\)[^\n]*(?:Failed to connect|Connection timed out|Resolving timed out)|dial tcp [^\s]+: (?:i\/o timeout|connect: connection refused)|No route to host|Network is unreachable/i,
    hint:
      "Connection-level timeout: the TCP connection never opened, so NOTHING in the command ran and this is not a " +
      "slow op — backgrounding it cannot make an asleep machine answer, and raising `timeout` only stretches the wait " +
      "(dying near 20 s under a 60 s budget is ssh's own ConnectTimeout, not yours). Probe the transport ONCE — " +
      "`tailscale status | grep <ip>` (or `tailscale ping <ip>`) for a tailnet peer, `lsof -iTCP:<port> -sTCP:LISTEN` " +
      "for a local port — then stop re-issuing this ssh/ping/curl until that peer or port is actually back.",
  },
  {
    re: /timed out|timeout after/i,
    hint: "Long op: background it (nohup … & then tail the log) or raise timeout, do not re-run unchanged.",
  },
  {
    // [P3-13 2026-10-27] macOS screen capture — observed twice on Brian inside the
    // same 6h audit window. The command was right; the pixels did not exist, and
    // nothing in a one-line stderr says why. TCC grants Screen Recording to the app
    // that LAUNCHED the shell (YOY Agent), not to /usr/sbin/screencapture.
    re: /could not create image from (display|window)/i,
    hint:
      "screencapture got no pixels — this is permission/display state, not the command. macOS grants " +
      "Screen Recording to the app that launched this shell (YOY Agent), not to screencapture itself: " +
      "System Settings → Privacy & Security → Screen Recording, then relaunch. It also fails on a " +
      "locked/asleep display and on a stale window id (ids are reassigned on every app launch). " +
      "Do not retry the capture — the browser tool's screenshot renders via CDP with no screen " +
      "permission, or read the text with osascript / the accessibility tree instead of OCR.",
  },
  {
    // [P3-14 2026-10-27] Chrome/Safari "Your Browser" mode — the #1 setup gap.
    // 14h audit: 10× browser-js-off + 8× apple-event, all from agents that ran
    // their own osascript (so they bypassed the nice hint in browser-controller).
    re: /Executing JavaScript through AppleScript is turned off|Allow JavaScript from Apple Events|AppleScriptExecuteJavaScriptEnabled/i,
    hint:
      "This is a one-time macOS browser setting, not a bad command: Chrome → View → Developer → " +
      "Allow JavaScript from Apple Events (Safari: Settings → Advanced → Show features for web " +
      "developers → Allow JavaScript from Apple Events). A human has to tick it once per browser — " +
      "until then use the YOY Browser mode / web_* tools (CDP, no Apple Events) instead of osascript.",
  },
  {
    // [P3-61 2026-10-28] -1723 was folded into the COMPILE rule at P3-26 and that
    // is wrong for the shape the fleet actually produces. GraceRoy 13:32Z:
    //   `’t get "(function(){ const alts=[...document.querySelectorAll(…" in tab 9.
    //    Access not allowed. (-1723)`
    // The script compiled fine and ran; Chrome REFUSED the `execute javascript`
    // command because "Allow JavaScript from Apple Events" is off. The old route
    // answered "this is a compile error, the script never ran, rename `st`", which
    // cannot fix a permission. Same root cause as P3-14 — but P3-14 only matches
    // the verbose wording, so this shorter -1723 payload walked past it. Specific
    // shape first; the bare-code fallback is the next entry.
    // NOTE: the fleet record's prefix is TRUNCATED — the shell wrapper kept only
    // `’t get "(function(){ …`. So the anchor cannot be `Can't get`; it is the
    // quoted payload followed by `in tab`.
    re: /"[\s\S]{0,4000}?" in (?:tab|window|front window)[\s\S]{0,200}?Access not allowed\.?\s*\(-1723\)/i,
    hint:
      "Chrome refused to RUN the script — this is not a compile error, so do not rename identifiers or " +
      "rewrite the JavaScript. `execute javascript` needs a one-time human toggle: Chrome → View → " +
      "Developer → Allow JavaScript from Apple Events (Safari: Settings → Advanced → Show features for " +
      "web developers → Allow JavaScript from Apple Events). Until it is on, no osascript call can " +
      "execute page JS: use the YOY Browser mode / web_* tools (CDP, works without that toggle), " +
      "`browser_*`/`cdp_*`, or read the rendered state with a11y_find / the accessibility tree.",
  },
  {
    // [P3-61 2026-10-28] Bare -1723 = the app refused the event (or the property
    // does not exist on that object). Brian 03:05Z:
    //   `73:82: syntax error: Can’t get left of b. Access not allowed. (-1723)`
    // It is a permission/addressability answer, never "your script did not parse".
    re: /Access not allowed\.?\s*\(-1723\)/i,
    hint:
      "`Access not allowed` (-1723) means the target app refused this event — a permission or an " +
      "addressability answer, not a syntax error, so rewriting the script will not help. If it names a " +
      "JavaScript payload it is the Allow-JavaScript-from-Apple-Events toggle (Chrome → View → Developer); " +
      "if it names a property (`can't get left of …`) that property does not exist on that object — read " +
      "the app's dictionary (`sdef /Applications/Google Chrome.app`) and use a term that is actually " +
      "declared. Fastest way out of both: drive the page through CDP (web_*/browser_*) instead of Apple events.",
  },
  {
    // [P3-92 2026-10-30] `Expected end of line but found identifier|class name`
    // (-2741) — the P3-91 wording told the model the STOP TOKEN was the problem
    // ("usually a reserved word used as a variable … rename to `stx`"). For this
    // wording the parser had already accepted everything BEFORE the token as a
    // complete statement, so renaming it (or re-targeting the object) re-fails at
    // the same character. GraceRoy 2026-10-29 08:19–08:21Z: three rewrites of
    // p12_grace_kbd_1915/1916/1918.applescript, line 17 stayed
    // `set fe to focused element of …` — only `front window` → `window 1` changed.
    // Verified on this box (macOS 26, osacompile = compile only, nothing ran):
    //   focused element of front window     → Expected end of line but found identifier
    //   the focused element of front window → same
    //   focused UI element of front window  → Expected end of line but found class name
    //   focused of front window             → compiles
    //   value of attribute "AXFocused" of front window        → compiles
    //   value of attribute "AXFocusedUIElement"               → compiles
    // AppleScript reads an unknown word as a PROPERTY name and then demands
    // end-of-line, so a class word can never follow one. Note `osacompile` words
    // the same code as `N: error: …` with no `syntax`/`script` prefix, hence the
    // prefix-free anchor here.
    re: /Expected end of line[^\n]*but found (?:identifier|class name)[\s\S]*\(-2741\)|\(-2741\)[\s\S]*Expected end of line[^\n]*but found (?:identifier|class name)/i,
    hint:
      "`Expected end of line … but found identifier/class name` is a COMPILE error and the reported " +
      "token is the victim, not the cause: AppleScript already accepted everything BEFORE it as a " +
      "complete statement. The usual reason is that an unknown word was read as a PROPERTY name, and " +
      "a property cannot be followed by a class word (`element`, `UI element`, `button`, `text`). " +
      "Verified on macOS 26: `focused element of front window` and `the focused element of …` fail " +
      "this way, `focused UI element of …` fails as `found class name`, while `focused of front " +
      'window`, `value of attribute "AXFocused" of front window` and `value of attribute ' +
      '"AXFocusedUIElement"` all compile. Fix the construct BEFORE the token — renaming the token ' +
      "or re-targeting the object (`front window` → `window 1`) cannot compile, it just re-fails on " +
      "the same word. The `471:478` prefix is a CHARACTER RANGE in the source, not a line number: " +
      "map it (write the script to a file and run `osascript /tmp/x.applescript`, then read the " +
      "`[where]` line) instead of rewriting blind.",
  },
  {
    // [P3-95 2026-10-30] The THIRD -2741 wording, and the one both existing
    // rules mislabel: `Expected “\"” but found unknown token|end of script`.
    // Here the quoted "token" is a DOUBLE-QUOTE CHARACTER, i.e. AppleScript
    // opened a string literal and never closed it. Fleet evidence (GraceRoy
    // 2026-10-29, mission m-mvrz9khm, three rows): 08:12Z `300:301: … found
    // unknown token` from an `osascript -e "…"` body, 10:04Z `566:566: …
    // found end of script` from p6_nav_storefront_2102.applescript. Both were
    // handed P3-26's text, which says the token "is usually a reserved word
    // used as a variable … rename to `stx`" — so the next rewrite renamed
    // identifiers in a file whose real defect was one unbalanced quote. Both
    // also got the `&&` shape hint, which is true but useless: the shell ran.
    // Verified locally (osacompile, macOS 26, nothing executed):
    //   set s to "abc                    → Expected “"” but found end of script
    //   set s to "a" as text & "         → same
    //   set s to "abc" (closed)          → compiles
    //   set s to "a" & c"d"             → -2740, a DIFFERENT class
    // So the quoted `"` is the CLOSER the parser wanted but never found: it is
    // still inside a literal, which is why the rest of the file reads as string
    // data. The `unknown token` wording was the inline `-e` shape (GraceRoy
    // 08:12Z, offset 300:301 — one character); same expected token, same fix,
    // and that one is unambiguously transport (quote nesting), as verified.
    re: /\(-2741\)[\s\S]{0,400}?Expected\s*[“"]\s*[^”\n]{0,10}[”"]\s*but found\s+(?:unknown token|end of script)|Expected\s*[“"]\s*[^”\n]{0,10}[”"]\s*but found\s+(?:unknown token|end of script)[\s\S]{0,400}?\(-2741\)/i,
    hint:
      '`Expected “"” but found end of script / unknown token` is an UNTERMINATED double-quoted ' +
      'STRING LITERAL: the `"` in that message is the CLOSER the parser was looking for, so it is ' +
      "still inside a literal and the rest of the file reads as string data — that is why it can run " +
      "to `end of script`. Nothing is wrong with the logic, the window, or any variable name, and " +
      "renaming a token cannot fix it. The `NNN:NNN:` prefix is a CHARACTER RANGE, not a line " +
      "number: count back from it to the quote that OPENED the literal (`python3 -c " +
      "\"p='FILE';s=open(p).read();print(repr(s[OFF-200:OFF+60]))\"`) and close that one. It is " +
      'almost always a `"` that was meant to be DATA: with `osascript -e "…"` the shell\'s double ' +
      "quotes and AppleScript's are the same character, so one missing `\\` ends the literal early. " +
      "Stop nesting — `save_file` the script and run `osascript /tmp/task.applescript`; inside " +
      'AppleScript a literal quote is written `\\"`.',
  },
  {
    // [P3-26 2026-10-27] AppleScript COMPILE error — the script never ran. 4h
    // audit: 5× on Brian, 4 of them the same root cause. `set st to value of …`
    // is rejected because `st` is a reserved word, and osascript answers
    // `488:490: syntax error: Expected expression but found “st”. (-2741)` — a
    // CHARACTER RANGE that reads like a line number, naming a token the model
    // believed it had just defined. No rule matched it, so it rewrote the whole
    // script three times and never learned the identifier itself was illegal.
    // Verified on this box (macOS 26): `set st to 1` → -2741, `set stx to 1` → 1,
    // `set text to 1` → -10003. `Can't get left of b` / `unknown token` are the
    // same class from the other direction: JS/Python syntax inside AppleScript.
    // [P3-61 2026-10-28] -1723 was REMOVED from this rule: it is a refusal, not a
    // compile failure, and routing it here told the model to rewrite a script that
    // had already compiled. It now has its own two rules above.
    // [P3-91 2026-10-29] osascript words the SAME -2741 compile failure two ways
    // depending on how it was invoked: `-e` / heredoc bodies report
    // `syntax error: … (-2741)`, while a SCRIPT FILE reports
    // `…:471:478: script error: Expected end of line but found identifier. (-2741)`.
    // The old anchor only understood the first wording, so file-based compiles got
    // no hint at all: GraceRoy 08:19–08:21Z paid for three near-identical rewrites of
    // p12_grace_kbd_*.applescript (`471:478`, `473:480`, `435:442`) and never learned
    // the script had not even parsed. Same code ⇒ same class ⇒ same advice; the
    // `(-2741)` literal keeps -1723/-1719/-1700 refusals out (they have their own
    // rules above and never carry this code).
    re: /syntax error: .*\(-2741\)|script error: .*\(-2741\)|\(-2741\).*syntax error|Can.t get left of/i,
    hint:
      "This is an AppleScript COMPILE error — the script never ran, so nothing about the logic or " +
      "the app state is wrong yet. The `NNN:NNN:` prefix is a character range in the source, not a " +
      "line number: write the script to a file and run `osascript /tmp/x.applescript` so the offset " +
      "can be mapped to a line. The named token is usually a reserved word used as a variable — `st`, " +
      "`text`, `result`, `item`, `line` are AppleScript keywords or class names, so `set st to …` can " +
      "never compile (rename to `stx` / `markChar`). `unknown token` or `can't get left of …` means " +
      "JavaScript/Python syntax leaked in — JXA is a different dialect (`osascript -l JavaScript`) and " +
      "cannot parse AppleScript keywords; pick one dialect and keep the whole script in it.",
  },
  {
    // [P3-61 2026-10-28] Chrome tab INDEX is not a stable name. Verified against the
    // installed dictionary (`sdef /Applications/Google Chrome.app`): the `tab` class
    // exposes only id/title/URL/loading — NO `index` — while the window exposes
    // `active tab index` (acTI, integer) and `active tab` (acTa, a read-only tab).
    // Fleet, 6 records in 3 days: GraceRoy 13:33Z `Invalid tab index entered. (9)`
    // and 16:41Z `Can’t get tab 2 of window 2. Invalid index. (-1719)`, Fay
    // 14:35Z the same (9), Brian 07:41Z `Can’t get window 2`. Indexes are 1-based
    // and shift whenever a tab opens or closes, so a remembered index from an
    // earlier turn is a guess. Enumerate and address in the SAME call.
    re: /Invalid tab index|Can.t get tab \d+ of window|Can.t set tab \d+ of window/i,
    hint:
      "That tab index does not exist in that window right now — Chrome indexes tabs 1-based, and every " +
      "open/close shifts them, so an index you read in an earlier turn is stale. Read the window's actual " +
      'state and act in the SAME osascript call, e.g. `tell application "Google Chrome" to repeat with ' +
      "t in tabs of window 1` (print `id`, `title`, `URL`), or target the tab by `id`/URL instead of a " +
      "number. Note the dictionary: a `tab` has no `index` property — the number lives on the window as " +
      "`active tab index`, so `index of active tab` is what produces `Can't make index of «class acTa» … " +
      "(-1700)`. Guard with `count of tabs of window N` before setting `active tab index`.",
  },
  {
    // [P3-61 2026-10-28] -1700 coercion had NO rule at all (no hint = the model
    // re-sends the same expression). Two real shapes: GraceRoy 12:35Z
    // `Can’t make index of «class acTa» of window 1 … into type Unicode text. (-1700)`
    // and Fay 14:35Z `Can’t make application "Google Chrome" into type specifier.`
    // The second is JXA syntax (`Application("Google Chrome")`) pasted into
    // AppleScript, or an app object used where the parser wants a specifier.
    re: /into type specifier\.?\s*\(-1700\)|into type Unicode text\.?\s*\(-1700\)|index of «class acTa»/i,
    hint:
      "-1700 is a coercion failure: the thing on the left is an OBJECT (a tab reference, or the app " +
      "itself), not a value you can concatenate or set. In Chrome's dictionary a `tab` has no `index` — " +
      "the window does: use `active tab index of window N` (integer, writable) instead of " +
      '`index of active tab`. `can\'t make application "…" into type specifier` means JXA syntax ' +
      '(`Application("Google Chrome")`) was pasted into an AppleScript file, or the app object was used ' +
      "where a specifier was required — keep one dialect per script and put every term inside " +
      '`tell application "Google Chrome" … end tell`. Coerce with `as text` only on plain values.',
  },
  {
    // [P3-26 2026-10-27] -1719 is overloaded, and this table used to route the bare
    // code to Accessibility. 5 of the 6 fleet records carrying -1719 are
    // `Can't get process 1 whose name contains "…". Invalid index. (-1719)` — the
    // named app/window simply is not there. Telling the model to go enable
    // Accessibility sends it to a System Settings dialog that cannot fix it, and
    // macOS localizes this text (mini2 logged 索引錯誤), so match the wording in
    // both languages. Specific text must win over the code — this rule sits
    // ABOVE the accessibility one on purpose.
    re: /Invalid index\.?\s*\(-1719\)|索引錯誤|Can.t get (process|window|application process) .*whose name contains/i,
    hint:
      "Nothing exists at that name/index — this is not a permission problem, so no System Settings " +
      "dialog will help. The app is not running, or the window index shifted when a window closed. " +
      'Enumerate before addressing: `osascript -e \'tell application "System Events" to get name of ' +
      "every process whose background only is false'` (or `pgrep -fl <name>`), and for windows check " +
      "`count of windows` before `window N` — never re-send the same name-and-index guess.",
  },
  {
    // [P3-36 2026-10-27] Windows cmd.exe parsed the remote script. 6h audit:
    // 6× `'X' is not recognized as an internal or external command` on Eric, all
    // the same shape — `ssh win 'wsl -d Ubuntu-24.04 bash -lc "grep -E "A|B" …"'`.
    // cmd.exe has no backslash escape, so `\"` ends the quote (the backslash is
    // literal), single quotes are not quotes at all, and the `|` inside the grep
    // pattern becomes a CMD PIPE — cmd then runs the second alternative as a
    // program: 'CHART-BUDGET', 'def', 'COMPARING', 'RESULT', 'base64'. Every retry
    // added more escaping, which cannot work against cmd. Nothing in the message
    // says the other end is not bash, so the class repeats.
    re: /is not recognized as an internal or external command|operable program or batch file/i,
    hint:
      "That wording is Windows cmd.exe — the remote end parsed this as a CMD line, not bash. cmd.exe has no " +
      'backslash escape (`\\"` closes the quote instead of escaping it) and ignores single quotes, so every ' +
      '`|`, `&`, `;`, `>` inside a "quoted" remote script becomes a cmd operator. These records are all ' +
      '`grep -E "A|B"` where the `|` split at the cmd layer and cmd tried to run `B` as a program. ' +
      "More escaping cannot fix it. Send the script over stdin instead: put it in a local file (save_file " +
      "→ /tmp/step.sh) and run `ssh <host> wsl -d <distro> -- bash -s < /tmp/step.sh` (Python: `python3 - < " +
      "/tmp/step.py`). One command per ssh call, and check the distro name once with `wsl -l -v`.",
  },
  {
    // [P3-36 2026-10-27] Same Windows lane, second failure: the distro name was
    // assumed. Eric hardcoded `Ubuntu-24.04`; the box answered `There is no
    // distribution with the supplied name` (twice, 30 min apart).
    re: /There is no distribution with the supplied name|WSL_E_DISTRO_NOT_FOUND/i,
    hint:
      "That WSL distro does not exist under the name you passed. List what is actually installed once — " +
      "`ssh <host> wsl -l -v` — and use the exact NAME from that table for every follow-up call " +
      "(`wsl -d <name>`); do not re-guess a version number. If the list is empty, WSL has no distro on " +
      "that box and the Linux lane is unavailable from here.",
  },
  {
    // [P3-36 2026-10-27] Windows-only path error. Two records (Eric 09:56Z, 10:38Z)
    // carried `The system cannot find the path specified.` with no hint: the model
    // reads it as a local macOS path problem and retries the same command.
    re: /The system cannot find the path specified/i,
    hint:
      "That sentence is Windows', not macOS' — so it came from the remote Windows box, and the path was " +
      "resolved there. cmd.exe does not expand `~`; use `%USERPROFILE%` or an explicit `C:\\` path, and " +
      "print the parent first (`dir C:\\Users`) before using a child. If the command also contained `|`, " +
      '`&` or `"` inside a quoted script, cmd split it before the path was ever evaluated — send the ' +
      "script on stdin instead (`ssh <host> wsl -d <distro> -- bash -s < /tmp/step.sh`).",
  },
  {
    // TCC Accessibility — input automation ("click/keypress") dies here.
    // Kept after the -1719 rule above: a bare -1719 is still the code osascript
    // emits for a denied Accessibility prompt in localized output, so it stays as
    // the fallback — but the specific "Invalid index" wording now wins.
    re: /not allowed assistive access|-1719/,
    hint:
      "macOS Accessibility permission is missing for the app that launched this shell (YOY Agent): " +
      "System Settings → Privacy & Security → Accessibility, enable it, then relaunch. No command " +
      "can grant this — until it is on, use DOM/CDP input (browser_trusted_input, web_click) instead of UI scripting.",
  },
  {
    // [P3-18 2026-10-27] Python 3 source-default encoding — 2 of the 14h
    // script-error records (w139c_update_plan.py:6). Reading a binary/latin-1
    // file as utf-8 raises at open(), and the traceback names `codecs`, not the
    // line the model should fix.
    re: /UnicodeDecodeError: 'utf-8' codec can't decode/i,
    hint:
      "The file is not utf-8 (or is binary). Read it explicitly: " +
      'open(path, encoding="utf-8", errors="replace") for text, or rb + .decode("utf-8","replace"); ' +
      "if it really is binary, do not decode it at all — inspect bytes or use the right parser.",
  },
  {
    // A script that ran from the wrong cwd (or a path built by hand) — the
    // traceback points at the open() line, which is already correct.
    re: /FileNotFoundError: \[Errno 2\] No such file or directory: '([^']+)'/i,
    hint:
      "The script's cwd is not what you assume. Print os.getcwd() and os.path.exists(path) first, " +
      "and build paths from __file__ (os.path.dirname(os.path.abspath(__file__))) or pass an absolute path.",
  },
  {
    // Mixed tabs/spaces — Python refuses to guess. Cheap to name, saves a rewrite.
    re: /IndentationError|TabError: inconsistent use of tabs/i,
    hint:
      "Mixed tabs and spaces (or a bad indent level). Re-indent the named line block with spaces only — " +
      "python3 -m tabnanny <file> finds the exact line.",
  },
  {
    // Network from a script: the traceback ends in the library, not the cause.
    re: /(requests\.exceptions\.(ConnectionError|Timeout)|urllib\.error\.URLError|httpx\.[A-Za-z]*Error)/i,
    hint:
      "The request never reached the server. Check the URL/host+port and that the target is listening " +
      "(curl -sS -o /dev/null -w '%{http_code}' <url>), then add an explicit timeout to the client call.",
  },
  {
    // TCC Automation — sending Apple events to another app.
    re: /-1743|Not authorized to send Apple events/i,
    hint:
      "macOS Automation permission is missing: System Settings → Privacy & Security → Automation → " +
      "allow YOY Agent to control <that app>. One-time grant, then retry once; if the dialog cannot be " +
      "answered, drive the app through its CLI or a CDP/browser tool instead.",
  },
];

/**
 * @param {string} stderr
 * @param {string} stdout
 * @returns {string|null} one-line actionable hint, or null when unrecognised
 */

function shellHint(stderr, stdout) {
  const hay = `${String(stderr || "")}\n${String(stdout || "")}`;
  if (!hay.trim()) return null;
  for (const { re, hint, build } of HINTS) {
    if (re.test(hay)) return build ? build(hay) : hint;
  }
  const pyInShell = pythonInShellHint(hay);
  if (pyInShell) return pyInShell;
  return pythonTracebackHint(hay);
}

module.exports = { shellHint, HINTS, pythonInShellHint, moduleNotFoundHint, MODULE_DISTRIBUTIONS };
