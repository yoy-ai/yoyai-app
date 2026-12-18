/**
 * shell-preflight/ssh.js — ssh / remote-box / connect-refused hints.
 * [AME C477] Extracted VERBATIM from shell-preflight.js (single-change split).
 * Behaviour contract: byte-identical outputs, facade re-exports everything.
 */
const { _stripQuoted } = require("./cmd-utils");
const { _SELF_SILENCE_TOKENS } = require("./stderr-silence");
const { _curlSilenceToken } = require("./stderr-silence");

// ───────────────────────────────────────────────────────────────────────────
// [P3-118 2026-10-30] When the failing step is `ssh`, the two stock readings
// above are both wrong, and the fleet paid for them in retry loops.
//
// Fleet evidence (Eric, `~/YOY/Eric/system/failure-log.jsonl`, last 200 rows):
// 87 of them are `shell_exec` and 12 of those failed with the wrapper's
// `with no stderr` shape; 7 of the 12 got NO hint at all, and the other 5 got
// P3-86 — which accused a token that cannot be the cause. The three measured
// 255 rows are three DIFFERENT failures wearing one message:
//   2026-10-27T10:11:31Z `ssh yoy_win_r1 "wsl …" 2>/dev/null`   → real
//     local suppressor, but the advice said "the exit code is the last
//     command's status" (nothing about the remote side).
//   2026-10-27T10:11:38Z `printf … | ssh yoy_win_r1 "wsl -d Ubuntu-22.04 --
//     bash -s" 2>/dev/null` → payload came back as UTF-16LE, so the ONE useful
//     line (`WSL_E_DISTRO_NOT_FOUND`, "There is no distribution with the
//     supplied name.") read as `T\0h\0e\0r\0e\0…` and was discarded.
//   2026-10-30T06:34:57Z `ssh -o ConnectTimeout=20 yoy_win_r1 "bash -ls -c 'ls
//     … 2>/dev/null'" 2>&1` → `Access is denied.` and P3-86 told the agent its
//     own `2>/dev/null` ate the message — but that token is INSIDE the quoted
//     remote string (it runs on the far side) and the local redirect was `2>&1`.
//     Following that advice re-runs the same ssh call for the same 255.
//
// ssh(1): 255 is ssh's OWN status, returned when ssh itself cannot get to the
// point of running the command. So the remote string is never the suspect, and
// a redirect inside it can neither silence nor reveal anything locally.
// Hints only — execution untouched.
// ── SECURITY NOTE (T2-BC ReDoS wave-5, Grace debt beat 2026-11-16) ──────────
// security/detect-unsafe-regex flags 4 patterns in this file. All four are
// BOUNDED per debt spec option (b) (#3109/#3112/#3114 documented-suppression
// precedent), NOT exploitable, NOT dead:
//  • _SSH_STEP / _OTHER_BOX_STEP — the leading transport alternation is anchored
//    (^ / a single punctuation char / a literal keyword) and the trailer is
//    (?:[^\\s|;&]+\\s+){0,3}: at most 3 iterations, and the two atoms are disjoint
//    ([^...] never matches whitespace, \\s+ requires it), so there is no two-way
//    split for the engine to backtrack over.
//  • _LOOPBACK_HOST — anchored ^...$, all-literal alternatives plus \\d{1,3}.
//  • the URL extractor in _connectRefusedHint — one optional nested \\d+ group,
//    no repeated overlapping character class.
// MEASURED 2026-11-16 by this beat (adversarial inputs, 10k -> 160k chars,
// warm x2 + best-of-3 wall clock, node v24.20.0):
//    _SSH_STEP     host-spam   0.01ms@10k -> 0.18ms@160k  (x1.97-2.00 / doubling)
//    _SSH_STEP     pipe-spam   0.05ms@10k -> 0.70ms@160k  (x1.91-2.00)
//    _OTHER_BOX_STEP host-spam 0.01ms@10k -> 0.17ms@160k  (x1.94-2.00)
//    _OTHER_BOX_STEP pipe-spam 0.05ms@10k -> 0.72ms@160k  (x1.97-2.00)
//    _LOOPBACK_HOST            0.00ms flat through 160k    (x1.00)
//    URL extractor bracket-spam 0.01ms@10k -> 0.22ms@160k (x1.90-2.00)
//    URL extractor host-spam    0.01ms@10k -> 0.08ms@160k (x1.92-2.00)
// Linear in input length (quadratic would be ~4x per doubling) => no ReDoS.
// Input is a shell command string from the agent loop; these are HINTS ONLY and
// never gate execution. If a caller ever routes unbounded attacker-controlled
// text here, re-measure before removing this suppression.
/* eslint-disable security/detect-unsafe-regex -- 4 RE entries justified + MEASURED linear in SECURITY NOTE above (T2-BC wave-5) */
const _SSH_STEP = /(?:^|[|;&\n(]|\b(?:sudo|time|nohup|env|command|xargs)\s)\s*(?:[^\s|;&]+\s+){0,3}ssh\s/;

/**
 * Does this command line actually RUN ssh (as opposed to mentioning it)?
 * Quoted text is stripped first, so `grep -rn "ssh " …` and `git commit -m`
 * never qualify.
 * @param {string} cmd raw shell command
 * @returns {boolean}
 */
function _runsSsh(cmd) {
  return _SSH_STEP.test(_stripQuoted(String(cmd || "")));
}

const _OTHER_BOX_STEP =
  /(?:^|[|;&\n(]|\b(?:sudo|time|nohup|env|command|xargs)\s)\s*(?:[^\s|;&]+\s+){0,3}(?:ssh|wsl|docker\s+(?:exec|run)|kubectl\s+exec)\s/;

/**
 * Does the failing command run its python on ANOTHER machine? Two independent
 * proofs, so a command truncated mid-line still qualifies:
 *  - the transport itself (`ssh` / `wsl` / `docker exec` / `kubectl exec`), or
 *  - an absolute `/root/…` path, which no local user on this host can read.
 * Only used to stop the hint from handing out a LOCAL probe that cannot work.
 * @param {string} cmd raw command (quotes intact)
 * @returns {boolean}
 */
function _runsRemoteBox(cmd) {
  const raw = String(cmd || "");
  if (!raw) return false;
  if (_OTHER_BOX_STEP.test(_stripQuoted(raw))) return true;
  return /(?:^|[\s'"=(])\/root\//.test(raw);
}

/**
 * Decode the `Last output:` payload when the far side answered in UTF-16LE.
 * Windows `wsl.exe` writes wide chars, the local capture keeps the NUL bytes,
 * and the model reads the result as garbage — so the one line that names the
 * failure is thrown away as noise.
 * @param {string} out failure text
 * @returns {string|null} the decoded sentence, or null when it is not UTF-16
 */
function _utf16Payload(out) {
  const m = /Last output:\n([\s\S]*?)(?:\n\[cmd\]|$)/.exec(String(out || ""));
  if (!m) return null;
  const seg = m[1];
  if (seg.length < 16) return null;
  let zeros = 0;
  for (let i = 1; i < seg.length; i += 2) if (seg[i] === "\u0000") zeros++;
  if (zeros < seg.length / 6) return null; // not wide enough to be UTF-16LE
  let txt = "";
  try {
    txt = Buffer.from(seg, "latin1").toString("utf16le");
  } catch {
    return null;
  }
  txt = txt
    .replace(/[\u0000\r]+/g, "")
    .replace(/\s+/g, " ")
    .trim();
  return txt.length >= 4 ? txt.slice(0, 300) : null;
}

/**
 * Diagnose a failure whose failing step is `ssh`.
 * @param {string} cmd raw shell command
 * @param {string} out failure text
 * @returns {string|null} hint text, or null when the cause is not provable
 */
function _sshRemoteHint(cmd, out) {
  const s = String(out || "");
  const raw = typeof cmd === "string" ? cmd : "";
  if (!s || !raw || !_runsSsh(raw)) return null;
  if (/Command timed out after|BLOCKED pre-spawn|killed after \d+/i.test(s)) return null; // P3-104 owns timeouts
  if (_SSH_TRANSPORT_RE.test(s)) return null; // P3-120 owns a connection that never opened
  const bare = _stripQuoted(raw);
  const local = _SELF_SILENCE_TOKENS.find((t) => t.re.test(bare)); // after the ssh word, unquoted
  const remote = _SELF_SILENCE_TOKENS.find((t) => t.re.test(raw)); // somewhere (may be far side)
  const noStderr = /with no stderr/i.test(s);
  if (!noStderr) return null; // stderr came back: the child named its own step
  const wide = _utf16Payload(s);

  if (/\bExit code 255\b/.test(s)) {
    if (wide) {
      // The decoded sentence IS the diagnosis, so it outranks everything else.
      return (
        "`ssh` exited 255, which is ssh's OWN status (ssh(1)), not the remote command's: the remote command never ran, so nothing inside the quoted remote string can be the cause. " +
        `The output is UTF-16LE (Windows wide chars), which is why it looked like garbage. Decoded it says: \`${wide}\`. ` +
        "That message comes from the remote/WSL layer, not from your command — fix what it names, then re-run the same ssh call unchanged."
      );
    }
    if (local) {
      return (
        "`ssh` exited 255 — ssh's OWN status code (ssh(1)), not the remote command's — and the " +
        `\`${local.label}\` on this ssh call deleted the sentence that said why. ` +
        "Drop THAT ONE token and re-run the same ssh call: the remote command never started, so the quoted remote string is not what to fix."
      );
    }
    let tail;
    if (/Access is denied/i.test(s)) {
      tail =
        "The surviving line is the Windows OpenSSH authorization layer refusing the login. For an ADMIN account the key must live in " +
        "`C:\\ProgramData\\ssh\\administrators_authorized_keys` (`~/.ssh/authorized_keys` is ignored for admin users). " +
        "Fix the key/authorization, then re-run this exact command — editing the remote command cannot change a 255.";
    } else if (/Last output:/i.test(s)) {
      tail =
        "The quoted output came from the ssh/WSL layer, not from your command — act on that line, and keep the ssh call as it is.";
    } else {
      tail =
        "Nothing survived, so the only thing left to look at is WHICH stage failed: re-run the SAME call once with `-v` added to ssh (DNS/TCP vs `Permission denied (publickey)`), then fix that.";
    }
    return (
      "`ssh` exited 255, which is ssh's OWN status (ssh(1)), not the remote command's: ssh never started the remote shell, so nothing inside the quoted remote string " +
      "(`2>/dev/null`, `head`, `cd`) ran and no edit to it can change a 255. " +
      tail
    );
  }

  if (remote && !local) {
    return (
      `The \`${remote.label}\` here sits INSIDE the quoted remote command, so it executes on the FAR side: it deletes that step's stderr before ssh can ship it home. ` +
      "Removing it locally — or swapping it for `2>&1` on the ssh call — changes nothing. Remove it from the REMOTE string (or end the remote step with `2>&1`) and re-run: that deleted message is the whole diagnosis."
    );
  }
  return null;
}

// ───────────────────────────────────────────────────────────────────────────
// [P3-120 2026-10-31] When ssh never OPENED the connection, every claim below
// (heredoc shape, `;`, `&&`, self-silenced stderr, "the last command's own
// status") is about a local wrapper that demonstrably worked — and the P3-118
// branch never sees these rows, because ssh's own stderr DID come back
// (`ssh: connect to host … port 22: Operation timed out`), so the `with no
// stderr` gate is false.
//
// Fleet evidence (Eric, 2026-10-30T06:09Z→20:09Z, failure-log 14h): 27 of 39
// Eric rows are this one line, every beat, ~5-6 minutes apart, each burning
// 20-40s of ssh connect timeout against `<hq-host>` (a Windows
// box that was simply off). The ROW-LEVEL damage was the hint that fired
// instead: 2026-10-30T20:02:03Z returned
//   `ssh: connect to host <hq-host> port 22: Operation timed out`
//   + "multi-line heredocs are the most brittle shape here — write it with
//      save_file and run the file"
// i.e. the heredoc HAD written /tmp/_b.sh correctly (the same shape worked
// minutes earlier) and the model was sent to rewrite a transport that was not
// the problem; 2026-10-30T18:21:04Z got NO hint at all. The failure is one TCP
// fact: no packet came back, so the remote shell never started and no edit to
// the remote command, the heredoc body or the retry cadence can change it.
// Hints only; execution untouched.
const _SSH_TRANSPORT_RE =
  /ssh: connect to host ([^\s:]+) port (\d+): (operation timed out|connection timed out|connection refused|network is unreachable|no route to host|host is down|connection reset by peer)|ssh: could not resolve hostname ([^\s:]+):/i;

/** Tailscale/CGNAT range (100.64.0.0/10) — a tailnet peer, not a routable IP. */
const _TAILNET_IP = /^100\.(?:6[4-9]|[7-9]\d|1[01]\d|12[0-7])\.\d{1,3}\.\d{1,3}$/;

/**
 * Diagnose an ssh step whose TCP connection never opened.
 * @param {string} cmd raw shell command
 * @param {string} out failure text
 * @returns {string|null} hint text, or null when the cause is not provable
 */
function _sshTransportHint(cmd, out) {
  const s = String(out || "");
  if (!s) return null;
  if (/Command timed out after|BLOCKED pre-spawn|killed after \d+/i.test(s)) return null; // P3-104 owns the kill
  const m = _SSH_TRANSPORT_RE.exec(s);
  if (!m) return null;
  // The sentence itself is ssh's own stderr (no shell, no remote command emits
  // `ssh: connect to host …`), so it is stronger proof that ssh RAN than the
  // command string is — and the command string is not always available: the
  // failure log truncates `args` at 201 chars, which is exactly what the long
  // heredoc probes hit.
  const name = m[4]; // DNS failure has no host/port pair
  const host = m[1] || name;
  const port = m[2] || "22";
  const why = (m[3] || "").toLowerCase();

  if (name) {
    return (
      `\`ssh: Could not resolve hostname ${name}\` means the NAME never became an address, so no TCP connection was attempted and the far side ran nothing — ` +
      "this is a name/typo problem, not a shell or remote-command problem (`tailscale status` lists the exact tailnet names that exist). " +
      "Re-sending the same string cannot resolve it; fix the host part of the ssh call."
    );
  }

  const head =
    `\`ssh: connect to host ${host} port ${port}: ${m[3]}\` is a connection-level failure: ssh never opened the TCP connection to ${host}:${port}, ` +
    "so the remote shell never started and NOTHING in the remote command ran — not the quoted remote string, not the heredoc body that fed it, not the `cd`/`2>/dev/null`/`head` inside it. " +
    "Every retry of this same call hits the same wall, so rewriting the command is wasted turns:";

  if (why === "connection refused" || why === "connection reset by peer") {
    return (
      head +
      ` the machine answered and REFUSED — it is reachable, but nothing is listening on port ${port} (sshd is not running there, or the port was closed). ` +
      "That is a fact about the far machine: start sshd / check the port there, then re-run this exact command unchanged."
    );
  }

  if (why === "network is unreachable" || why === "no route to host" || why === "host is down") {
    return (
      head +
      " the network layer has no path to that address at all (the local routing table or the VPN/tailnet refused to carry the packet). " +
      `Check the transport itself once (\`tailscale status\` / \`ping -c 1 ${host}\`), then fix reachability before touching the command.`
    );
  }

  const parts = [head];
  parts.push(
    " the TCP SYN went out and nothing came back, which normally means the far machine is off, asleep, or not on the tailnet right now.",
  );
  if (_TAILNET_IP.test(host)) {
    parts.push(
      `${host} is a Tailscale address (100.64.0.0/10), so the peer is one of your own machines: \`tailscale status | grep ${host}\` answers in one call, and \`tailscale ping ${host}\` distinguishes "peer offline" from "peer up but sshd down".`,
    );
  }
  if (/\bno reply\b/i.test(s)) {
    parts.push(
      "The `no reply` line above already says the peer did not answer at the tailnet layer either — it is offline.",
    );
  }
  parts.push(
    "While it stays offline this call cannot succeed: probe ONCE, report the peer as down, and resume when it answers — repeating the same probe on a timer for hours only re-burns the connect timeout and changes nothing.",
  );
  return parts.join("");
}

// ───────────────────────────────────────────────────────────────────────────
// [P3-99 2026-10-30] Exit 7 on a LOOPBACK port is a target-state fact, not a
// shell or code problem — and nothing in the hint set said so. The P3-63
// catch-all actively mis-filed it as "the exit code is simply the last command's
// own status … read the output above", but there IS no output above: `-s` ate
// it. So the agent re-sent the same curl. Brian burned 5 turns on `:9222`
// (2026-10-28T11:39Z → 2026-10-29T09:48Z) across five different probe shapes
// (`/json`, `/json/list`, `/json/version`, `lsof`, `-o file` + `wc`), never once
// asking what should be listening. The answer is in this repo: the browser
// tools (`web_navigate`/`web_get_text` …) run the CDP lane, which calls
// `ensureChromeWithDebug()` and LAUNCHES Chrome with the debug port when it is
// closed — a hand-rolled curl never launches anything, so every retry is a
// guaranteed refusal. Hints only; execution untouched.
const _LOOPBACK_HOST = /^(?:localhost|127(?:\.\d{1,3}){3}|\[?::1\]?|0\.0\.0\.0|\[::\])$/i;

/**
 * Diagnose a refused TCP connect on a loopback port.
 * @param {string} cmd raw shell command
 * @param {string} out failure text
 * @returns {string|null} hint text, or null when the cause is not provable
 */
function _connectRefusedHint(cmd, out) {
  const s = String(out || "");
  const src = String(cmd || "");
  if (!/\bcurl\b/.test(src)) return null; // only curl's exit 7 is documented here
  if (/Command timed out after|BLOCKED pre-spawn|killed after \d+/i.test(s)) return null; // 28, not 7
  if (!/\bExit code 7\b/.test(s) && !/\bcurl: \(7\)/.test(s)) return null;
  if (/\bExit code (?!7\b)\d+\b/.test(s) && !/\bcurl: \(7\)/.test(s)) return null; // conflated chain
  const m = /https?:\/\/(\[[^\]]+\]|[^\s/:'"<>]+)(?::(\d+))?/i.exec(src);
  if (!m) return null; // no URL → nothing measured, stay silent
  const host = m[1];
  const port = m[2] || (/^https:/i.test(m[0]) ? "443" : "80");
  if (!_LOOPBACK_HOST.test(host)) return null; // a remote host is not a local-listener fact
  const silenced = _curlSilenceToken(src);
  const parts = [
    `curl exit 7 means the TCP connect was REFUSED — on ${host} port ${port} that means nothing is listening on that port right now. ` +
      "That is a fact about the machine, not about your command, so re-sending this probe cannot change the answer.",
  ];
  if (silenced) {
    parts.push(
      `\`${silenced}\` also deleted curl's own \`curl: (7) Failed to connect to ${host} port ${port} …\` line, which was the only diagnostic in the result. ` +
        "Add `S` to that flag (`-sS`) — it prints the error line and changes no exit code.",
    );
  }
  if (port === "9222") {
    parts.push(
      "Port 9222 is Chrome's DevTools port. YOY's own browser starts Chrome WITH that port: the web_* tools (`web_navigate`, `web_get_text`, …) go through the CDP lane, which calls `ensureChromeWithDebug()` and LAUNCHES Chrome when the port is closed. " +
        "A hand-rolled curl never launches anything — use `web_navigate` (or `web_agent_start`) instead of probing the port.",
    );
  } else {
    parts.push("Start whatever should own that port first, then retry — or confirm the port number you meant.");
  }
  parts.push(`\`lsof -nP -iTCP:${port} -sTCP:LISTEN\` lists the process if you need to prove it.`);
  return parts.join(" ");
}

// ───────────────────────────────────────────────────────────────────────────
// [P3-88 2026-10-29] AppleScript/osascript failures are SOURCE and
// TARGET-STATE errors, never shell-shape problems.
// Fleet evidence (14h audit 2026-10-29 21:30 — 69 osascript rows across the six
// logs): 19× `NNN:NNN: syntax error: … (-2741)`, 9× `Can't get tab N of window
// M. Invalid index. (-1719)`, 9× `Executing JavaScript through AppleScript is
// turned off (12)`, 3× `(-2700)` (a JS `return` parsed as AppleScript), plus
// `Can't get window "…" (-1728)`. The -2741 rows were told "in a `&&` chain, ANY
// failing step fails the whole chain" — a lead that sends the model to re-split
// a shell command that already ran, while the real defect is character NNNN of
// the source it just wrote; the -1719/-1728 rows got no hint at all and retried
// the same stale index. Hints only — execution is untouched.
// ───────────────────────────────────────────────────────────────────────────
// [P3-102 2026-10-30] A pipeline reports only its LAST stage's status, so a
// dead producer upstream is INVISIBLE and the last stage's parse error is all
// the model ever sees.
//
// Fleet evidence (all six logs, byte-exact) — every row below is a parser
// complaining at `char 0`, i.e. ZERO bytes arrived, while the step on the left
// of the `|` is the one that actually failed:
//   GraceRoy    2026-10-28T11:39:27Z `curl -s http://localhost:9222/json 2>/dev/null | python3 -c "…json.load(sys.stdin)…"`
//               → JSONDecodeError: Expecting value: line 1 column 1 (char 0)
//               (curl was refused on 9222; `-s` AND `2>/dev/null` deleted its
//                `curl: (7)` line, so P3-99's refused-connect diagnosis — which
//                needs exit 7 or `curl: (7)` in the text — could NOT fire either.)
//   Brian       2026-10-27T12:08:13Z `gh api repos/…/check-runs/… 2>&1 | python3 -c "…json.load(sys.stdin)…"`
//   EvalInstance 2026-10-20T04:48:28Z `curl -s "https://api.openalex.org/…" | python3 -c "…"`
//   EvalInstance 2026-10-19T14:16:36Z `curl -sL "https://en.wikipedia.org/w/api.php?…" | python3 -c "…"`
//   Fay         2026-10-27T02:52:39Z `cat ~/tasks/scheduled.json 2>/dev/null | python3 -c "…"`
// The old hint set told them “the payload is not the format you assumed” (a
// payload that does not exist) or re-stated the traceback; nothing said the
// status belongs to the RIGHT-hand stage. Hints only — execution untouched.

module.exports = {
  _SSH_STEP,
  _OTHER_BOX_STEP,
  _SSH_TRANSPORT_RE,
  _runsSsh,
  _runsRemoteBox,
  _utf16Payload,
  _sshRemoteHint,
  _TAILNET_IP,
  _sshTransportHint,
  _LOOPBACK_HOST,
  _connectRefusedHint,
};
/* eslint-enable security/detect-unsafe-regex */
