/**
 * [P3-36 2026-10-27] The Windows lane produced 10 hint-less failures in 6h, all
 * on Eric, and every one of them is a class the model could fix itself if the
 * message said what it meant:
 *
 *   6× `'X' is not recognized as an internal or external command`  → cmd.exe parsed it
 *   2× `There is no distribution with the supplied name`           → distro name assumed
 *   2× `The system cannot find the path specified.`                → Windows path, not macOS
 *
 * plus the neighbouring "wrong interpreter over stdin" shape (Python piped into
 * `bash -s`), which the generic PATH rule deliberately does not cover.
 *
 * Every error string below is a real recorded failure, byte-for-byte from
 * ~/YOY/Eric/system/failure-log.jsonl (quotes and CRLF included), including the
 * `[cmd] Command failed: …` tail the tool appends.
 */
const { shellHint, pythonInShellHint, HINTS } = require("../../runtime/shell-hints.js");

const CMD_TAIL = "operable program or batch file.";

/** the exact shape Eric sends: ssh → cmd.exe → wsl, with escaped quotes inside */
const sshWsl = (inner) => `ssh -o ConnectTimeout=12 yoy_win_r1 'wsl -d Ubuntu-24.04 bash -lc "${inner}"'`;

describe("P3-36 Windows cmd.exe 'not recognized' (6 records)", () => {
  const REAL = [
    // 2026-10-27T08:09:36.255Z
    [
      "'CHART-BUDGET'",
      sshWsl('grep -c -E \\"FOCUS-GUARD|CHART-BUDGET|ORDER-TEXT-FIRST\\" /root/OSWorld/mm_agents/yoy_playbook.py'),
    ],
    // 2026-10-27T08:50:32.711Z
    [
      "'def'",
      sshWsl(
        'grep -n \\"def compare_pptx_files\\|def compare_file\\" /root/OSWorld/desktop_env/evaluators/metrics/slides.py',
      ),
    ],
    // 2026-10-27T09:11:29.624Z
    [
      "'COMPARING'",
      sshWsl('grep -n -E \\"MISMATCH|COMPARING|Number of slides\\" /root/OSWorld/runtime.log | head -40'),
    ],
    // 2026-10-27T11:10:13.837Z
    ["'RESULT'", sshWsl('grep -n -E \\"=====|RESULT|MISMATCH\\" /root/cmp_out.txt | head -30')],
  ];

  test.each(REAL)("cmd tried to run %s as a program", (token, cmd) => {
    const err = `${token} is not recognized as an internal or external command,\r\n${CMD_TAIL}\r\n[cmd] Command failed: ${cmd}`;
    const h = shellHint(err, "");
    expect(h).toBeTruthy();
    // the diagnosis: this was NOT bash
    expect(h).toMatch(/cmd\.exe/);
    expect(h).toMatch(/not bash/i);
    // the mechanism the model cannot see: the pipe inside the pattern
    expect(h).toMatch(/`\|`/);
    // and the fact that its retry strategy is futile
    expect(h).toMatch(/[Mm]ore escaping cannot fix it/);
    // the transport that actually works
    expect(h).toMatch(/bash -s < /);
    expect(h).toMatch(/wsl -d <distro>/);
  });

  test("'base64' — same class when a local $(…) is piped through the remote cmd", () => {
    // 2026-10-27T10:30:34.439Z
    const err =
      "'base64' is not recognized as an internal or external command,\r\n" +
      CMD_TAIL +
      "\r\n[cmd] Command failed: PYB64=$(printf \"import sys\" | base64 | tr -d '\\n'); ssh yoy_win_r1 \"wsl -d Ubuntu-24.04 bash -lc 'echo $PYB64 | base64 -d | python3'\"";
    const h = shellHint(err, "");
    expect(h).toMatch(/cmd\.exe/);
    // must not be mistaken for "binary missing from PATH"
    expect(h).not.toMatch(/System Settings/);
  });

  test("the hint names single-quotes-have-no-meaning and the missing backslash escape", () => {
    const h = shellHint(`'def' is not recognized as an internal or external command,\r\n${CMD_TAIL}`, "");
    expect(h).toMatch(/single quotes/);
    expect(h).toMatch(/backslash escape/);
  });
});

