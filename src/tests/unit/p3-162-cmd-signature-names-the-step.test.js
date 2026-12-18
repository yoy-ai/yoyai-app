/**
 * p3-162-cmd-signature-names-the-step.test.js — [P3-162 2026-11-01]
 *
 * WHY THIS TEST EXISTS
 *
 * Every failed `shell_exec` ends with a one-line command signature:
 *
 *     <the child's stderr>
 *     [cmd] Command failed: <command>
 *
 * That signature was built as `error.message.split("\n")[0]` — line 1 of the
 * command and nothing else. For a multi-line command line 1 is the SETUP step
 * (`cat > /tmp/x.js <<'EOF'`), while the step that ran and failed is the LAST
 * one (`node /tmp/x.js`). Measured on the 1200-row fleet sample (six agents,
 * 2026-10-27..11-01): 651 rows carried a `[cmd] Command failed:` signature, 214
 * of them came from multi-line commands, and in 205 the signature named line 1
 * only. Those rows show the model a command shape whose last line is absent.
 *
 * david 2026-11-01T00:59:05.322Z is the exact shape, byte-accurate:
 *   command  `cat > /tmp/remove-trial-ui.js <<'EOF' … EOF\nnode /tmp/remove-trial-ui.js`
 *   stderr   `ABORT banner: "…" "…"`      ← the script's OWN message: it ran
 *   signature`[cmd] Command failed: cat > /tmp/remove-trial-ui.js <<'EOF'`
 * and the hint layer, reading that signature, concluded the heredoc was the
 * problem and told him to `save_file` a body that had already written itself
 * (the next beat ran `node /tmp/remove-trial-ui.js` and printed the same
 * banner). One wrong lead, one wasted turn per occurrence.
 *
 * The fix keeps one line — never more lines than before — and names the step
 * that actually ran. Single-line commands stay byte-identical, because every
 * hint in shell-preflight/ and every existing test keys on them.
 */
import { describe, expect, it } from "vitest";

const fs = require("fs");
const path = require("path");

const ROOT = path.resolve(__dirname, "../../..");
const SHELL = path.join(ROOT, "src/tool-handlers/shell-run-command.js"); // facade re-exports _cmdSignature + applyShellRunMixin
const SHELL_ENGINE = path.join(ROOT, "src/tool-handlers/shell-exec-engine-family.js"); // [AME C592] signature call-site moved verbatim
const { _cmdSignature, applyShellRunMixin } = require(SHELL);

// ── Real david row, reconstructed to the recorded shape ─────────────────────
const DAVID_CMD = [
  "cat > /tmp/remove-trial-ui.js <<'EOF'",
  "const fs = require('fs');",
  "const p = '/Users/andyliteco.com.au/YOY/deploy-main/src/renderer/index.html';",
  "let s = fs.readFileSync(p, 'utf8');",
  "if (!s.includes('trial-banner')) {",
  '  console.log("ABORT banner: \\"trial-banner\\" \\"not found\\"");',
  "  throw new Error('fatal guard: this test cannot run');",
  "}",
  "EOF",
  "node /tmp/remove-trial-ui.js",
].join("\n");
const DAVID_MSG = "Command failed: " + DAVID_CMD.replace(/\n/g, "\n");
const ABORT_STDERR = 'ABORT banner: "trial-banner" "not found"';

/** Attach hints the way the executor does, and return the whole text. */
function signatureOf(cmd, msg) {
  return _cmdSignature(cmd, msg);
}

