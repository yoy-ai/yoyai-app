/**
 * p3-166-quoted-payload-is-not-a-step.test.js — [P3-166 2026-11-01]
 *
 * WHY THIS TEST EXISTS
 *
 * P3-162 taught the `[cmd] Command failed:` signature to name the LAST step of
 * a multi-line command instead of line 1. It stripped heredoc bodies — and only
 * heredoc bodies. The other multi-line transport is a quoted payload:
 *
 *     cd <dir> && python3 -c "
 *     import json
 *     m = json.load(open('data/calc-model-v3.json'))
 *     print('type:', type(m['conditions'][0]).__name__)
 *     "
 *
 * That is ONE bash statement: inside "…" a newline is a literal character, so
 * none of those inner lines ran on its own. Counted per line, the closing `"`
 * became "the last step" and the model was handed a signature reading
 *
 *     … (+11 lines) LAST STEP: " — a 13-line command: the earlier lines usually
 *     succeed (they write the file), the LAST one is what ran and failed
 *
 * Measured rows: fay 2026-11-01T08:06:43.605Z and 08:36:37.279Z (both this
 * shape, both shell_exec), and the same construction one row earlier at
 * 08:18:54Z. Three facts are wrong at once in that signature — the LAST STEP
 * names a command that does not exist, the line count counts the payload, and
 * the sentence "the earlier lines usually succeed (they write the file)" is
 * false for a string literal: nothing wrote a file, and no inner line ran.
 *
 * The fix is a bash-faithful quote scan (`_scanShellLine`) plus `_cmdShape`:
 * a line is a step only where it carries text OUTSIDE a quote, and a step's
 * display form ends at the quote it opened — so the step reads `python3 -c`,
 * never `python3 -c "` and never a line of the payload. Heredoc handling from
 * P3-162 is unchanged (its tests must stay green), and single-line commands
 * stay byte-identical, because every hint keys on them.
 */
import { describe, expect, it } from "vitest";

const path = require("path");

const ROOT = path.resolve(__dirname, "../../..");
const SHELL = path.join(ROOT, "src/tool-handlers/shell-run-command.js");
const { _cmdSignature, applyShellRunMixin } = require(SHELL);

const PAYLOAD_TAIL =
  "it ends with a quoted multi-line payload — bash ran that payload as ONE command";

/** The signature the executor builds: `_cmdSignature(command, error.message)`. */
function sigOf(command) {
  return _cmdSignature(command, "Command failed: " + command);
}

// ── Real fay row (2026-11-01T08:06:43.605Z), reconstructed to its shape ──────
const FAY_CMD = [
  'cd /Users/macmini1/YOY/Fay/workspace/projects/shopfitter/ame3 && python3 -c "',
  "import json",
  "m = json.load(open('data/calc-model-v3.json'))",
  "conds = m.get('conditions', [])",
  "print('type:', type(conds[0]).__name__, '| sample:', conds[:3])",
  "for key in m.keys():",
  "    print(key)",
  '"',
].join("\n");

