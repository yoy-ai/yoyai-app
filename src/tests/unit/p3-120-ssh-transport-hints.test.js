"use strict";

/**
 * P3-120 — `ssh` never OPENED the connection: every shape claim below is about
 * a local wrapper that demonstrably worked, so they must all stand down.
 *
 * Fleet evidence: Eric, `system/failure-log.jsonl`, 2026-10-30T06:09Z→20:09Z
 * (14h window, 39 rows total): 24 rows are this one sentence —
 *   `ssh: connect to host 100.78.145.98 port 22: Operation timed out`
 * fired every beat, 5-6 minutes apart, each burning 20-40s of connect timeout
 * against a Windows box (yoy_win_r1) that was simply off.
 *
 * The row-level damage was the hint that fired INSTEAD:
 *   2026-10-30T20:02:03Z → "multi-line heredocs are the most brittle shape
 *   here … write it with `save_file` and run the file" — the heredoc had just
 *   written /tmp/_b.sh correctly (same shape succeeded minutes earlier), so the
 *   model was sent to rewrite a transport that was not the problem.
 *   2026-10-30T18:21:04Z → no hint at all.
 *   2026-10-30T18:21:04Z / 20:06:48Z → the P3-63 catch-all ("this command DID
 *   run and the stderr above names what failed") which invites a re-send of the
 *   one thing that provably cannot work.
 *
 * Contract (additive, one-way — same rule as P3-40/P3-79/P3-86/P3-118):
 *   - fires ONLY on ssh's own transport sentence (a live TCP/name failure)
 *   - names it as connection-level: the remote shell never started, so neither
 *     the remote string nor the heredoc body that fed it can be the cause
 *   - withdraws heredoc / `;` / `&&` / self-silence / catch-all claims
 *   - names the peer when it is a Tailscale address and points at ONE probe
 *   - never advises "raise the timeout" and never claims a fix in the command
 *   - NEVER fires for: timeouts (P3-104), non-ssh failures, exit-255 rows
 *     without a transport sentence (P3-118 owns those)
 */

const assert = require("node:assert");
const path = require("path");

const SRC = path.join(__dirname, "..", "..", "runtime", "loop-engine", "shell-preflight.js");
const { shellPreflightHints } = require(SRC);

const MAC = { platform: "darwin" };
const TRANSPORT = /connection-level failure/;

// ── Fleet rows, verbatim from Eric's failure log ────────────────────────────
// 2026-10-30T20:02:03Z — `args` is truncated at 201 chars by the logger, so the
// `ssh` word is NOT in the stored command; the hint must still fire (the
// sentence is ssh's own stderr).
const TRUNC_CMD =
  "cat > /tmp/_b.sh <<'EOS'\ndate\necho '=== RUN PROCS ==='\nps -eo pid,etime,args | grep run.py | grep -v grep\necho '=== DOCKER ==='\ndocker ps --format '{{.ID}} {{.Status}} {{.Names}}'\necho '=== MEM ==='\ngrep MemTotal /proc/meminfo";
const TRUNC_ERR = "ssh: connect to host 100.78.145.98 port 22: Operation timed out\n[cmd] Command failed: " + TRUNC_CMD;

// 2026-10-30T18:22:50Z — the retry that added `tailscale ping` first.
const PING_CMD =
  "sleep 30; /Applications/Tailscale.app/Contents/MacOS/Tailscale status 2>/dev/null | grep andy-laptop; ssh -o ConnectTimeout=10 yoy_win_r1 'echo SSH_OK; hostname; date'";
const PING_ERR =
  'ping "100.78.145.98" timed out\nping "100.78.145.98" timed out\n2026/10/31 05:28:42 no reply\nssh: connect to host 100.78.145.98 port 22: Operation timed out\n[cmd] Command failed: ' +
  PING_CMD;

