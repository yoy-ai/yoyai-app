/**
 * p3-151-pre-spawn-refusal-not-a-shell-shape.test.js
 *
 * [P3-151 2026-11-01] P3-144 stood the shell-shape hints down for PROTECTED ZONE
 * style refusals. One layer deeper, the executor's OWN pre-spawn gate and its
 * abort/approval paths were still being dressed as shell-shape failures — advice
 * about the SHAPE of a command that was never spawned.
 *
 * Fleet evidence (all local failure-log rows at 2026-11-01T00:40Z, 6 agents):
 *   M2 gate rows: 3 (Brian ×2 on 2026-10-29T05:12Z / 07:13Z, DavidParker ×1 on
 *   2026-10-28T10:00:33Z). DavidParker's carried
 *     "💡 shell preflight: `;` multi-statement lines are unreliable in this shell
 *      wrapper — split into ONE command per call."
 *   attached to a command the gate had refused before spawning.
 *
 * Replaying an M5 heredoc block through attachShellHints() today reproduces the
 * worse version of the same bug: the hint says "multi-line heredocs are the most
 * brittle shape here — a body that never terminates, or that mixes quotes, fails
 * with confusing errors", while the gate had just PROVED the body terminated
 * (py_compile parsed it and reported a real SyntaxError). The hint states the
 * opposite of the fact. Same for "Aborted by user." and a declined approval:
 * both fire before exec(), both collected the `;` hint.
 *
 * Contracts pinned here:
 *   A. every pre-execution outcome (M2, M5, abort, declined approval) leaves the
 *      result byte-identical — attachShellHints returns the same object
 *   B. the M2/M5 refusal texts now say the two things the model cannot infer:
 *      NOTHING RAN, and re-shaping the line will be refused again
 *   C. NEGATIVE CONTROLS: real failures keep every hint they had (a real `;`
 *      failure, a real timeout, a marker quoted further down, a success)
 */

import { createRequire } from "node:module";
import { describe, expect, it } from "vitest";

const require = createRequire(import.meta.url);
const { attachShellHints } = require("../../runtime/loop-engine/shell-preflight.js");
const {
  isPolicyBlockText,
  isPolicyBlockResult,
} = require("../../runtime/loop-engine/shell-preflight/policy-block.js");
const {
  pyPreflight,
  _resetTimeoutProbe,
  _stubTimeoutBinary,
} = require("../../runtime/python-preflight.js");

// ── the three real M2 rows, byte-verbatim ────────────────────────────────────
// [P3-210 re-land 2026-11-11] The M2 gate now follows the MACHINE (does a
// `timeout` binary exist on PATH?), not the platform name. On the fleet it
// does exist (homebrew coreutils), so `timeout N …` commands RUN — these rows
// are pinned with the probe stubbed FALSE to exercise the refusal path
// deterministically (the historical 2026-10-28/29 refusals happened on a
// machine state these tests must not depend on).
const FLEET_M2 = [
  // DavidParker 2026-10-28T10:00:33Z — the one that carried the `;` hint
  'timeout 4 security find-generic-password -s "yoy-cloudflare" >/tmp/kc.txt 2>&1; RC=$?; echo "RC=$RC"; grep -m2 "could not be found\\|svce\\|acct" /tmp/kc.txt',
  // Brian 2026-10-29T05:12:45Z
  'timeout 12 ssh -o BatchMode=yes -o ConnectTimeout=8 -o StrictHostKeyChecking=accept-new user@desktop-l6m9ae5 "hostname && whoami" 2>&1 | tail -5',
  // Brian 2026-10-29T07:13:19Z
  "timeout 25 ssh -o BatchMode=yes -o ConnectTimeout=10 desktop-l6m9ae5 \"powershell -NoProfile\" 2>&1 | head -30",
];