describe("P3-166 — a quoted multi-line payload is ONE step, not one per line", () => {
  it('never emits `LAST STEP: "` for a `-c` payload (fay 2026-11-01T08:06:43Z)', () => {
    const sig = sigOf(FAY_CMD);
    expect(sig).not.toContain('LAST STEP: "');
    expect(sig).not.toContain("LAST STEP:");
    // and it says what is actually true: the payload IS the program
    expect(sig).toContain(PAYLOAD_TAIL);
    expect(sig).not.toContain("\n");
  });

  it("leaks no payload line into the signature (the model must not read it as a step)", () => {
    const sig = sigOf(FAY_CMD);
    expect(sig).not.toContain("calc-model-v3");
    expect(sig).not.toContain("conds[0]");
    expect(sig).not.toContain("import json");
  });

  it("does not claim the payload lines were steps that 'write the file'", () => {
    const sig = sigOf(FAY_CMD);
    expect(sig).not.toContain("the earlier lines usually succeed (they write the file)");
    expect(sig).not.toContain("-line command");
  });

  it("a payload line that LOOKS like a command is never named as the failing step", () => {
    // the classic false lead: the agent is told to go fix a line that never ran
    const cmd = ['python3 -c "', "node --check /tmp/never-ran.js", "import os", '"'].join("\n");
    const sig = sigOf(cmd);
    expect(sig).not.toContain("node --check");
    expect(sig).toContain(PAYLOAD_TAIL);
  });

  it("still names a real step that follows a payload", () => {
    const cmd = ['cd /tmp', 'python3 -c "', "print(1)", '"', "node /tmp/x.js"].join("\n");
    const sig = sigOf(cmd);
    expect(sig).toContain("LAST STEP: node /tmp/x.js");
  });

  it("names the `-c` step itself when the payload belongs to the last command", () => {
    const cmd = ["cd /tmp", 'python3 -c "', "print(1)", '"'].join("\n");
    expect(sigOf(cmd)).toContain("LAST STEP: python3 -c ");
  });

  it("handles a single-quoted multi-line payload the same way (bash -c '…')", () => {
    const cmd = ["bash -c '", "echo hi", "exit 1", "'"].join("\n");
    const sig = sigOf(cmd);
    expect(sig).toContain(PAYLOAD_TAIL);
    expect(sig).not.toContain("LAST STEP: '");
  });

  it("an escaped quote inside \"…\" does not close the payload early", () => {
    const cmd = ['python3 -c "', 'print(\\"hi\\")', '"', "node /tmp/x.js"].join("\n");
    expect(sigOf(cmd)).toContain("LAST STEP: node /tmp/x.js");
  });

  it("balanced quotes on ONE line stay a plain step (no payload claim)", () => {
    const cmd = ["cd /tmp", 'grep -n "trial" index.html', "node /tmp/x.js"].join("\n");
    const sig = sigOf(cmd);
    expect(sig).toContain("LAST STEP: node /tmp/x.js");
    expect(sig).not.toContain(PAYLOAD_TAIL);
  });

  it("survives a payload that is never closed on any line", () => {
    const cmd = ["cd /tmp", 'python3 -c "', "print(1", "print(2"].join("\n");
    const sig = sigOf(cmd);
    expect(sig).not.toContain("\n");
    // an unterminated quote is a parse error bash never runs (`bash -n` guards
    // it first), so the honest reading is the command that owns the payload.
    expect(sig).toContain("LAST STEP: python3 -c");
    expect(sig).not.toContain("print(1");
  });

  it("never names the closing quote of a nested heredoc-bearing payload", () => {
    // `ssh host "wsl bash -s" <<'EOF'` — quotes on line 1 are balanced, the body
    // is a heredoc: P3-162 behaviour must be untouched.
    const cmd = ['ssh yoy_win_r1 "wsl bash -s" <<\'REMOTE_EOF\'', "cd /root/OSWorld", "ls", "REMOTE_EOF"].join(
      "\n",
    );
    const sig = sigOf(cmd);
    expect(sig).not.toContain("LAST STEP:");
    expect(sig).toContain("it ends with its heredoc body");
  });
});

describe("P3-166 — P3-162 heredoc behaviour is untouched", () => {
  it("still names the last step of a heredoc-then-run command", () => {
    const cmd = ["cat > /tmp/a.sh <<'EOF'", "echo hi", "EOF", "bash /tmp/a.sh"].join("\n");
    expect(sigOf(cmd)).toContain("LAST STEP: bash /tmp/a.sh");
  });

  it("an unterminated quote inside a heredoc BODY cannot swallow the terminator", () => {
    const cmd = ["cat > /tmp/q.sh <<'EOF'", 'echo "unclosed', "EOF", "bash /tmp/q.sh"].join("\n");
    expect(sigOf(cmd)).toContain("LAST STEP: bash /tmp/q.sh");
  });

  it("single-line commands stay byte-identical to the legacy form", () => {
    const cmd = 'grep -n "trial" /Users/x/y/index.html';
    const legacy = ("Command failed: " + cmd).split("\n")[0].substring(0, 120);
    expect(sigOf(cmd)).toBe(legacy);
  });
});

describe("P3-166 — the executor emits the corrected signature", () => {
  it("a failing `-c` payload reports the payload, never `LAST STEP: \"`", async () => {
    function Fake() {}
    applyShellRunMixin(Fake);
    const inst = new Fake();
    inst.devMode = true;
    inst._activePids = new Set();
    inst.approvalCallback = null;
    inst._auditLogEntry = () => {};
    inst._classifyCommandRisk = () => "low";
    const cmd = 'python3 -c "\nimport sys\nsys.exit(3)\n"';
    const res = await inst._runCommand(cmd, { timeout: 20000 });
    expect(res.success).toBe(false);
    const text = String(res.error);
    expect(text).not.toContain('LAST STEP: "');
    expect(text).toContain("quoted multi-line payload");
  }, 30000);
});
