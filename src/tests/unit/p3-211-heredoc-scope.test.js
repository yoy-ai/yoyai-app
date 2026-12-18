/**
 * p3-211 — a Python heredoc cannot see a shell variable.
 * Real row: `root='/…'; python3 - <<'PY' … pathlib.Path(root) …` → NameError.
 */
const { classifyHeredocScope } = require("../../runtime/loop-engine/shell-preflight/heredoc-scope");
const { attachShellHints } = require("../../runtime/loop-engine/shell-preflight");

const CMD = [
  "root='/Users/x/deploy-main'; python3 - <<'PY'",
  "import pathlib",
  "p = pathlib.Path(root)/'resources'",
  "PY",
].join("\n");
const OUT =
  "Traceback (most recent call last):\n  File \"<stdin>\", line 2, in <module>\nNameError: name 'root' is not defined";

describe("P3-211 heredoc scope", () => {
  it("classifies the real row and names all three fixes", () => {
    const h = classifyHeredocScope(CMD, OUT);
    expect(h).toBeTruthy();
    expect(h).toMatch(/SHELL variable/);
    expect(h).toMatch(/define it inside the script/);
    expect(h).toMatch(/os\.environ/);
    expect(h).toMatch(/sys\.argv/);
    expect(h).toMatch(/Do not just re-quote/);
  });

  it("stays silent when the name was never a shell variable", () => {
    const out = "NameError: name 'foo' is not defined";
    expect(classifyHeredocScope("python3 - <<'PY'\nprint(foo)\nPY", out)).toBeNull();
  });

  it("stays silent without a heredoc", () => {
    expect(classifyHeredocScope("python3 -c 'print(root)'", OUT)).toBeNull();
  });

  it("stays silent on unrelated errors", () => {
    expect(classifyHeredocScope(CMD, "SyntaxError: invalid syntax")).toBeNull();
  });

  it("wired: the hint reaches the tool result", () => {
    const r = attachShellHints({ success: false, error: "", stderr: OUT }, CMD, {});
    expect(String(r.error || r.output)).toMatch(/a Python heredoc never sees it/);
  });
});
