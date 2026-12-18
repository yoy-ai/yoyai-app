/**
 * P3-37 — shell hints must not lecture the LOCAL shell about a FOREIGN shell's
 * parse error.
 *
 * Fleet evidence (2026-10-27/28 audit, 151 failures in 8h): a macOS agent drives
 * a Windows box over `ssh`, so the failure text it reads was produced by
 * cmd.exe / PowerShell on the far end. `attachShellHints` chose its shape hints
 * from `process.platform` (= darwin), so Eric's
 *   `) was unexpected at this time.`   (cmd.exe, from a heredoc script write)
 * was answered with
 *   "`;` multi-statement lines are unreliable in this shell wrapper"
 * — advice about a shell that never parsed the command. Retrying with a
 * different line structure fails identically; the transport is the bug.
 *
 * Every string below is byte-accurate from ~/YOY/Eric/system/failure-log.jsonl.
 */

const assert = require("node:assert");
const path = require("path");

const SRC = path.join(__dirname, "..", "..", "runtime", "loop-engine", "shell-preflight.js");
const { attachShellHints, shellPreflightHints, foreignShellText, isForeignShell } = require(SRC);
const { hintsFor } = require("../helpers/shell-hint-harness.js");

const MAC = { platform: "darwin" };
const WIN = { platform: "win32" };

/** Attach hints to a synthetic failure and return the combined text. */

describe("P3-37 foreign-shell detection", () => {
  test("cmd.exe signatures are recognised", () => {
    assert.strictEqual(foreignShellText(") was unexpected at this time."), "cmd.exe");
    assert.strictEqual(foreignShellText("The syntax of the command is incorrect."), "cmd.exe");
    assert.strictEqual(
      foreignShellText(
        "'RULE\\' is not recognized as an internal or external command,\r\noperable program or batch file.",
      ),
      "cmd.exe",
    );
  });

  test("PowerShell signatures are recognised", () => {
    assert.strictEqual(foreignShellText("At line:3 char:11\r\n+ ..."), "powershell");
    assert.strictEqual(
      foreignShellText("CategoryInfo          : ParserError: (:) [], ParentContainsErrorRecordException"),
      "powershell",
    );
  });

  test("POSIX shell signatures are recognised", () => {
    assert.strictEqual(foreignShellText("/bin/bash: -c: line 1: syntax error near unexpected token `('"), "bash");
    assert.strictEqual(foreignShellText("/bin/bash: timeout: command not found"), "bash");
  });

  test("ambiguous / plain runtime errors stay null (no behaviour change)", () => {
    assert.strictEqual(
      foreignShellText('Traceback (most recent call last):\n  File "x.py", line 1\nSyntaxError: invalid syntax'),
      null,
    );
    assert.strictEqual(foreignShellText("cat: /tmp/nope: No such file or directory"), null);
    assert.strictEqual(foreignShellText("NO OUTPUT AT ALL after 120s — process was HUNG"), null);
    assert.strictEqual(foreignShellText(""), null);
  });

  test("foreign is platform-relative: bash is foreign on win32, native on darwin", () => {
    assert.strictEqual(isForeignShell("bash", "darwin"), false);
    assert.strictEqual(isForeignShell("bash", "win32"), true);
    assert.strictEqual(isForeignShell("cmd.exe", "darwin"), true);
    assert.strictEqual(isForeignShell("cmd.exe", "win32"), false); // cmd /c inside PowerShell is legit
    assert.strictEqual(isForeignShell("powershell", "darwin"), true);
    assert.strictEqual(isForeignShell(null, "darwin"), false);
  });
});

