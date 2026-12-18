/**
 * p3-165-posix-powershell-dialect.test.js — [P3-165 2026-11-01]
 *
 * A PowerShell command typed at a POSIX shell used to get NO diagnosis (or, on
 * the multi-statement variant, only the `;` shape claim — which told the model
 * to split a command whose line shape was never the problem).
 *
 * FLEET EVIDENCE (brian, macOS agent, 2026-11-01T03:41:19.054Z and .061Z, two
 * parallel calls 7 ms apart, both shell_exec):
 *   Get-ChildItem -Force C:\Users\andyliteco.com.au\YOY\source | Select-Object
 *     Name,FullName,Mode; Get-ChildItem … | Select-Object Name,FullName
 *   → /bin/bash: Select-Object: command not found /
 *     /bin/bash: Get-ChildItem: command not found   (×3)
 *   .061Z (the split retry, pipe-only) carried ZERO hints; .054Z carried only
 *   "`;` multi-statement lines are unreliable … split into ONE command per call".
 *
 * The contract asserted here:
 *   1. the real rows now name the dialect (bash host, PowerShell cmdlet) and
 *      give the bash equivalent, including the Windows-path fact;
 *   2. the `;` / `&&` shape claims STAND DOWN — splitting never fixes a dialect;
 *   3. PROSE in the command field (`2nd exec`, `my broken command …`) and
 *      ordinary typos stay untouched (the detector is narrow on purpose);
 *   4. a successful result is never mutated; the Windows branch is unchanged.
 */
const {
  posixPowerShellHint,
  isPowerShellCmdletName,
} = require("../../runtime/loop-engine/shell-preflight/powershell-hints");
const { shellPreflightHints, attachShellHints } = require("../../runtime/loop-engine/shell-preflight");

// single owner of the posix-only gate (was 13 duplicated skipIf+TODO pairs)
const posixIt = (name, fn) => it.skipIf(process.platform === "win32")(name, fn);

// single owner of the verbatim bash carrier (5 hand-spelled copies) — production
// matches this exact wording (_NOT_FOUND_RE, powershell-hints.js:227), so a
// reworded copy would stay green while the real row moved.
const notFoundLine = (name) => `/bin/bash: ${name}: command not found`;

// single owner of the `;`-line-shape claim wording (2 regexes, 3 call sites);
// keyed so every assertion keeps its exact meaning.
const SHAPE_CLAIM = {
  multiStatement: /multi-statement lines are unreliable/,
  splitOne: /split into ONE command per call/,
};
const shapeClaim = (hints, which) => hints.some((h) => SHAPE_CLAIM[which].test(h));

// ── the two live rows, verbatim ────────────────────────────────────────────
const ROW_1_CMD =
  "Get-ChildItem -Force C:\\Users\\andyliteco.com.au\\YOY\\source | Select-Object Name,FullName,Mode; " +
  "Get-ChildItem -Force C:\\Users\\andyliteco.com.au\\YOY\\source\\src -Directory | Select-Object Name,FullName";
// single owner of the bash-failure carrier: the `/bin/bash: <x>: command not
// found` line (7 hand-spelled copies) and the `[cmd] Command failed:` trailer
// (2 copies). A row is now just: the command, and which cmdlets bash ate.
const bashFailed = (cmd, notFound) => ({
  cmd,
  err: notFound.map((n) => `${notFoundLine(n)}\n`).join("") + "[cmd] Command failed: " + cmd,
});
const ROW_1 = bashFailed(ROW_1_CMD, ["Select-Object", "Get-ChildItem", "Get-ChildItem", "Select-Object"]);
const ROW_2_CMD =
  "Get-ChildItem -Force C:\\Users\\andyliteco.com.au\\YOY\\internal-docs | Select-Object Name,Mode | Select-Object -First 40";
const ROW_2 = bashFailed(ROW_2_CMD, ["Get-ChildItem", "Select-Object", "Select-Object"]);

// single owner of the row -> hints derivation (was spelled out at 3 call sites)
const liveHints = (row) => shellPreflightHints(row.cmd, {}, row.err);

