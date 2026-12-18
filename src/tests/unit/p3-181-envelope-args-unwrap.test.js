/**
 * [P3-181 2026-11-02 fleet audit] The model wrapped the call inside itself:
 *   { tool: "shell_exec", args: { command: "…" } }
 *
 * Fleet rows (1,200 failure rows / 6 agents / 10-27 → 11-01) with this shape:
 *   GraceRoy 2026-11-01T15:07:56.448Z  {"args":{"command":"cd /tmp; UA=… curl …"},"tool":"shell_exec"}
 *   GraceRoy 2026-11-01T15:07:57.963Z  {"args":{"command":"… sitemap dump …"},"tool":"shell_exec"}
 *   Fay      2026-11-01T18:25:53.824Z  {"args":{"command":"cd …/site && grep -rhoE …"},"tool":"shell_exec"}
 * Each carried a complete, runnable command. The executor read a top-level
 * `command`, found nothing and answered "command field is empty" — so a whole
 * turn was spent re-deriving a command that was already correct. Nothing ran.
 *
 * Pinned here:
 *  1. the three verbatim fleet payloads unwrap to their inner object
 *  2. everything ambiguous is REFUSED (no fabrication, no redirect)
 *  3. end-to-end: the wrapped call really runs, and the model is told the shape
 *     was wrong; the unwrapped shape is never silently blessed
 *  4. negative control: ordinary args are untouched (no note, same result)
 */
const { unwrapEnvelope, envelopeNote } = require("../../runtime/envelope-args.js");

