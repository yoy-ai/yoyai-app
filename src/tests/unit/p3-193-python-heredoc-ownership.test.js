/**
 * [P3-193 2026-11-02] The M5 py_compile gate must compile the body that the
 * PYTHON interpreter actually reads — not any heredoc that happens to share a
 * line with the word "python".
 *
 * Fleet evidence (1200 fresh rows, 2026-10-28 → 11-02, 15 `BLOCKED pre-spawn
 * [M5 gate]` rows, 5 of them false positives — every one a refused turn plus a
 * message that confidently said "this is NOT a quoting problem, it is a real
 * Python syntax error", sending the agent to fix Python that did not exist):
 *
 *   1. hugo 2026-11-02T03:59:26 — `sed … creative-python-chart-family.js >
 *      /tmp/x && cat > src/tool-handlers/creative-python-office-family.js
 *      <<'HDR'` → a FILENAME containing "python" was read as the interpreter,
 *      the JavaScript body was py_compile'd, `—` (U+2014) reported as a Python
 *      syntax error, command refused.
 *   2. hugo 2026-10-31T09:10/13:29/15:16 — `NOW=$(python3 -c '…'); cat >
 *      /tmp/ame-hugo-cycle.lock << EOF` + JSON body → the `cat` heredoc was
 *      compiled as Python and refused.
 *   3. hugo 2026-10-31T12:40 — `python3 - <<EOF` with an UNQUOTED delimiter and
 *      `$NOW_MS` inside: bash expands it before python runs, so the raw body
 *      ("beat":$NOW_MS) is not the text python sees.
 *
 * NOTE: vitest globals (describe/it/expect) come from the repo vitest config —
 * do NOT require("vitest").
 */
const { pyPreflight, _extractHeredoc, _neutraliseShellExpansion } = require("../../runtime/python-preflight");

const lines = (...l) => l.join("\n");

describe("P3-193 heredoc ownership — a non-python heredoc must never be compiled", () => {
  it("ignores a heredoc that writes JSON from `cat` after a $(python3 -c …) one-liner", () => {
    // hugo 2026-10-31T09:10:58Z / 13:29:32Z / 15:16:50Z (three refusals)
    const cmd = lines(
      "NOW=$(python3 -c 'import time; print(int(time.time()*1000))'); cat > /tmp/ame-hugo-cycle.lock << EOF",
      '{"id":"C499","ts":$NOW,"beat":$NOW,"note":"C499 takeover"}',
      "EOF",
      "cat /tmp/ame-hugo-cycle.lock",
    );
    expect(pyPreflight(cmd)).toBeNull();
    expect(_extractHeredoc(cmd)).toBeNull();
  });

  it("ignores a filename containing `python` even when it owns a JS heredoc", () => {
    // hugo 2026-11-02T03:59:26Z — JS body refused for "invalid character '—'"
    const cmd = lines(
      "cd /Users/macmini1/YOY/source && sed -n '402,852p' src/tool-handlers/creative-python-chart-family.js > /tmp/c550-band.txt && cat > src/tool-handlers/creative-python-office-family.js <<'HDR'",
      "// creative-python-office-family.js — presentation / pdf family",
      "module.exports = { present() { return 1; } };",
      "HDR",
    );
    expect(pyPreflight(cmd)).toBeNull();
  });

  it("still gates a python heredoc that follows `;`, `&&` and `cd` in the same string", () => {
    const broken = lines("cd /tmp && python3 - <<'PY'", 'text = "un"idea" splendida"', "print(text)", "PY");
    const r = pyPreflight(broken);
    expect(r).not.toBeNull();
    expect(r.error).toContain("M5 gate");
  });

  it("does not compile a heredoc fed as STDIN DATA to a script file", () => {
    const cmd = lines("python3 ~/YOY/bench/score.py <<'DATA'", "not: [python", "DATA");
    expect(pyPreflight(cmd)).toBeNull();
  });
});

describe("P3-193 unquoted delimiter — bash expands the body before python sees it", () => {
  it("allows `$VAR` inside an unquoted heredoc that is valid once expanded", () => {
    // hugo 2026-10-31T12:40:06Z — blocked for `"beat":$NOW_MS`
    const cmd = lines(
      "NOW_MS=$(($(date +%s)*1000)); python3 - <<EOF",
      "import json",
      'lock = {"id":"C490","beat":$NOW_MS,"note":"recon done"}',
      "print(json.dumps(lock))",
      "EOF",
    );
    expect(pyPreflight(cmd)).toBeNull();
  });

  it("still blocks a real syntax error in the expanded body, and says the $ expansions are not the cause", () => {
    const cmd = lines(
      "NOW_MS=$(($(date +%s)*1000)); python3 - <<EOF",
      "import json",
      'print(json.dumps({"beat":$NOW_MS},',
      "EOF",
    );
    const r = pyPreflight(cmd);
    expect(r).not.toBeNull();
    expect(r.error).toContain("M5 gate");
    expect(r.error).toContain("unquoted delimiter");
    expect(r.error).toContain("NOT the syntax error");
  });

  it("keeps apostrophe class errors (EN924) detectable in a quoted heredoc", () => {
    const cmd = lines("python3 << 'PYEOF'", 'text = "un"idea" splendida"', "print(text)", "PYEOF");
    const r = pyPreflight(cmd);
    expect(r).not.toBeNull();
    expect(r.error).toContain("PYTHON SYNTAX ERROR");
    expect(r.error).toContain("JSON");
  });

  it("_neutraliseShellExpansion rewrites $ expansions and refuses what it cannot model", () => {
    expect(_neutraliseShellExpansion('{"beat":$NOW_MS}')).toEqual({
      body: '{"beat":X}',
      substituted: true,
    });
    expect(_neutraliseShellExpansion("print('plain')")).toEqual({
      body: "print('plain')",
      substituted: false,
    });
    expect(_neutraliseShellExpansion('x = $((1+2)) + "${"A"}"')).toEqual({
      body: 'x = 0 + "X"',
      substituted: true,
    });
    expect(_neutraliseShellExpansion("y = `date` $")).toBeNull();
  });
});

describe("P3-193 nested heredocs — the innermost python body is the one judged", () => {
  it("compiles the inner python heredoc inside an ssh/bash heredoc", () => {
    const cmd = lines(
      // eric 2026-11-01T18:55:58Z shape
      "ssh -o ConnectTimeout=25 yoy_win_r1 \"wsl bash -s\" <<'EOF'",
      "cd /root/OSWorld/mm_agents",
      "python3 - <<'PY'",
      "import repr as _r if False else None",
      "PY",
      "EOF",
    );
    const py = _extractHeredoc(cmd);
    expect(py).not.toBeNull();
    expect(py.delim).toBe("PY");
    expect(py.body).toContain("import repr as _r if False else None");
    const r = pyPreflight(cmd);
    expect(r).not.toBeNull();
    expect(r.error).toContain("M5 gate");
  });
});
