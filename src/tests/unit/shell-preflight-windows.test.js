/**
 * [2026-10-26 P2-1] Windows fleet audit — PowerShell branch of shell-preflight.
 *
 * Evidence base: the 400-row trailing failure-log window from the two Windows
 * agents (GraceRoy + HugoDay, failure-log.jsonl cap = 200 each,
 * 2026-10-23..2026-10-26). 156/400 rows (39%) were PowerShell PARSE errors:
 *   At line:N char:M .................................... 137
 *   The string is missing the terminator ................. 11
 *   is not recognized as the name of a cmdlet ............  6
 *   ScriptBlock should only be specified as a value ...... 2
 * Root cause of the largest slice: agents nest a whole `powershell -NoProfile
 * -Command "…"` inside shell_exec. On Windows shell_exec ALREADY spawns
 * `shell: "powershell.exe"` (src/tool-handlers/file-ops-tools.js), so the inner
 * `"` closes the outer -Command argument and the remainder is parsed as junk.
 *
 * Second finding: the pre-existing hint set is macOS-only and was actively
 * wrong on Windows — it flagged `;` as "unreliable in this shell wrapper" in
 * 189/400 Windows rows, when `;` is PowerShell's normal statement separator.
 *
 * Behaviour-lock style: asserts the hint CONTRACT (what the agent is taught),
 * not the exact prose, plus platform isolation in both directions.
 */
const assert = require("assert");
const path = require("path");

const ROOT = path.resolve(__dirname, "../../..");
const { shellPreflightHints, powershellHints, attachShellHints } = require(
  path.join(ROOT, "src/runtime/loop-engine/shell-preflight.js"),
);

const WIN = { platform: "win32" };
const MAC = { platform: "darwin" };

function joined(hints) {
  return hints.join(" • ").toLowerCase();
}

describe("shell-preflight — Windows: nested powershell -Command", () => {
  it("flags the nesting that causes 26 real failures", () => {
    const h = shellPreflightHints(
      'powershell -NoProfile -Command "cd C:\\Users\\mr173\\YOY\\window; git status --short"',
      WIN,
    );
    assert.ok(h.length > 0, "must not be silent");
    const j = joined(h);
    assert.ok(j.includes("already runs powershell"), "must say shell_exec is already PowerShell");
    assert.ok(j.includes("nest"), "must name the nesting mistake");
  });

  it("flags pwsh as well as powershell", () => {
    const h = powershellHints('pwsh -c "Get-Date"');
    assert.ok(joined(h).includes("nest"));
  });

  it("does NOT flag a plain PowerShell command", () => {
    assert.deepStrictEqual(shellPreflightHints("Get-ChildItem C:\\Users -Recurse", WIN), []);
  });
});

describe("shell-preflight — Windows: `;` must NOT be flagged", () => {
  it("semicolon-separated PowerShell is clean (was wrongly flagged 189×)", () => {
    assert.deepStrictEqual(shellPreflightHints("Get-ChildItem src; git status --short", WIN), []);
  });

  it("but the macOS wrapper still flags `;` (platform isolation)", () => {
    const h = shellPreflightHints("ls; echo hi", MAC);
    assert.ok(
      h.some((x) => x.includes(";")),
      "macOS hint set unchanged",
    );
  });
});