describe("P3-181 envelope-args unwrap", () => {
  describe("detection — the fleet payloads", () => {
    test("GraceRoy 15:07:56Z shape: {args:{command},tool}", () => {
      const raw = {
        args: { command: "cd /tmp; UA='Mozilla/5.0'; curl -sS -A \"$UA\" https://puremarble.com.au/" },
        tool: "shell_exec",
      };
      const r = unwrapEnvelope("shell_exec", raw);
      expect(r).not.toBeNull();
      expect(r.args.command).toMatch(/^cd \/tmp; UA=/);
      expect(r.declaredTool).toBe("shell_exec");
      expect(r.outerKeys.sort()).toEqual(["args", "tool"]);
    });

    test("Fay 18:25:53Z shape: inner object keeps its exact fields", () => {
      const inner = { command: 'cd /Users/macmini1/YOY/Fay/workspace && grep -rhoE "hero3-bg" . | head' };
      const r = unwrapEnvelope("shell_exec", { args: inner, tool: "shell_exec" });
      expect(r.args).toBe(inner); // same object, byte for byte — nothing rebuilt
    });

    test("the shell_command alias names the same tool", () => {
      const r = unwrapEnvelope("shell_exec", { tool: "shell_command", args: { command: "ls -la" } });
      expect(r).not.toBeNull();
      expect(r.args.command).toBe("ls -la");
    });

    test("alternate envelope vocabulary is understood", () => {
      expect(unwrapEnvelope("read_file", { name: "read_file", arguments: { path: "/tmp/a" } }).args.path).toBe(
        "/tmp/a",
      );
      expect(unwrapEnvelope("read_file", { functionName: "read_file", input: { path: "/tmp/b" } }).args.path).toBe(
        "/tmp/b",
      );
    });
  });

  describe("refusals — never guess, never redirect", () => {
    test("a call for a DIFFERENT tool is not unwrapped", () => {
      expect(unwrapEnvelope("shell_exec", { tool: "read_file", args: { path: "/etc/hosts" } })).toBeNull();
    });

    test("no declared tool name → cannot prove intent", () => {
      expect(unwrapEnvelope("shell_exec", { args: { command: "rm -rf /tmp/x" } })).toBeNull();
    });

    test("empty inner object belongs to empty-args.js, not here", () => {
      expect(unwrapEnvelope("shell_exec", { tool: "shell_exec", args: {} })).toBeNull();
    });

    test("a real argument next to the wrapper is never dropped", () => {
      // `reason` would be silently lost → treat as a normal (bad) call instead
      expect(unwrapEnvelope("shell_exec", { tool: "shell_exec", args: { command: "ls" }, reason: "why" })).toBeNull();
    });

    test("non-objects and non-object inner values", () => {
      expect(unwrapEnvelope("shell_exec", {})).toBeNull();
      expect(unwrapEnvelope("shell_exec", null)).toBeNull();
      expect(unwrapEnvelope("shell_exec", ["a"])).toBeNull();
      expect(unwrapEnvelope("shell_exec", { tool: "shell_exec", args: "ls -la" })).toBeNull();
      expect(unwrapEnvelope("shell_exec", { tool: "shell_exec", args: ["ls"] })).toBeNull();
      expect(unwrapEnvelope("shell_exec", { tool: 42, args: { command: "ls" } })).toBeNull();
    });

    test("an ordinary shell call is not an envelope", () => {
      expect(unwrapEnvelope("shell_exec", { command: "ls -la" })).toBeNull();
      expect(unwrapEnvelope("shell_exec", { command: "ls", reason: "listing" })).toBeNull();
    });

    test("over-long outer objects are refused (not an envelope vocabulary)", () => {
      expect(unwrapEnvelope("shell_exec", { tool: "shell_exec", args: { command: "ls" }, a: 1, b: 2 })).toBeNull();
    });
  });

  describe("the note", () => {
    test("names the wrapper keys and the correct shape", () => {
      const n = envelopeNote("shell_exec", ["args", "tool"]);
      expect(n).toMatch(/nested inside a wrapper/);
      expect(n).toContain("args, tool");
      expect(n).toMatch(/ran the call/);
      expect(n).toMatch(/shell_exec \{ … \}/);
    });
  });

  // ── end-to-end through the real dispatch boundary ─────────────────────────
  describe("end-to-end through executeTool", () => {
    const { ToolExecutor } = require("../../tool-executor.js");
    const mkEx = () =>
      new ToolExecutor({ loadConfig: () => ({ security: { lockedMode: false, shell: true, fileAccess: true } }) });

    let tmp;
    beforeAll(() => {
      const fs = require("fs");
      const os = require("os");
      const path = require("path");
      tmp = fs.mkdtempSync(path.join(os.tmpdir(), "p3-181-e2e-"));
      process.env.YOY_DATA_DIR = tmp;
    });
    afterAll(() => {
      const fs = require("fs");
      delete process.env.YOY_DATA_DIR;
      try {
        fs.rmSync(tmp, { recursive: true, force: true });
      } catch (_) {
        /* best effort */
      }
    });

    test("the wrapped fleet shape RUNS and says the shape was wrong", async () => {
      const r = await mkEx().executeTool("shell_exec", {
        tool: "shell_exec",
        args: { command: "echo p3181-wrapped-ok" },
      });
      expect(r.success).toBe(true);
      expect(String(r.stdout || "")).toMatch(/p3181-wrapped-ok/);
      expect(String(r.output || "")).toContain("CALL SHAPE");
      // it really ran — the model is not told to re-send
      expect(String(r.output || "")).not.toMatch(/re-issue it/i);
    });

    test("NEGATIVE CONTROL — plain args stay byte-clean (no note, no marker)", async () => {
      const r = await mkEx().executeTool("shell_exec", { command: "echo p3181-plain-ok" });
      expect(r.success).toBe(true);
      expect(String(r.stdout || "")).toMatch(/p3181-plain-ok/);
      expect(String(r.output || "")).not.toContain("CALL SHAPE");
      expect(r.argsSuspect).toBeUndefined();
    });

    test("NEGATIVE CONTROL — a wrapper naming another tool does NOT run its command", async () => {
      const r = await mkEx().executeTool("read_file", {
        tool: "shell_exec",
        args: { command: "echo p3181-must-not-run" },
      });
      expect(r.success).toBe(false);
      // nothing was executed: no stdout, and read_file's own missing-path message
      expect(String(r.stdout || "")).not.toContain("p3181-must-not-run");
      expect(String(r.error || "")).toContain("read_file needs a file path");
      // the shell command only survives as quoted args inside that message
      expect(String(r.error || "")).not.toContain("CALL SHAPE");
    });
  });
});
