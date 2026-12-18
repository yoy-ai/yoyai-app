/**
 * [P3-203 2026-11-02 fleet audit] The wrapper WITHOUT its tool name — and what
 * the model was told about it.
 *
 * 1,200 failure rows (6 agents, 10-28 → 11-02) hold 5 rows where the argument
 * object arrived one level down and the tool name was absent (or replaced by a
 * descriptive sibling). Every one carried a complete, runnable command:
 *
 *   DavidParker 2026-11-02T08:44:20.482Z  {"args":{"command":"echo '=== SEARCH LOGS FOR CHAT LINK DISABLED ==='; …","reason":…}}
 *   HugoDay     2026-11-02T08:25:43.653Z  {"args":{"command":"cd /Users/macmini1/YOY/source && echo '=== is C553 base on origin/main? ==='; …","reason":…},"purpose":…}
 *   GraceRoy    2026-11-01T15:07:56.448Z  {"args":{"command":"cd /tmp; UA='Mozilla/5.0 …'; curl -sS -A \"$UA\" …","reason":…}}
 *   GraceRoy    2026-11-01T15:07:57.963Z  {"args":{"command":"cd /tmp; UA='Mozilla/5.0 …'; # dump all …","reason":…}}
 *
 * P3-181 recovers the same shape WHEN it names the tool. It refuses these (the
 * name is the proof it asks for) — and that refusal is correct. The message was
 * not: all four were answered "shell_exec: command field is empty", which
 * describes a value that was never sent, while the value sat one level down.
 * The model responded by re-deriving a command it had already written.
 *
 * Pinned here:
 *  1. the fleet payloads are recovered from their BODY, proved against the
 *     tool's own schema (never by guessing the name)
 *  2. an inner object written for a DIFFERENT tool is still refused
 *  3. a call that was already readable is untouched (no unwrap, no note)
 *  4. unrecoverable nesting gets the truthful message, on the raw args
 *  5. end-to-end: the David shape really RUNS though the dispatch boundary
 */
const { unwrapNested, nestedNote, decorateNested } = require("../../runtime/envelope-args.js");

