/**
 * [P3-83 2026-10-29 fleet audit] A tool call that arrives with ZERO arguments.
 *
 * Fleet evidence (6 failure-log.jsonl files, 828 rows, 3 days): 53 rows carried
 * `args` = "{}" — 17 × shell_exec, 20 × web_get_text, 7 × search_code,
 * 3 × read_file_chunk + singletons. The shell bursts are 3 identical calls in
 * 7 ms with elapsedMs 0–4 ms (provider parallel tool calls, args stream empty).
 *
 * The old answer — "command field is empty. Correct shape: …" — reads as "your
 * value was rejected", so the model re-derives a call it already had right. The
 * diagnosis here states what actually happened: nothing was sent, nothing ran.
 *
 * Pinned by this file:
 *  1. `{}` and a missing arg object are called EMPTY; all-blank values are BLANK
 *  2. the note rides the error string that reaches the model + tags the row
 *  3. it is additive and idempotent — a real wrong-value failure is untouched
 *     (negative control: the P3-16 `{ path: "find …" }` shape stays untagged)
 */
const { verdict, decorateFailure, _isBlank } = require("../../runtime/empty-args.js");
const { captureFailurePacket } = require("../../tool-telemetry.js");

describe("P3-83 empty-args diagnosis", () => {
  describe("verdict", () => {
    test("the exact fleet shape: args = {}", () => {
      const v = verdict({});
      expect(v.code).toBe("empty");
      expect(v.note).toMatch(/arguments arrived EMPTY/);
      // must tell the model NOT to burn a turn changing strategy
      expect(v.note).toMatch(/re-issue it/i);
    });

    test("a missing arg object counts as empty too", () => {
      expect(verdict(undefined).code).toBe("empty");
      expect(verdict(null).code).toBe("empty");
    });

    test("keys present but every value blank is BLANK, not empty", () => {
      const v = verdict({ command: "" });
      expect(v.code).toBe("blank");
      expect(v.note).toMatch(/every argument arrived BLANK/);
      expect(verdict({ command: "   ", reason: null }).code).toBe("blank");
    });

    test("one real value is enough to be a normal call", () => {
      expect(verdict({ command: "ls -la" })).toBeNull();
      expect(verdict({ command: "", reason: "why I ran it" })).toBeNull();
    });

    test("arrays / primitives are left alone (never tagged)", () => {
      expect(verdict(["a"])).toBeNull();
      expect(verdict("command")).toBeNull();
    });

    test("_isBlank covers null / undefined / whitespace", () => {
      expect(_isBlank(null)).toBe(true);
      expect(_isBlank(undefined)).toBe(true);
      expect(_isBlank("  ")).toBe(true);
      expect(_isBlank("x")).toBe(false);
      expect(_isBlank(0)).toBe(false);
      expect(_isBlank(false)).toBe(false);
    });
  });

  describe("decorateFailure", () => {
    const fleetResult = {
      success: false,
      error:
        'shell_exec: command field is empty. Correct shape: shell_exec { command: "ls -la /path", reason: "why shell", timeout: 120 }.',
    };

    test("the exact fleet row gains the diagnosis and keeps the old text", () => {
      const out = decorateFailure(fleetResult, {});
      expect(out).not.toBe(fleetResult); // copy, never mutate the handler's object
      expect(out.error).toContain("command field is empty"); // P3-16/P0 message survives
      expect(out.error).toContain("CALL SHAPE");
      expect(out.argsSuspect).toBe("empty");
      expect(out.success).toBe(false);
    });

    test("tag is idempotent — decorating twice changes nothing", () => {
      const once = decorateFailure(fleetResult, {});
      expect(decorateFailure(once, {})).toBe(once);
    });

    test("a failure with NO error field still gets a usable reason", () => {
      const out = decorateFailure({ success: false }, {});
      expect(out.error).toMatch(/^⚠️ CALL SHAPE/);
      expect(out.argsSuspect).toBe("empty");
    });

    test("NEGATIVE CONTROL — a real wrong-value failure (P3-16 shape) is untouched", () => {
      const p316 = { success: false, error: "something unrelated broke" };
      const out = decorateFailure(p316, { path: 'find /Users/x/YOY/source -name "f.js"' });
      expect(out).toBe(p316);
      expect(out.argsSuspect).toBeUndefined();
    });

    test("NEGATIVE CONTROL — success and policy blocks are never touched", () => {
      const ok = { success: true, output: "done" };
      expect(decorateFailure(ok, {})).toBe(ok);
      const blocked = { success: false, blocked: true, error: "🔒 denied" };
      expect(decorateFailure(blocked, {})).toBe(blocked);
    });

    test("non-objects pass straight through", () => {
      expect(decorateFailure(null, {})).toBeNull();
      expect(decorateFailure("boom", {})).toBe("boom");
    });
  });

  describe("failure-log row (audit split)", () => {
    let tmp;
    beforeAll(() => {
      const fs = require("fs");
      const os = require("os");
      const path = require("path");
      tmp = fs.mkdtempSync(path.join(os.tmpdir(), "p3-83-"));
      process.env.YOY_DATA_DIR = tmp;
      fs.mkdirSync(path.join(tmp, "system"), { recursive: true });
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

    function lastRow() {
      const fs = require("fs");
      const path = require("path");
      const file = path.join(tmp, "system", "failure-log.jsonl");
      if (!fs.existsSync(file)) return null;
      const lines = fs.readFileSync(file, "utf8").split("\n").filter(Boolean);
      return JSON.parse(lines[lines.length - 1]);
    }

    test("tagged row carries argsSuspect, and the error text is the diagnosed one", () => {
      const res = decorateFailure({ success: false, error: "x" }, {});
      captureFailurePacket("shell_exec", {}, res, 2);
      const row = lastRow();
      expect(row.argsSuspect).toBe("empty");
      expect(row.error).toContain("CALL SHAPE");
    });

    test("an ordinary failure row has no argsSuspect key at all (byte-identical rows)", () => {
      captureFailurePacket("read_file", { path: "/nope" }, { success: false, error: "ENOENT" }, 5);
      const row = lastRow();
      expect("argsSuspect" in row).toBe(false);
    });
  });

  // ── end-to-end: the wiring in tool-executor.executeTool really fires ───────
  describe("end-to-end through executeTool", () => {
    const { ToolExecutor } = require("../../tool-executor.js");
    // lockedMode defaults to ON when security is absent → shell blocked before
    // the dispatch ever sees args, so grant exactly what this path needs.
    const mkEx = () =>
      new ToolExecutor({ loadConfig: () => ({ security: { lockedMode: false, shell: true, fileAccess: true } }) });

    let tmp;
    beforeAll(() => {
      const fs = require("fs");
      const os = require("os");
      const path = require("path");
      tmp = fs.mkdtempSync(path.join(os.tmpdir(), "p3-83-e2e-"));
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

    test("shell_exec {} is diagnosed as a lost call, not a bad command", async () => {
      const r = await mkEx().executeTool("shell_exec", {});
      expect(r.success).toBe(false);
      expect(r.argsSuspect).toBe("empty");
      expect(String(r.error)).toContain("CALL SHAPE");
      // the original guidance must still be there for the model to act on
      expect(String(r.error)).toContain("command field is empty");
    });

    test("NEGATIVE CONTROL — a real command is untouched end-to-end", async () => {
      const r = await mkEx().executeTool("shell_exec", { command: "echo p383-ok" });
      expect(r.success).toBe(true);
      expect(String(r.stdout || "")).toMatch(/p383-ok/);
      expect(r.argsSuspect).toBeUndefined();
    });
  });
});