describe("P3-165 detector is narrow", () => {
  posixIt("recognises real PowerShell verb-noun cmdlets", () => {
    for (const n of ["Get-ChildItem", "Select-Object", "Remove-Item", "Where-Object", "Invoke-WebRequest"]) {
      expect(isPowerShellCmdletName(n)).toBe(true);
    }
  });

  posixIt("refuses prose, bare words, lowercase and non-verb shapes", () => {
    for (const n of [
      "2nd",
      "my",
      "gti",
      "get-childitem",
      "Foo-Bar",
      "Get-",
      "-ChildItem",
      "Get-Child-Item",
      "wrote",
      "import",
    ]) {
      expect(isPowerShellCmdletName(n)).toBe(false);
    }
  });

  posixIt("returns null without a cmdlet in the failure text", () => {
    expect(posixPowerShellHint(ROW_1_CMD, "")).toBe(null);
    expect(posixPowerShellHint(ROW_1_CMD, "ls: cannot access x: No such file or directory")).toBe(null);
    expect(posixPowerShellHint("", notFoundLine("Get-ChildItem"))).toBe(null);
  });

  posixIt("windows-only wording (`is not recognized as the name of a cmdlet`) is NOT this hint", () => {
    expect(posixPowerShellHint("grep x y", "'grep' is not recognized as the name of a cmdlet")).toBe(null);
  });
});

describe("P3-165 the live fleet rows now carry the dialect diagnosis", () => {
  posixIt("multi-statement row names the cmdlets and the bash equivalent", () => {
    const hints = liveHints(ROW_1);
    expect(hints).toHaveLength(1);
    const h = hints[0];
    expect(h).toContain("bash");
    expect(h).toContain("`Get-ChildItem`");
    expect(h).toContain("`Select-Object`");
    expect(h).toContain("are PowerShell cmdlets"); // plural grammar
    expect(h).toContain("ls -la");
    expect(h).toContain("grep -rn");
    expect(h).toContain("C:\\"); // the Windows path fact
    expect(h).toContain("/Users/");
  });

  posixIt("multi-statement row NO LONGER says the `;` line shape is the problem", () => {
    const hints = liveHints(ROW_1);
    expect(shapeClaim(hints, "multiStatement")).toBe(false);
    expect(shapeClaim(hints, "splitOne")).toBe(false);
  });

  posixIt("pipe-only row (the split retry) stops being hint-less", () => {
    const hints = liveHints(ROW_2);
    expect(hints).toHaveLength(1);
    expect(hints[0]).toContain("PowerShell cmdlets");
    expect(hints[0]).toContain("C:\\");
  });

  posixIt("single-cmdlet wording is singular", () => {
    const h = posixPowerShellHint("Get-Content C:\\x", notFoundLine("Get-Content"));
    expect(h).toContain("`Get-Content` is a PowerShell cmdlet");
    expect(h).toContain("cat");
  });

  posixIt("attachShellHints appends onto the error carrier (the shape _runCommand really returns)", () => {
    const r = attachShellHints({ success: false, error: ROW_2.err }, ROW_2_CMD, {});
    expect(r).not.toBe(null);
    expect(r.error.startsWith(ROW_2.err)).toBe(true);
    expect(r.error).toContain("💡 shell preflight:");
    expect(r.error).toContain("PowerShell cmdlets");
  });

  posixIt("a successful result is never touched", () => {
    const ok = { success: true, output: "Name Mode\nx rw" };
    expect(attachShellHints(ok, ROW_2_CMD, {})).toBe(ok);
  });
});

describe("P3-165 negative controls — neighbours stay byte-identical", () => {
  const cases = [
    [
      "prose in the command field",
      "my broken command with typo paths — retry with correct cd",
      notFoundLine("my"),
    ],
    ["narration in the command field", "2nd exec", notFoundLine("2nd")],
    ["ordinary typo'd binary", "gti status", notFoundLine("gti")],
    ["posix failure with real output", "ls -la | head -5", "ls: cannot access x: No such file or directory"],
    ["quoted text only", "node -e \"console.log('Get-ChildItem')\"", ""],
  ];
  for (const [name, cmd, err] of cases) {
    posixIt(name, () => {
      expect(shellPreflightHints(cmd, {}, err)).toEqual([]);
    });
  }

  posixIt("a `;` chain with no cmdlet keeps its shape claim", () => {
    const hints = shellPreflightHints("ls -la; echo done", {}, "Exit code 1");
    expect(shapeClaim(hints, "multiStatement")).toBe(true);
  });

  posixIt("windows branch still runs the PowerShell set only (dialect hint is POSIX-side)", () => {
    const win = shellPreflightHints(ROW_1_CMD, { platform: "win32" }, ROW_1.err);
    expect(win.some((h) => /this host's shell is bash/.test(h))).toBe(false);
  });
});