describe("P3-36 WSL distro name assumed", () => {
  test("`no distribution with the supplied name` → list them once, reuse the name", () => {
    // Eric 2026-10-27T10:11Z and 10:41Z: Ubuntu-22.04 hardcoded, box has another
    const err =
      "Exit code 255 with no stderr. Last output:\r\nThere is no distribution with the supplied name.\r\n" +
      '[cmd] Command failed: ssh yoy_win_r1 "wsl -d Ubuntu-22.04 -u root bash -lc ..."';
    const h = shellHint(err, "");
    expect(h).toBeTruthy();
    expect(h).toMatch(/wsl -l -v/);
    expect(h).toMatch(/exact NAME|exact name/i);
    expect(h).toMatch(/do not re-guess|guess/i);
  });

  test("WSL_E_DISTRO_NOT_FOUND is the same class", () => {
    expect(shellHint("WslRegisterDistribution failed with error: 0x8007019e WSL_E_DISTRO_NOT_FOUND", "")).toMatch(
      /wsl -l -v/,
    );
  });
});

describe("P3-36 'The system cannot find the path specified.'", () => {
  test("names the OS, and refuses the macOS reading", () => {
    // Eric 2026-10-27T09:56:24Z and 10:38:43Z
    const err =
      "The system cannot find the path specified.\r\n" +
      "[cmd] Command failed: ssh -o ConnectTimeout=8 yoy_win_r1 'wsl -u root bash -c \"echo ===RUN===; ps aux | grep …\"'";
    const h = shellHint(err, "");
    expect(h).toBeTruthy();
    expect(h).toMatch(/Windows/);
    expect(h).toMatch(/not macOS/);
    // `~` is the trap it hit, and the alternative is concrete
    expect(h).toMatch(/%USERPROFILE%/);
    expect(h).toMatch(/dir /);
  });
});

describe("P3-36 Python source handed to a shell", () => {
  test("printf of Python into `bash -s` (Eric 2026-10-27T10:23:43Z)", () => {
    const err =
      "bash: line 1: import: command not found\r\n" +
      "bash: line 2: base: command not found\r\n" +
      "bash: line 4: try:: command not found\r\n";
    const h = shellHint(err, "");
    expect(h).toBeTruthy();
    expect(h).toMatch(/Python source/);
    // the fix, not more quoting
    expect(h).toMatch(/python3 - < /);
    expect(h).not.toMatch(/System Settings/);
  });

  test("`bash -s` fed a .py file over ssh stdin (Eric 2026-10-27T11:17Z)", () => {
    const err =
      "bash: line 1: import: command not found\r\n" +
      'bash: line 2: syntax error near unexpected token `0,"/root/OSWorld/mm_agents"\'\r\n' +
      'bash: line 2: `sys.path.insert(0,"/root/OSWorld/mm_agents")\'\r\n';
    expect(shellHint(err, "")).toMatch(/python3 - < /);
  });

  test('inline `python3 -c "…"` whose quotes the shell re-parsed', () => {
    const err =
      "bash: -c: line 1: syntax error near unexpected token `('\r\n" +
      'bash: -c: line 1: `python3 -c "import json; lines=[l for l in open(x)]"\'\r\n';
    const h = shellHint(err, "");
    expect(h).toBeTruthy();
    expect(h).toMatch(/\/tmp\/step\.py/);
  });

  test("pythonInShellHint stays null for a plain missing script (no Python involved)", () => {
    expect(pythonInShellHint("bash: line 3: /tmp/x.sh: command not found")).toBeNull();
    expect(shellHint("bash: line 3: /tmp/x.sh: command not found", "")).toBeNull();
  });
});

describe("P3-36 no hijacking of the neighbouring classes", () => {
  test("zsh PATH miss keeps its own hint", () => {
    expect(shellHint("zsh: command not found: npx", "")).toMatch(/PATH/);
  });

  test("a bare failure is still null", () => {
    expect(shellHint("Exit code 1 with no stderr.", "")).toBeNull();
    expect(shellHint("", "")).toBeNull();
  });

  test("the AppleScript/TCC classes are untouched by the Windows rules", () => {
    expect(shellHint("osascript is not allowed assistive access. (-1719)", "")).toMatch(/Accessibility/);
    expect(shellHint("Not authorized to send Apple events to System Events. (-1743)", "")).toMatch(/Automation/);
  });

  test("every hint stays one paragraph, no newlines (tool renders it inline)", () => {
    for (const { hint } of HINTS) expect(hint).not.toMatch(/\n/);
  });
});
