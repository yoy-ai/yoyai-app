/**
 * P3-123 — a shell STARTUP warning is not a diagnosis.
 *
 * Fleet evidence (all 1 428 failure-log rows on the three boxes, scanned
 * 2026-10-31): exactly 3 rows have a child's stderr made up ENTIRELY of benign
 * shell startup notices. All 3 are Eric's OSWorld beat on 2026-10-30 —
 * 14:48:07Z, 14:48:20Z, 14:49:17Z, i.e. three tries in 70 seconds against a
 * Windows peer — and all 3 carried:
 *
 *   your 131072x1 screen size is bogus. expect trouble
 *   [cmd] Command failed: …
 *
 * with the hint tail "this command DID run and the stderr above names what
 * failed — that message is the actionable one: read it and fix that step rather
 * than re-sending the same shell." There is nothing in that line to fix: bash
 * prints it at startup from a nonsensical terminal geometry, before any command
 * runs. Advice that cannot be acted on leaves re-sending as the only move, and
 * that is what the log shows — the same ssh call again, then a base64 detour.
 *
 * Contract: fires ONLY on the wrapper's `[cmd] Command failed:` shape AND when
 * every non-empty stderr line is a known startup notice. One real line
 * anywhere withdraws the whole hint (negative controls below).
 */

const assert = require("node:assert");
const path = require("path");

const SRC = path.join(__dirname, "..", "..", "runtime", "loop-engine", "shell-preflight.js");
const { shellPreflightHints } = require(SRC);

const MAC = { platform: "darwin" };
const WARN = "your 131072x1 screen size is bogus. expect trouble";

// ── The three live rows, verbatim ───────────────────────────────────────────
const CMD_HEREDOC =
  "ssh -o ConnectTimeout=20 yoy_win_r1 'bash -ls' < /Users/macmini1/YOY/Eric/workspace/projects/_b.sh";
const CMD_REDIRECT =
  "cat > /tmp/_osw_probe.sh <<'EOF'\nset -u\necho hello\nEOF\nssh -o ConnectTimeout=20 yoy_win_r1 'bash -ls' < /tmp/_osw_probe.sh; echo RC=$?";
const CMD_PIPE =
  "cat /Users/macmini1/YOY/Eric/workspace/projects/_b.sh | ssh -o ConnectTimeout=20 yoy_win_r1 'bash -ls'; echo RC=$?";

const text = (cmd, stderr) => `${stderr}\n[cmd] Command failed: ${cmd}`;

function hints(cmd, stderr) {
  return shellPreflightHints(cmd, MAC, text(cmd, stderr)).join("\n");
}

describe("P3-123 startup warning is not a diagnosis", () => {
  describe("the live rows get the truthful advice", () => {
    for (const [name, cmd] of [
      ["script on stdin (14:48:07Z)", CMD_HEREDOC],
      ["script redirected (14:48:20Z)", CMD_REDIRECT],
      ["script piped (14:49:17Z)", CMD_PIPE],
    ]) {
      it(`${name} names the warning and stops the re-send`, () => {
        const out = hints(cmd, WARN);
        assert.match(out, /STARTUP warning/);
        assert.match(out, /names no file, no step and no exit status/);
        assert.match(out, /ONLY line stderr contained/);
        assert.match(out, /Re-sending the same call unchanged cannot produce a different result/);
        // the false claim it used to make
        assert.doesNotMatch(out, /stderr above names what failed/);
        assert.doesNotMatch(out, /that message is the actionable one/);
      });
    }

    it("an ssh delivery gets a concrete no-PTY next step", () => {
      const out = hints(CMD_HEREDOC, WARN);
      assert.match(out, /ssh -T <host> 'bash -s' < \/path\/script\.sh/);
      assert.match(out, /== rc=\$\?/);
    });

    it("the heredoc / `;` / `&&` accusations stand down — they were unproven", () => {
      const out = hints(CMD_REDIRECT, WARN);
      assert.doesNotMatch(out, /brittle|multi-line heredoc/i);
      assert.doesNotMatch(out, /multi-statement lines are unreliable/);
      assert.doesNotMatch(out, /ANY failing step fails the whole chain/);
    });

    it("a local command (no ssh) still gets one step-reporting action", () => {
      const cmd = "bash /tmp/build.sh";
      const out = hints(cmd, "bash: no job control in this shell");
      assert.match(out, /STARTUP warning/);
      assert.match(out, /bash -x|== rc=\$\?/);
      assert.doesNotMatch(out, /ssh -T/);
    });
  });

  describe("negative controls — a real failure keeps its own advice", () => {
    it("a warning line plus a real error is NOT warning-only", () => {
      const cmd = "cd /tmp && ls -la missing.txt && cat missing.txt";
      const out = hints(cmd, `${WARN}\ncat: missing.txt: No such file or directory`);
      assert.doesNotMatch(out, /STARTUP warning/);
      // P3-79 shape is intact: the real line is still named as the broken step
      assert.match(out, /that line names it|names what failed/);
    });

    it("a python traceback is untouched", () => {
      const cmd = "python3 /tmp/step.py";
      const out = hints(cmd, "Traceback (most recent call last):\nKeyError: 'rows'");
      assert.doesNotMatch(out, /STARTUP warning/);
    });

    it("the phrase echoed as OUTPUT is not a startup warning", () => {
      // no `[cmd] Command failed:` marker → the child's stderr did not come back
      const cmd = `echo "${WARN}"`;
      const out = shellPreflightHints(cmd, MAC, WARN).join("\n");
      assert.doesNotMatch(out, /STARTUP warning/);
    });

    it("`Exit code N with no stderr` keeps its existing shape", () => {
      const cmd = "ls /nope";
      const out = shellPreflightHints(cmd, MAC, "Exit code 1 with no stderr. Last output:\n").join("\n");
      assert.doesNotMatch(out, /STARTUP warning/);
    });

    it("the -609 System Events row is not touched", () => {
      const cmd = `osascript -e 'tell application "System Events" to get name of every window of process "X"'`;
      const out = hints(cmd, "127:143: execution error: System Events got an error: Connection is invalid. (-609)");
      assert.doesNotMatch(out, /STARTUP warning/);
    });
  });

  describe("benign list stays narrow", () => {
    const benignOnly = [
      "your 65535x1 screen size is bogus. expect trouble",
      "bash: no job control in this shell",
      "bash: cannot set terminal process group (-1): Inappropriate ioctl for device",
      "stdin: is not a tty",
      "Pseudo-terminal will not be allocated because stdin is not a terminal.",
    ];
    for (const line of benignOnly) {
      it(`benign on its own → warning hint: ${line.slice(0, 40)}`, () => {
        const out = hints("bash /tmp/x.sh", line);
        assert.match(out, /STARTUP warning/);
      });
    }

    for (const line of [
      "base64: invalid input",
      "bash: line 22: unexpected EOF while looking for matching `\"'",
      "ssh: connect to host 100.78.145.98 port 22: Operation timed out",
      "cat: /tmp/_b.sh: No such file or directory",
    ]) {
      it(`not benign: ${line.slice(0, 40)}`, () => {
        const out = hints("bash /tmp/x.sh", line);
        assert.doesNotMatch(out, /STARTUP warning/);
      });
    }
  });
});