describe("shell-preflight — Windows: bash-isms", () => {
  it("flags `/dev/null` and gives the PowerShell equivalent", () => {
    const j = joined(powershellHints("node x.js 2>/dev/null"));
    assert.ok(j.includes("/dev/null") && j.includes("$null"));
  });

  it("flags `cd /d` as cmd.exe-only", () => {
    const j = joined(powershellHints("cd /d C:\\Users\\mr173\\YOY\\window"));
    assert.ok(j.includes("cd /d") && j.includes("cmd.exe"));
  });

  it("flags Git-Bash mount paths", () => {
    const j = joined(powershellHints("ls -la /c/Users/mr173/YOY"));
    assert.ok(j.includes("/c/users"), "must name the mount path shape");
    assert.ok(j.includes("c:\\"), "must give the drive-letter form");
  });

  it("flags POSIX verbs with no PowerShell equivalent", () => {
    assert.ok(joined(powershellHints("uname -a")).includes("osversion"));
    assert.ok(joined(powershellHints("grep foo bar.txt")).includes("select-string"));
    assert.ok(joined(powershellHints("chmod 644 x.sh")).includes("icacls"));
  });

  it("flags `&&` because the shell is Windows PowerShell 5.1, not PS 7", () => {
    const j = joined(powershellHints("cd C:\\x && git status"));
    assert.ok(j.includes("&&"), "must name the operator");
    assert.ok(j.includes("5.1"), "must explain it is a 5.1 limitation, not a logic error");
  });

  it("keeps the heredoc advice with a Windows-correct fix", () => {
    const j = joined(powershellHints("cat > x.py << 'EOF'\nprint(1)\nEOF"));
    assert.ok(j.includes("heredoc"));
    assert.ok(j.includes("-file"), "must point at -File, not `bash script.sh`");
  });

  it("`~` advice points at $env:USERPROFILE rather than $HOME", () => {
    const j = joined(powershellHints("$DIR=~/YOY"));
    assert.ok(j.includes("env:userprofile"));
    assert.ok(!j.includes("$home"), "macOS advice must not leak into the Windows set");
  });

  it("does NOT leak Windows advice into the macOS set", () => {
    const mac = joined(shellPreflightHints("node x.js 2>/dev/null", MAC));
    assert.ok(!mac.includes("$null"), "macOS agents must not be told to use $null");
    assert.ok(!mac.includes("powershell"));
  });
});

describe("shell-preflight — output-signature hints (platform-agnostic)", () => {
  it("recognises a PowerShell parser rejection and says retrying is futile", () => {
    const r = attachShellHints(
      {
        success: false,
        output:
          "At line:1 char:77\r\n+ ... ormat-List; (Get-CimInstance Win32_Process -Filter 'ProcessId=67664') ...\r\n" +
          "    + CategoryInfo          : ParserError: (:) [], ParseException",
      },
      "whatever",
      WIN,
    );
    const j = r.output.toLowerCase();
    assert.ok(j.includes("parsing error"), "must classify it as a parse error");
    assert.ok(j.includes("identically"), "must warn that a blind retry fails the same way");
  });

  it("recognises an unterminated string and points at save_file + -File", () => {
    const r = attachShellHints({ success: false, output: 'The string is missing the terminator: ".' }, "Get-Date", WIN);
    const j = r.output.toLowerCase();
    assert.ok(j.includes("save_file") && j.includes(".ps1"));
  });

  it("recognises a nested ScriptBlock error", () => {
    const r = attachShellHints(
      {
        success: false,
        output: "powershell.exe : ScriptBlock should only be specified as a value of the Command parameter.",
      },
      "Get-Date",
      WIN,
    );
    assert.ok(r.output.toLowerCase().includes("-file"));
  });

  it("recognises an unknown cmdlet and maps the common verbs", () => {
    const r = attachShellHints(
      {
        success: false,
        output:
          "The term 'grep' is not recognized as the name of a cmdlet, function, script file, or operable program.",
      },
      "grep foo bar.txt",
      WIN,
    );
    const j = r.output.toLowerCase();
    assert.ok(j.includes("select-string") && j.includes("get-childitem"));
  });

  it("the output hints also fire when the caller does not pass a platform (SSH-from-Mac case)", () => {
    const r = attachShellHints({ success: false, output: "At line:1 char:33\r\n+ cd /d C:\\x" }, "cd /d C:\\x");
    assert.ok(r.output.toLowerCase().includes("parsing error"));
  });
});

describe("shell-preflight — invariants that must not regress", () => {
  it("SUCCESS results are returned byte-identical and hint-free on Windows too", () => {
    const ok = { success: true, output: "Directory: C:\\Users" };
    const r = attachShellHints(ok, 'powershell -Command "Get-ChildItem"', WIN);
    assert.strictEqual(r.output, ok.output);
    assert.ok(!r.output.includes("preflight"));
  });

  it("never throws on non-string / empty input", () => {
    assert.deepStrictEqual(shellPreflightHints("", WIN), []);
    assert.deepStrictEqual(shellPreflightHints(null, WIN), []);
    assert.deepStrictEqual(shellPreflightHints(undefined, WIN), []);
    assert.deepStrictEqual(powershellHints(""), []);
  });

  it("is pure — the input result object is not mutated", () => {
    const res = { success: false, output: "At line:1 char:1" };
    attachShellHints(res, "Get-Date", WIN);
    assert.strictEqual(res.output, "At line:1 char:1");
  });
});