describe("P3-151 A — a pre-spawn refusal is never dressed as a shell-shape failure", () => {
  it("A1: DavidParker's 10-28 row — the `;` hint is gone, result byte-identical", () => {
    _resetTimeoutProbe();
    _stubTimeoutBinary(false);
    let block;
    try {
      block = pyPreflight(FLEET_M2[0], "darwin");
    } finally {
      _resetTimeoutProbe();
    }
    expect(block).not.toBeNull();
    const res = { success: false, error: block.error };
    const out = attachShellHints(res, FLEET_M2[0]);
    expect(out).toBe(res); // same object: nothing appended, nothing cloned
    expect(String(out.error)).not.toMatch(/shell preflight/);
    expect(String(out.error)).not.toMatch(/multi-statement lines are unreliable/);
  });

  it("A2: every fleet M2 row is refused and none of them gains a hint", () => {
    _resetTimeoutProbe();
    _stubTimeoutBinary(false);
    try {
      for (const cmd of FLEET_M2) {
        const block = pyPreflight(cmd, "darwin");
        expect(block, cmd).not.toBeNull();
        const res = { success: false, error: block.error };
        expect(attachShellHints(res, cmd), cmd).toBe(res);
      }
    } finally {
      _resetTimeoutProbe();
    }
  });

  it("A2b: the same fleet rows RUN when the machine has the binary (fleet truth)", () => {
    _resetTimeoutProbe();
    _stubTimeoutBinary(true);
    try {
      for (const cmd of FLEET_M2) {
        expect(pyPreflight(cmd, "darwin"), cmd).toBeNull();
      }
    } finally {
      _resetTimeoutProbe();
    }
  });

  it("A3: M5 heredoc block — no heredoc-shape claim (the gate PROVED the body terminated)", () => {
    const cmd = ["python3 <<'PY'", "import json", "print 'hello'", "PY"].join("\n");
    const block = pyPreflight(cmd, "darwin");
    expect(block, "M5 gate must block this").not.toBeNull();
    expect(block.error).toContain("M5 gate");
    const res = { success: false, error: block.error };
    const out = attachShellHints(res, cmd);
    expect(out).toBe(res);
    const text = String(out.error);
    expect(text).not.toMatch(/shell preflight/);
    // the false lead: hint claims a body that "never terminates"
    expect(text).not.toMatch(/body that never terminates/);
  });

  it("A4: a declined approval and a user abort carry no hint either", () => {
    const preExec = [
      "Aborted by user.",
      "Shell command not approved — cancelled by user.",
    ];
    for (const error of preExec) {
      const res = { success: false, error };
      const out = attachShellHints(res, FLEET_M2[0]); // `;`-heavy command
      expect(out, error).toBe(res);
      expect(String(out.error), error).not.toMatch(/shell preflight/);
    }
  });

  it("A5: same refusal on the output channel is treated identically", () => {
    _resetTimeoutProbe();
    _stubTimeoutBinary(false);
    let err;
    try {
      err = pyPreflight(FLEET_M2[0], "darwin").error;
    } finally {
      _resetTimeoutProbe();
    }
    const res = {
      success: false,
      output: err,
    };
    expect(attachShellHints(res, FLEET_M2[0])).toBe(res);
  });
});

describe("P3-151 B — the refusal text states what the model cannot infer", () => {
  it("B1: M2 (darwin, no binary) says NOTHING RAN and kills the re-shape retry", () => {
    _resetTimeoutProbe();
    _stubTimeoutBinary(false);
    let r;
    try {
      r = pyPreflight("timeout 60 python3 x.py", "darwin");
    } finally {
      _resetTimeoutProbe();
    }
    expect(r.success).toBe(false);
    expect(r.error).toContain("M2 gate");
    expect(r.error).toContain("NOTHING RAN");
    expect(r.error).toContain("127");
    expect(r.error).toMatch(/Re-shaping the line .*refused again/);
    expect(r.error).toContain("{timeout: NNN}");
  });

  it("B2: M2 (win32) keeps the PAUSE diagnosis and gains the same two facts", () => {
    _resetTimeoutProbe();
    _stubTimeoutBinary(true);
    let r;
    try {
      r = pyPreflight("timeout 30 npm test", "win32");
    } finally {
      _resetTimeoutProbe();
    }
    expect(r.error).toContain("PAUSE");
    expect(r.error).toContain("NOTHING RAN");
    expect(r.error).toMatch(/refused again/);
  });

  it("B3: M5 says NOTHING RAN, rules out the heredoc theory, keeps the compiler detail", () => {
    const cmd = ["python3 << 'PYEOF'", 'text = "un"idea" splendida"', "print(text)", "PYEOF"].join("\n");
    const r = pyPreflight(cmd, "darwin");
    expect(r.success).toBe(false);
    expect(r.error).toContain("M5 gate");
    expect(r.error).toContain("NOTHING RAN");
    expect(r.error).toMatch(/NOT a heredoc\/quoting problem/);
    expect(r.error).toContain("SYNTAX ERROR");
    expect(r.error).toContain("JSON"); // the EN924 fix pattern survives
    expect(r.error.length).toBeLessThan(1800); // still one readable refusal, not an essay
  });

  it("B4: the gates did not narrow — valid work still passes through", () => {
    expect(pyPreflight("timeout 60 python3 x.py", "linux")).toBeNull();
    expect(pyPreflight("echo timeout 60", "darwin")).toBeNull();
    expect(pyPreflight("python3 script.py", "darwin")).toBeNull();
    const ok = ["python3 << 'PYEOF'", "import json", "print(json.dumps({'ok': True}))", "PYEOF"].join("\n");
    expect(pyPreflight(ok, "darwin")).toBeNull();
  });
});

