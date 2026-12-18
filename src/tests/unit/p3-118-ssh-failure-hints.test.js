"use strict";

/**
 * P3-118 — `ssh` is the failing step: neither "the last command's own status"
 * nor "your own `2>/dev/null` ate the message" describes what happened.
 *
 * Fleet evidence: Eric's `~/YOY/Eric/system/failure-log.jsonl` is 87/200 ssh
 * rows; 12 of them failed with the wrapper's `with no stderr` shape, 7 got no
 * hint at all, and the 3 rows that returned exit 255 are three DIFFERENT
 * failures wearing one message (all reproduced verbatim below).
 *
 * Contract (additive, one-way — same rule as P3-40/P3-79/P3-86/P3-102):
 *   - fires ONLY when the command actually RUNS ssh (mentioning it is not enough)
 *   - fires ONLY on the wrapper's `with no stderr` shape (stderr that came back
 *     still names the failing step itself)
 *   - exit 255 is named as ssh's OWN status, so the remote string is withdrawn
 *     as a suspect (that is what ssh(1) documents, and what the rows show)
 *   - UTF-16LE output is decoded and quoted: the message was there all along
 *   - a redirect inside the quoted remote argument is described as far-side, so
 *     the agent stops deleting a token that cannot affect the local capture
 *   - NEVER fires for: timeouts, non-ssh commands, or stderr that came back
 */

const assert = require("node:assert");
const path = require("path");

const SRC = path.join(__dirname, "..", "..", "runtime", "loop-engine", "shell-preflight.js");
const { shellPreflightHints } = require(SRC);

const MAC = { platform: "darwin" };
const SSH255 = /exited 255/;

// ── Fleet rows, verbatim from Eric's failure log ────────────────────────────
// 2026-10-30T06:34:57.603Z — "Access is denied." with `2>&1` on the ssh call;
// P3-86 blamed the `2>/dev/null` that lives inside the quoted remote command.
const ACCESS_DENIED =
  "ssh -o ConnectTimeout=20 yoy_win_r1 \"bash -ls -c 'ls -la /root/yoy_run.sh /root/.osw_active.env 2>/dev/null; echo ---; cat /root/yoy_run.sh 2>/dev/null | head -40'\" 2>&1";
const ACCESS_DENIED_ERR =
  "Exit code 255 with no stderr. Last output:\nAccess is denied.\n[cmd] Command failed: " + ACCESS_DENIED;

// 2026-10-27T10:11:31.427Z — genuinely silenced: `2>/dev/null` sits AFTER the
// closing quote, on the ssh call itself.
const SILENCED =
  "ssh yoy_win_r1 \"wsl -d Ubuntu-22.04 -- bash -c 'tail -5 /root/OSWorld/logs/phaseC_s0.out 2>/dev/null; echo ===; pgrep -af run.py | head -3'\" 2>/dev/null";
const SILENCED_ERR = "Exit code 255 with no stderr. No output.\n[cmd] Command failed: " + SILENCED;

// 2026-10-27T10:11:38.781Z — the answer arrived as UTF-16LE and read as garbage.
const WIDE_CMD =
  "printf 'tail -4 /root/OSWorld/logs/phaseC_s0.out 2>/dev/null\\necho ===PROC===\\npgrep -af run.py\\n' | ssh yoy_win_r1 \"wsl -d Ubuntu-22.04 -- bash -s\" 2>/dev/null";
const WIDE_TEXT =
  "There is no distribution with the supplied name.\r\nError code: Wsl/Service/WSL_E_DISTRO_NOT_FOUND\r\n";
const utf16 = (s) =>
  Array.from(s)
    .map((c) => c + "\u0000")
    .join("");
const WIDE_ERR =
  "Exit code 255 with no stderr. Last output:\n" + utf16(WIDE_TEXT) + "\n[cmd] Command failed: " + WIDE_CMD;