describe("P3-162 — the [cmd] signature names the step that ran", () => {
  it("names the LAST step, not only the heredoc opener (david 2026-11-01T00:59:05Z)", () => {
    const sig = signatureOf(DAVID_CMD, DAVID_MSG);
    expect(sig.startsWith("Command failed: cat > /tmp/remove-trial-ui.js <<'EOF'")).toBe(true);
    expect(sig).toContain("LAST STEP: node /tmp/remove-trial-ui.js");
    expect(sig).toContain("10-line command");
    // the heredoc BODY is never echoed — the signature stays one short line
    expect(sig).not.toContain("readFileSync");
    expect(sig).not.toContain("\n");
  });

  it("stays byte-identical for a single-line command (every existing hint keys on it)", () => {
    const cmd = 'grep -n "trial" /Users/x/y/index.html';
    const msg = "Command failed: " + cmd;
    const legacy = msg.split("\n")[0].substring(0, 120);
    expect(signatureOf(cmd, msg)).toBe(legacy);
  });

  it("caps the legacy form at 120 chars, unchanged, when there is no newline", () => {
    const cmd = "echo " + "a".repeat(400);
    const sig = signatureOf(cmd, "Command failed: " + cmd);
    expect(sig.length).toBe(120);
    expect(sig.startsWith("Command failed: echo aaaa")).toBe(true);
  });

  it("handles CRLF and blank lines without inventing steps", () => {
    const cmd = "cat > /tmp/a.sh <<'EOF'\r\n\necho hi\r\nEOF\r\n\r\nbash /tmp/a.sh\r\n";
    const sig = signatureOf(cmd, "Command failed: " + cmd);
    expect(sig).toContain("LAST STEP: bash /tmp/a.sh");
    expect(sig).toContain("4-line command"); // the 4 non-blank lines, not the 7 raw ones
    expect(sig).not.toContain("\r");
  });

  it("counts the skipped middle lines so the model knows nothing was dropped silently", () => {
    const cmd = "set -e\necho one\necho two\necho three\npython3 /tmp/x.py";
    const sig = signatureOf(cmd, "Command failed: " + cmd);
    expect(sig).toContain("(+3 lines)");
    expect(sig).toContain("LAST STEP: python3 /tmp/x.py");
  });

  it("keeps the signature short even for a 200-line command (tool budget)", () => {
    const cmd = ["cat > /tmp/big.py <<'EOF'"]
      .concat(Array.from({ length: 197 }, (_, i) => `print(${i})`))
      .concat(["EOF", "/usr/bin/python3 /tmp/big.py"])
      .join("\n");
    const sig = signatureOf(cmd, "Command failed: " + cmd);
    expect(sig).toContain("LAST STEP: /usr/bin/python3 /tmp/big.py");
    expect(sig.length).toBeLessThan(300);
    expect(sig).not.toContain("\n");
  });

  it("falls back to the exec message when the command was not recorded", () => {
    expect(signatureOf("", "Command failed: true\nfalse")).toBe("Command failed: true");
    expect(signatureOf(undefined, "spawn /bin/bash ENOENT")).toBe("spawn /bin/bash ENOENT");
  });

  it("never names a heredoc body or its terminator as the failing step", () => {
    // a command that ONLY writes a file: the last line is the terminator, and
    // `LAST STEP: EOF` would be its own false lead.
    const writeOnly = ["cat > /tmp/note.md <<'EOF'", "# heading", "- item", "EOF"].join("\n");
    const sig = signatureOf(writeOnly, "Command failed: " + writeOnly);
    expect(sig).not.toContain("LAST STEP: EOF");
    expect(sig).not.toContain("LAST STEP: - item");
    expect(sig).toContain("it ends with its heredoc body");

    // tab-indented terminator (`<<-`) is still a terminator, not a step
    const dashed = ["cat > /tmp/a.sh <<-'EOF'", "\techo hi", "\tEOF", "bash /tmp/a.sh"].join("\n");
    expect(signatureOf(dashed, "Command failed: " + dashed)).toContain("LAST STEP: bash /tmp/a.sh");
  });

  it("is wired into the failure path (source contract)", () => {
    const src = fs.readFileSync(SHELL_ENGINE, "utf8"); // [AME C592] guard follows the band
    expect(src).toContain("_cmdSignature(command, error.message)");
    // the old line-1-only construction must be gone from the failure branch
    expect(src).not.toContain('const _cmdFirstLine = String(error.message || "")\n              .split("\\n")[0]');
  });
});

describe("P3-162 — the executor actually emits it", () => {
  function fakeExecutor() {
    function Fake() {}
    applyShellRunMixin(Fake);
    const inst = new Fake();
    inst.devMode = true;
    inst._activePids = new Set();
    inst.approvalCallback = null;
    inst._auditLogEntry = () => {};
    inst._classifyCommandRisk = () => "low";
    return inst;
  }

  it("a two-line command that fails on its last step says so", async () => {
    const inst = fakeExecutor();
    const res = await inst._runCommand("echo setting-up\nfalse", { timeout: 20 });
    expect(res.success).toBe(false);
    expect(String(res.error)).toContain("[cmd]");
    expect(String(res.error)).toContain("LAST STEP: false");
  }, 20000);
});