describe("P3-151 C — detector contract (no swallowed real failures)", () => {
  it("C1: the three new refusal families are recognised", () => {
    _resetTimeoutProbe();
    _stubTimeoutBinary(false);
    let derr;
    try {
      derr = pyPreflight("timeout 60 x", "darwin").error;
    } finally {
      _resetTimeoutProbe();
    }
    expect(isPolicyBlockText(derr)).toBe(true);
    expect(isPolicyBlockText(pyPreflight("timeout 60 x", "win32").error)).toBe(true);
    expect(isPolicyBlockText("Aborted by user.")).toBe(true);
    expect(isPolicyBlockText("Shell command not approved — cancelled by user.")).toBe(true);
  });

  it.skipIf(process.platform === "win32")("C2: NEGATIVE CONTROL — a real failure with `;` still gets the `;` hint", () => {
    const res = { success: false, error: "ls: /nope/xyz: No such file or directory" };
    const out = attachShellHints(res, "ls /nope/xyz; echo hi");
    expect(out).not.toBe(res);
    expect(String(out.error)).toMatch(/multi-statement lines are unreliable/);
  });

  it("C3: NEGATIVE CONTROL — a real timeout gains no `;` shape claim either", () => {
    // Measured behaviour (probe 2026-11-01T00:41Z): a timeout row already gets
    // zero hints — P3-104 owns it. The point of this control is only that
    // P3-151 did not make the gate's stand-down leak into timeouts.
    const res = { success: false, error: "Command timed out after 120 seconds." };
    const out = attachShellHints(res, "sleep 500; echo hi");
    expect(String(out.error)).toMatch(/timed out/);
    expect(String(out.error)).not.toMatch(/multi-statement lines are unreliable/);
    expect(String(out.error)).not.toMatch(/BLOCKED pre-spawn/);
  });

  it.skipIf(process.platform === "win32")("C4: NEGATIVE CONTROL — a marker quoted FURTHER DOWN does not switch hints off", () => {
    const res = {
      success: false,
      error:
        "grep: /tmp/p3151.txt: No such file or directory\n" +
        "(earlier a tool said: BLOCKED pre-spawn [M2 gate]: macOS has no GNU timeout)",
    };
    const out = attachShellHints(res, "grep -n x /tmp/p3151.txt; echo hi");
    expect(out).not.toBe(res);
    expect(String(out.error)).toMatch(/multi-statement lines are unreliable/);
  });

  it("C5: 'BLOCKED' as a bare word is not a refusal (no over-matching)", () => {
    expect(isPolicyBlockText("BLOCKED_SOURCE_ACCESS is an audit key, not an error")).toBe(false);
    expect(isPolicyBlockText("blocked pre-spawn (lowercase, prose)")).toBe(false);
  });

  it("C6: only failed results qualify", () => {
    expect(isPolicyBlockResult({ success: true, output: "Aborted by user." })).toBe(false);
    expect(isPolicyBlockResult({ success: false, error: "Aborted by user." })).toBe(true);
    expect(isPolicyBlockResult(null)).toBe(false);
  });
});

describe("P3-151 D — the M5 gate compiles its OWN body (no shared temp file)", () => {
  it("D1: each call gets a private temp dir, and it is cleaned up", () => {
    const fs = require("node:fs");
    const seen = [];
    const orig = fs.mkdtempSync;
    fs.mkdtempSync = (prefix, ...rest) => {
      const d = orig(prefix, ...rest);
      seen.push(d);
      return d;
    };
    try {
      const ok = ["python3 << 'PY'", "print(1)", "PY"].join("\n");
      const bad = ["python3 << 'PY'", "print 'x'", "PY"].join("\n");
      expect(pyPreflight(ok, "darwin")).toBeNull();
      expect(pyPreflight(bad, "darwin")).not.toBeNull();
    } finally {
      fs.mkdtempSync = orig;
    }
    expect(seen).toHaveLength(2);
    expect(seen[0]).not.toBe(seen[1]); // the old code shared ONE filename
    for (const d of seen) expect(fs.existsSync(d), d).toBe(false);
  });

  it("D2: a valid body and a broken body back-to-back never bleed into each other", () => {
    const ok = ["python3 << 'PY'", "import json", "print(json.dumps({'a': 1}))", "PY"].join("\n");
    const bad = ["python3 << 'PY'", "import json", "print(json.dumps({'a': 1)", "PY"].join("\n");
    for (let i = 0; i < 3; i++) {
      expect(pyPreflight(ok, "darwin"), `round ${i} valid`).toBeNull();
      const r = pyPreflight(bad, "darwin");
      expect(r, `round ${i} broken`).not.toBeNull();
      expect(r.error).toContain("SYNTAX ERROR");
    }
  });
});