describe("P3-37 the exact fleet regression (Eric, 2026-10-27T19:30:23Z)", () => {
  const ERROR = ") was unexpected at this time.\n[cmd] Command failed: cat > /tmp/watch_beat228.sh <<'WEOF'";
  const CMD =
    "cat > /tmp/watch_beat228.sh <<'WEOF'\n# watch_beat228.sh — backup watcher\necho start; sleep 240; done\nWEOF";

  test("hint names cmd.exe instead of blaming the local `;`", () => {
    const h = hintsFor(ERROR, CMD, MAC);
    assert.match(h, /cmd\.exe/);
    assert.doesNotMatch(h, /multi-statement lines are unreliable/);
  });

  test("hint teaches the stdin transport fix (save_file + bash -s / python3 -)", () => {
    const h = hintsFor(ERROR, CMD, MAC);
    assert.match(h, /bash -s < \/tmp\/step\.sh/);
    assert.match(h, /python3 - < \/tmp\/step\.py/);
  });

  test("hint does NOT tell the agent to re-quote locally", () => {
    const h = hintsFor(ERROR, CMD, MAC);
    assert.match(h, /nowhere|not from this machine|cannot change/i);
  });

  test("PowerShell parser text on a Mac agent is attributed to PowerShell", () => {
    const h = hintsFor(
      "At line:1 char:55\r\n+ ...\r\nCategoryInfo : ParserError: (:) [], ParentContainsErrorRecordException",
      "ssh win 'powershell -Command \"ls\"'",
      MAC,
    );
    assert.match(h, /PowerShell/i);
    assert.doesNotMatch(h, /multi-statement lines are unreliable/);
  });

  test("bash parse text on a Windows agent is attributed to the POSIX side", () => {
    const h = hintsFor(
      "/bin/bash: -c: line 1: syntax error near unexpected token `('\n/bin/bash: -c: line 1: `do_it() { echo hi; }'",
      'wsl bash -lc "do_it() { echo hi; }"',
      WIN,
    );
    assert.match(h, /POSIX|bash/i);
    assert.match(h, /came from/i);
  });
});

describe("P3-37 no regression on same-platform behaviour", () => {
  const LOCAL_PARSE = "/bin/bash: -c: line 3: syntax error near unexpected token `)'";

  test("a LOCAL bash parse error on darwin keeps the local heredoc advice", () => {
    const h = hintsFor(LOCAL_PARSE, "cat > /tmp/a.py <<'PY'\nprint(1)\nPY", MAC);
    assert.match(h, /heredoc/);
    assert.doesNotMatch(h, /came from a Windows box/);
  });

  test("heredoc hint still fires for the quoted-delimiter form", () => {
    const hints = shellPreflightHints("cat > /tmp/x.py <<'PYEOF'\nprint(1)\nPYEOF", MAC);
    assert.ok(hints.some((h) => /heredoc/.test(h)));
  });

  test("`;` inside a heredoc BODY no longer triggers the split-into-one-call hint", () => {
    const hints = shellPreflightHints("cat > /tmp/x.sh <<'EOF'\ncd /tmp; echo hi\nEOF", MAC);
    assert.ok(!hints.some((h) => /multi-statement lines are unreliable/.test(h)));
    assert.ok(hints.some((h) => /heredoc/.test(h)));
  });

  test("plain `;` multi-statement is still flagged (unchanged)", () => {
    const hints = shellPreflightHints("ls ~/Desktop ; echo hi", MAC);
    assert.ok(hints.some((h) => /multi-statement lines are unreliable/.test(h)));
  });

  test("ENOENT and traceback hints still stack on top of everything", () => {
    const h = hintsFor(
      'Traceback (most recent call last):\n  File "x.py", line 2\nSyntaxError: bad\ncat: /tmp/x: No such file or directory',
      "python3 /tmp/x.py",
      MAC,
    );
    assert.match(h, /write it to a file first/);
    assert.match(h, /path does not exist/);
  });

  test("successful results are returned untouched", () => {
    const ok = { success: true, output: "done" };
    assert.strictEqual(attachShellHints(ok, "ls ; pwd", MAC), ok);
  });

  test("failures with no text are returned untouched (nothing to append to)", () => {
    const r = { success: false };
    assert.strictEqual(attachShellHints(r, "ls", MAC), r);
  });
});