describe("P3-120 — ssh could not open the connection (behaviour)", () => {
  test("H1: a connect timeout is named as connection-level, and the command is withdrawn", () => {
    const h = shellPreflightHints(TRUNC_CMD, MAC, TRUNC_ERR);
    const mine = h.find(TRANSPORT.test.bind(TRANSPORT));
    assert.ok(mine, "expected the transport claim, got: " + JSON.stringify(h));
    assert.match(mine, /never opened the TCP connection to 100\.78\.145\.98:22/);
    assert.match(mine, /remote shell never started/);
    assert.match(mine, /NOTHING in the remote command ran/);
    assert.doesNotMatch(mine, /raise|increase|longer timeout/i, "must not advise a bigger timeout");
  });

  test("H2: the heredoc shape claim stands down (it was the wrong lead on this row)", () => {
    const h = shellPreflightHints(TRUNC_CMD, MAC, TRUNC_ERR);
    assert.equal(
      h.filter((x) => /heredocs are the most brittle shape/.test(x)).length,
      0,
      "the heredoc wrote the file: " + JSON.stringify(h),
    );
    assert.equal(h.filter((x) => /DID reach the interpreter/.test(x)).length, 0);
  });

  test("H3: `;` / `&&` shape claims stand down as well", () => {
    const cmd = "cat /tmp/_b.sh && ssh yoy_win_r1 'bash -ls' && echo DONE-OK";
    const err = "ssh: connect to host 100.78.145.98 port 22: Operation timed out\n[cmd] Command failed: " + cmd;
    const h = shellPreflightHints(cmd, MAC, err);
    assert.ok(h.find(TRANSPORT.test.bind(TRANSPORT)), "expected the transport claim, got: " + JSON.stringify(h));
    assert.equal(h.filter((x) => /multi-statement lines are unreliable/.test(x)).length, 0);
    assert.equal(h.filter((x) => /in a `&&` chain, ANY failing step/.test(x)).length, 0);
    assert.equal(h.filter((x) => /this command DID run/.test(x)).length, 0, "the catch-all must not invite a re-send");
  });

  test("H4: a Tailscale peer is named as a peer, with ONE probe to run", () => {
    const h = shellPreflightHints(PING_CMD, MAC, PING_ERR);
    const mine = h.find(TRANSPORT.test.bind(TRANSPORT));
    assert.ok(mine, "expected the transport claim, got: " + JSON.stringify(h));
    assert.match(mine, /Tailscale address \(100\.64\.0\.0\/10\)/);
    assert.match(mine, /tailscale status \| grep 100\.78\.145\.98/);
    assert.match(mine, /`no reply` line above already says the peer did not answer/);
    assert.match(mine, /repeating the same probe on a timer for hours/, "retry cadence must be named");
  });

  test("H5: a routable host is not described as a tailnet peer", () => {
    const cmd = "ssh -o ConnectTimeout=10 build@10.0.0.9 'uptime'";
    const err = "ssh: connect to host 10.0.0.9 port 22: Operation timed out\n[cmd] Command failed: " + cmd;
    const mine = shellPreflightHints(cmd, MAC, err).find(TRANSPORT.test.bind(TRANSPORT));
    assert.ok(mine, "expected the transport claim");
    assert.doesNotMatch(mine, /Tailscale address/);
    assert.match(mine, /far machine is off, asleep, or not on the tailnet/);
  });

  test("H6: `Connection refused` is the opposite fact — the host IS up", () => {
    const cmd = "ssh yoy_win_r1 'echo hi'";
    const err = "ssh: connect to host 100.78.145.98 port 22: Connection refused\n[cmd] Command failed: " + cmd;
    const mine = shellPreflightHints(cmd, MAC, err).find(TRANSPORT.test.bind(TRANSPORT));
    assert.ok(mine, "expected the refused claim");
    assert.match(mine, /answered and REFUSED/);
    assert.match(mine, /nothing is listening on port 22/);
    assert.doesNotMatch(mine, /peer is offline|nothing came back/);
  });

  test("H7: an unresolvable hostname never attempted TCP", () => {
    const cmd = "ssh yoy-winn_r1 'echo hi'";
    const err =
      "ssh: Could not resolve hostname yoy-winn_r1: nodename nor servname provided, or not known\n[cmd] Command failed: " +
      cmd;
    const h = shellPreflightHints(cmd, MAC, err);
    const mine = h.find((x) => /never became an address/.test(x));
    assert.ok(mine, "expected the DNS claim, got: " + JSON.stringify(h));
    assert.match(mine, /tailscale status/);
  });
});

describe("P3-120 — negatives", () => {
  test("H8 (negative): a timeout is P3-104's story, even when ssh is in the command", () => {
    const cmd = "ssh yoy_win_r1 'sleep 600'";
    const h = shellPreflightHints(cmd, MAC, "Command timed out after 120 seconds.\n\nNO OUTPUT AT ALL before the kill");
    assert.equal(h.filter(TRANSPORT.test.bind(TRANSPORT)).length, 0);
  });

  test("H9 (negative): exit 255 without a transport sentence stays P3-118's", () => {
    const cmd = "ssh -o ConnectTimeout=20 yoy_win_r1 \"bash -ls -c 'ls -la /root/yoy_run.sh 2>/dev/null'\" 2>&1";
    const err = "Exit code 255 with no stderr. Last output:\nAccess is denied.\n[cmd] Command failed: " + cmd;
    const h = shellPreflightHints(cmd, MAC, err);
    assert.equal(h.filter(TRANSPORT.test.bind(TRANSPORT)).length, 0);
    assert.ok(
      h.find((x) => /exited 255/.test(x)),
      "the P3-118 text still owns this row",
    );
  });

  test("H10 (negative): a remote command failure that DID connect is untouched", () => {
    const cmd = "ssh yoy_win_r1 \"bash -c 'cat /root/missing.json'\"";
    const err = "cat: /root/missing.json: No such file or directory\n[cmd] Command failed: " + cmd;
    assert.equal(shellPreflightHints(cmd, MAC, err).filter(TRANSPORT.test.bind(TRANSPORT)).length, 0);
  });

  test("H11 (negative): a local failure that merely quotes the sentence stays silent", () => {
    const cmd = "grep -rn 'ssh: connect to host' /Users/macmini1/YOY/Eric/system/failure-log.jsonl | head -3";
    const h = shellPreflightHints(cmd, MAC, "Exit code 0\n[cmd] Command failed: " + cmd);
    assert.equal(h.filter(TRANSPORT.test.bind(TRANSPORT)).length, 0);
  });

  test("H12 (negative): the local body of the probe is not blamed either way", () => {
    const h = shellPreflightHints(TRUNC_CMD, MAC, TRUNC_ERR);
    assert.equal(
      h.filter((x) => /your OWN command threw it away/.test(x)).length,
      0,
      "there is no `2>/dev/null` on this row: " + JSON.stringify(h),
    );
  });
});