describe("P3-118 — ssh is the failing step (behaviour)", () => {
  test("G1: `Access is denied.` names the Windows authorization layer, not a redirect", () => {
    const h = shellPreflightHints(ACCESS_DENIED, MAC, ACCESS_DENIED_ERR);
    const mine = h.find(SSH255.test.bind(SSH255));
    assert.ok(mine, "expected the ssh-255 claim, got: " + JSON.stringify(h));
    assert.match(mine, /administrators_authorized_keys/);
    assert.match(mine, /never started the remote shell|never ran/);
    assert.doesNotMatch(mine, /your OWN command threw it away/, "must not accuse a far-side redirect");
  });

  test("G1b: the far-side `2>/dev/null` is never reported as the local suppressor", () => {
    const h = shellPreflightHints(ACCESS_DENIED, MAC, ACCESS_DENIED_ERR);
    assert.equal(
      h.filter((x) => /your OWN command threw it away/.test(x)).length,
      0,
      "P3-86 must stand down for an ssh step: " + JSON.stringify(h),
    );
    assert.equal(
      h.filter((x) => /multi-statement lines are unreliable/.test(x)).length,
      0,
      "`;` advice is about the local wrapper, the `;` here is remote: " + JSON.stringify(h),
    );
  });

  test("G2: a real local suppressor on the ssh call is named, and 255 is called ssh's own", () => {
    const h = shellPreflightHints(SILENCED, MAC, SILENCED_ERR);
    const mine = h.find(SSH255.test.bind(SSH255));
    assert.ok(mine, "expected the ssh-255 claim, got: " + JSON.stringify(h));
    assert.match(mine, /2>\/dev\/null/);
    assert.match(mine, /deleted the sentence that said why/);
    assert.match(mine, /never started/);
  });

  test("G3: UTF-16LE output is decoded and quoted (the message was never missing)", () => {
    const h = shellPreflightHints(WIDE_CMD, MAC, WIDE_ERR);
    const mine = h.find(SSH255.test.bind(SSH255));
    assert.ok(mine, "expected the ssh-255 claim, got: " + JSON.stringify(h));
    assert.match(mine, /UTF-16LE/);
    assert.match(mine, /There is no distribution with the supplied name/, "decoded sentence must be quoted");
    assert.match(mine, /WSL_E_DISTRO_NOT_FOUND/);
  });

  test("G4: a redirect inside the quoted remote string is described as far-side", () => {
    const cmd = "ssh yoy_win_r1 \"bash -c 'cat /root/out.json 2>/dev/null'\"";
    const err = "Exit code 1 with no stderr. Last output:\n[cmd] Command failed: " + cmd;
    const h = shellPreflightHints(cmd, MAC, err);
    const mine = h.find((x) => /INSIDE the quoted remote command/.test(x));
    assert.ok(mine, "expected the far-side redirect claim, got: " + JSON.stringify(h));
    assert.match(mine, /FAR side/);
    assert.equal(
      h.filter((x) => /your OWN command threw it away/.test(x)).length,
      0,
      "the local capture was not silenced by a far-side token: " + JSON.stringify(h),
    );
  });

  test("G5 (negative): a local `2>/dev/null` row keeps the P3-86 advice verbatim", () => {
    const cmd = "tesseract /tmp/house_full.png /tmp/ocr_full --psm 11 2>/dev/null";
    const h = shellPreflightHints(cmd, MAC, "Exit code 1 with no stderr. No output.\n[cmd] Command failed: " + cmd);
    assert.equal(h.filter(SSH255.test.bind(SSH255)).length, 0);
    assert.equal(h.filter((x) => /your OWN command threw it away/.test(x)).length, 1);
  });

  test("G6 (negative): mentioning ssh does not qualify — only running it does", () => {
    const cmd = 'grep -rn "ssh " /Users/x/YOY/scripts/ 2>/dev/null';
    const h = shellPreflightHints(cmd, MAC, "Exit code 1 with no stderr. No output.\n[cmd] Command failed: " + cmd);
    assert.equal(h.filter(SSH255.test.bind(SSH255)).length, 0);
    assert.equal(h.filter((x) => /INSIDE the quoted remote command/.test(x)).length, 0);
  });

  test("G7 (negative): stderr that came back still owns the diagnosis", () => {
    const cmd = "ssh yoy_win_r1 \"bash -c 'cat /root/missing.json'\"";
    const err = "cat: /root/missing.json: No such file or directory\n[cmd] Command failed: " + cmd;
    const h = shellPreflightHints(cmd, MAC, err);
    assert.equal(h.filter(SSH255.test.bind(SSH255)).length, 0);
    assert.equal(h.filter((x) => /INSIDE the quoted remote command/.test(x)).length, 0);
  });

  test("G8 (negative): a timeout is P3-104's story, not an ssh story", () => {
    const h = shellPreflightHints(SILENCED, MAC, "Command timed out after 120 seconds.");
    assert.equal(h.filter(SSH255.test.bind(SSH255)).length, 0);
  });
});

describe("P3-118 — decode helper edge cases", () => {
  test("G9: ASCII output is NOT misread as UTF-16", () => {
    const cmd = 'ssh host "ls /tmp"';
    const err = "Exit code 255 with no stderr. Last output:\nAccess is denied.\n[cmd] Command failed: " + cmd;
    const h = shellPreflightHints(cmd, MAC, err);
    const mine = h.find(SSH255.test.bind(SSH255));
    assert.ok(mine);
    assert.doesNotMatch(mine, /UTF-16LE/, "plain ASCII must not be claimed as wide text");
  });
});
