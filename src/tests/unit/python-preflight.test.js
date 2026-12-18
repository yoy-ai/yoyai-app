/**
 * Unit tests — python-preflight.js [G-PREFLIGHT 2026-10-28]
 * Covers M2 `timeout` gate (darwin/win32/linux) and M5 heredoc py_compile gate.
 * NOTE: vitest globals (describe/it/expect) are provided by the repo vitest
 * config — do NOT import vitest (CJS require of vitest throws).
 */
const {
  pyPreflight,
  _extractHeredoc,
  _resetTimeoutProbe,
  _stubTimeoutBinary,
} = require("../../runtime/python-preflight");

describe("M2 timeout-prefix gate", () => {
  it("blocks `timeout 60 …` on darwin WITHOUT the binary, allows WITH it (machine-truth)", () => {
    _resetTimeoutProbe();
    _stubTimeoutBinary(false);
    try {
      const r = pyPreflight("timeout 60 python3 x.py", "darwin");
      expect(r).not.toBeNull();
      expect(r.success).toBe(false);
      expect(r.error).toContain("M2 gate");
      expect(r.error).toContain("127");
      expect(r.error).toContain("brew install coreutils");
      expect(r.error).toMatch(/Re-shaping the line .*refused again/);
    } finally {
      _resetTimeoutProbe();
    }
    _resetTimeoutProbe();
    _stubTimeoutBinary(true);
    try {
      expect(pyPreflight("timeout 60 python3 x.py", "darwin")).toBeNull();
    } finally {
      _resetTimeoutProbe();
    }
  });

  it("blocks `timeout 30 …` on win32 with PAUSE advice (even with the binary present)", () => {
    _resetTimeoutProbe();
    _stubTimeoutBinary(true);
    try {
      const r = pyPreflight("timeout 30 npm test", "win32");
      expect(r).not.toBeNull();
      expect(r.error).toContain("PAUSE");
    } finally {
      _resetTimeoutProbe();
    }
  });

  it("allows `timeout 60 …` on linux (GNU timeout exists)", () => {
    _resetTimeoutProbe();
    expect(pyPreflight("timeout 60 python3 x.py", "linux")).toBeNull();
  });

  it("does not flag commands without a leading timeout prefix", () => {
    expect(pyPreflight("echo timeout 60", "darwin")).toBeNull();
  });
});

describe("M5 python-heredoc py_compile gate", () => {
  it("allows a syntactically valid heredoc script", () => {
    const cmd = ["python3 << 'PYEOF'", "import json, sys", "print(json.dumps({'ok': True}))", "PYEOF"].join("\n");
    expect(pyPreflight(cmd)).toBeNull();
  });

  it("BLOCKS a quote-mismatch crash pattern (EN924 class) with fix advice", () => {
    // Real incident: shell escaping produced a mismatched-quote Python string
    // → SyntaxError → mid-batch crash (id/it deployed, hi/ar/th skipped).
    const broken = ["python3 << 'PYEOF'", 'text = "un"idea" splendida"', "print(text)", "PYEOF"].join("\n");
    const r = pyPreflight(broken);
    expect(r).not.toBeNull();
    expect(r.success).toBe(false);
    expect(r.error).toContain("M5 gate");
    expect(r.error).toContain("JSON");
  });

  it("BLOCKS an unclosed-parenthesis heredoc", () => {
    const cmd = ["python3 << 'PY'", "def f(:", "  pass", "PY"].join("\n");
    const r = pyPreflight(cmd);
    expect(r).not.toBeNull();
    expect(r.error).toContain("SYNTAX ERROR");
  });

  it("ignores non-python heredocs", () => {
    const cmd = ["bash << 'EOF'", "def f(:", "EOF"].join("\n");
    expect(pyPreflight(cmd)).toBeNull();
  });

  it("ignores plain python file runs", () => {
    expect(pyPreflight("python3 script.py")).toBeNull();
  });
});

describe("_extractHeredoc", () => {
  it("handles quoted, double-quoted, unquoted and dashed delimiters", () => {
    expect(_extractHeredoc("python3 << 'EOF'\nx=1\nEOF").delim).toBe("EOF");
    expect(_extractHeredoc('python3 << "EOF"\nx=1\nEOF').delim).toBe("EOF");
    expect(_extractHeredoc("python3 << EOF\nx=1\nEOF").delim).toBe("EOF");
    expect(_extractHeredoc("python3 <<- 'EOF'\nx=1\nEOF").delim).toBe("EOF");
    expect(_extractHeredoc("python3 << 'EOF'\nx=1\nEOF").body).toBe("x=1");
  });

  it("returns null when there is no heredoc", () => {
    expect(_extractHeredoc("python3 script.py")).toBeNull();
    expect(_extractHeredoc("")).toBeNull();
  });
});