describe("P3-203 nested args with no tool name", () => {
  describe("recovery — proved by the body, not by a name", () => {
    test("DavidParker 08:44:20Z shape: {args:{command,reason}}", () => {
      const inner = {
        command:
          "echo '=== SEARCH LOGS FOR CHAT LINK DISABLED ==='; for d in ~/Library/Logs/yoyai; do ls -lat \"$d\"; done",
        reason: "find why the chat link is disabled",
      };
      const r = unwrapNested("shell_exec", { args: inner });
      expect(r).not.toBeNull();
      expect(r.args).toBe(inner); // same object, byte for byte
      expect(r.holderKey).toBe("args");
      expect(r.droppedKeys).toEqual([]);
    });

    test("GraceRoy 15:07:56Z shape: command alone is enough (reason is advisory)", () => {
      const r = unwrapNested("shell_exec", {
        args: { command: "cd /tmp; UA='Mozilla/5.0'; curl -sS -A \"$UA\" https://puremarble.com.au/" },
      });
      expect(r).not.toBeNull();
      expect(r.args.command).toMatch(/^cd \/tmp; UA=/);
      expect(r.innerKeys).toEqual(["command"]);
    });

    test("HugoDay 08:25:43Z shape: descriptive sibling key is dropped, and named", () => {
      const r = unwrapNested("shell_exec", {
        args: {
          command: "cd /Users/macmini1/YOY/source && git merge-base --is-ancestor 61d505364 origin/main",
          reason: "lineage",
        },
        purpose: "check C553 base",
      });
      expect(r).not.toBeNull();
      expect(r.droppedKeys).toEqual(["purpose"]); // never silent: the note names it
      expect(r.outerKeys.sort()).toEqual(["args", "purpose"]);
    });

    test("works through the alias too", () => {
      const r = unwrapNested("shell_exec", { args: { command: "ls -la" }, tool: "shell_command" });
      expect(r).not.toBeNull();
      expect(r.args.command).toBe("ls -la");
    });
  });

  describe("refusals — the body must belong to THIS tool", () => {
    test("an inner object written for another tool is not unwrapped", () => {
      expect(unwrapNested("shell_exec", { args: { path: "/etc/hosts" } })).toBeNull();
    });

    test("an inner object missing the PRIMARY parameter is not unwrapped", () => {
      expect(unwrapNested("shell_exec", { args: { reason: "why" } })).toBeNull();
      expect(unwrapNested("shell_exec", { args: { command: "   " } })).toBeNull();
    });

    test("a call that was already readable is left alone", () => {
      expect(unwrapNested("shell_exec", { command: "ls -la" })).toBeNull();
      expect(unwrapNested("shell_exec", { command: "ls", reason: "why" })).toBeNull();
    });

    test("the top level must not be holding a field this tool would have used", () => {
      expect(unwrapNested("shell_exec", { args: { command: "ls" }, reason: "why" })).toBeNull();
    });

    test("two argument-object candidates are ambiguous", () => {
      expect(unwrapNested("shell_exec", { args: { command: "ls" }, meta: { a: 1 } })).toBeNull();
    });

    test("a body that names a DIFFERENT tool stays P3-181's refusal", () => {
      expect(unwrapNested("shell_exec", { tool: "read_file", args: { command: "ls" } })).toBeNull();
      expect(unwrapNested("read_file", { tool: "shell_exec", args: { path: "/tmp/a" } })).toBeNull();
    });

    test("empty inner / empty outer / non-objects", () => {
      expect(unwrapNested("shell_exec", { args: {} })).toBeNull();
      expect(unwrapNested("shell_exec", {})).toBeNull();
      expect(unwrapNested("shell_exec", null)).toBeNull();
      expect(unwrapNested("shell_exec", ["ls"])).toBeNull();
    });

    test("an unknown tool (no schema) keeps legacy behaviour", () => {
      expect(unwrapNested("no_such_tool_xyz", { args: { command: "ls" } })).toBeNull();
    });
  });

  describe("the message when the payload stays nested", () => {
    const fail = (error) => ({ success: false, error });

    test("says NESTED, names the inner fields, and forbids re-deriving", () => {
      const n = nestedNote("shell_exec", { args: { command: "echo hi", reason: "logs" } });
      expect(n).toMatch(/NESTED one level down/);
      expect(n).toContain('"command"');
      expect(n).toMatch(/NOTHING RAN/);
      expect(n).toMatch(/one level up/);
      expect(n).toMatch(/Do not re-derive/);
      // the lie it replaces
      expect(n).not.toMatch(/field is empty/);
    });

    test("names what is foreign when the body belongs to another tool", () => {
      const n = nestedNote("shell_exec", { args: { path: "/etc/hosts" } });
      expect(n).toMatch(/none of which shell_exec declares/);
      expect(n).toContain('"path"');
    });

    test("nothing to say for a flat call, an empty inner, or {} args", () => {
      expect(nestedNote("shell_exec", { command: "ls" })).toBeNull();
      expect(nestedNote("shell_exec", { args: {} })).toBeNull();
      expect(nestedNote("shell_exec", {})).toBeNull();
      expect(nestedNote("shell_exec", null)).toBeNull();
    });

    test("decorateNested appends to a FAILURE only, and is idempotent", () => {
      const raw = { args: { command: "echo hi" } };
      const r = decorateNested(fail("shell_exec: command field is empty."), raw, "shell_exec");
      expect(r.error).toMatch(/command field is empty/); // legacy sentence kept (P3-199)
      expect(r.error).toMatch(/NESTED one level down/);
      expect(r.argsSuspect).toBe("nested");
      // second pass changes nothing
      expect(decorateNested(r, raw, "shell_exec")).toBe(r);
    });

    test("never touches a success or a policy block", () => {
      const raw = { args: { command: "echo hi" } };
      const ok = { success: true, output: "hi" };
      expect(decorateNested(ok, raw, "shell_exec")).toBe(ok);
      const blocked = { success: false, blocked: true, error: "blocked" };
      expect(decorateNested(blocked, raw, "shell_exec")).toBe(blocked);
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
      tmp = fs.mkdtempSync(path.join(os.tmpdir(), "p3-203-e2e-"));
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

    test("the David 08:44Z shape RUNS and says the shape was wrong", async () => {
      const r = await mkEx().executeTool("shell_exec", { args: { command: "echo p3203-nested-ok", reason: "test" } });
      expect(r.success).toBe(true);
      expect(String(r.stdout || "")).toMatch(/p3203-nested-ok/);
      expect(String(r.output || "")).toContain("CALL SHAPE");
    });

    test("NEGATIVE CONTROL — flat args stay byte-clean", async () => {
      const r = await mkEx().executeTool("shell_exec", { command: "echo p3203-flat-ok" });
      expect(r.success).toBe(true);
      expect(String(r.stdout || "")).toMatch(/p3203-flat-ok/);
      expect(String(r.output || "")).not.toContain("CALL SHAPE");
      expect(r.argsSuspect).toBeUndefined();
    });

    test("NEGATIVE CONTROL — a nested body for another tool does NOT run", async () => {
      const r = await mkEx().executeTool("shell_exec", { args: { path: "/etc/hosts" } });
      expect(r.success).toBe(false);
      expect(String(r.stdout || "")).not.toMatch(/etc\/hosts/);
      // the model is told the truth instead of "command field is empty"
      expect(String(r.error || "")).toMatch(/NESTED one level down/);
      expect(r.argsSuspect).toBe("nested");
    });
  });
});
