/**
 * [P3-115 2026-10-30 fleet audit] Two ways a failure told the model a story that
 * was not true, both on the same call.
 *
 * 1) FALSE "LOST CALL". 16 tools declare `required: []` (get_windows,
 *    web_get_text, take_screenshot, perceive, a11y_snapshot, clipboard_read …).
 *    For those `{}` is the WHOLE call, yet P3-83 appended "the arguments arrived
 *    EMPTY — nothing ran and nothing was read … re-issue it" to every empty-arg
 *    failure. Fleet: 29 such rows across 3 machines (2026-10-17 → 10-30), e.g.
 *    get_windows {} elapsedMs 5010 — it ran for five seconds and the note said
 *    nothing ran. web_get_text {} rows (21) lost their real reason ("Browser
 *    JavaScript control is OFF") under the same note.
 * 2) NO CAUSE. A killed osascript prints nothing, so cleanOsaError's "last line"
 *    was the bare `Command failed: osascript -e tell application "System
 *    Events"…` echo. GraceRoy re-sent the identical get_windows 13 s later
 *    (5010 ms → 5007 ms) because the text never said "timeout".
 *
 * Pinned here:
 *  1. zero-required tools are never told their args went missing — byte-identical
 *     results, no argsSuspect tag
 *  2. tools that DO need args keep the P3-83 diagnosis (regression)
 *  3. an unknown catalogue keeps legacy behaviour (never a silent pass)
 *  4. a killed osascript with empty stderr is reported as a TIMEOUT with the
 *     advertised seconds and a "do not re-send" instruction
 *  5. stderr still wins when there is one (no timeout claim over a real refusal)
 */
const { decorateFailure, _requiredCount } = require("../../runtime/empty-args.js");
const { cleanOsaError } = require("../../tools/window-match.js");

describe("P3-115 — an empty call is only 'lost' when the tool needs arguments", () => {
  describe("schema lookup", () => {
    test("zero-required tools are known to take no arguments", () => {
      for (const t of ["get_windows", "web_get_text", "take_screenshot", "perceive", "a11y_snapshot"]) {
        expect(_requiredCount(t)).toBe(0);
      }
    });

    test("tools that need arguments report at least one", () => {
      expect(_requiredCount("shell_exec")).toBeGreaterThan(0);
      expect(_requiredCount("read_file")).toBeGreaterThan(0);
    });

    test("an unknown name is null, not 0 — unknown must not become 'needs nothing'", () => {
      expect(_requiredCount("no_such_tool_p3115")).toBeNull();
    });
  });

  describe("decorateFailure", () => {
    const getsWindows = {
      success: false,
      error:
        'Command failed: osascript -e tell application "System Events" to get name of every process whose background only is false',
    };

    test("the fleet shape: get_windows {} keeps its own error, untouched", () => {
      const out = decorateFailure(getsWindows, {}, "get_windows");
      expect(out).toBe(getsWindows); // same object — no copy, no tag, no note
      expect(out.error).not.toContain("CALL SHAPE");
      expect(out.argsSuspect).toBeUndefined();
    });

    test("every zero-required tool is left alone", () => {
      for (const t of ["web_get_text", "take_screenshot", "clipboard_read", "a11y_snapshot"]) {
        const r = { success: false, error: "real reason from the tool" };
        expect(decorateFailure(r, {}, t)).toBe(r);
      }
    });

    test("REGRESSION — a tool that needs args still gets the P3-83 note", () => {
      const r = { success: false, error: "shell_exec: command field is empty." };
      const out = decorateFailure(r, {}, "shell_exec");
      expect(out).not.toBe(r);
      expect(out.error).toContain("CALL SHAPE");
      expect(out.argsSuspect).toBe("empty");
    });

    test("legacy callers (no toolName) behave exactly as before", () => {
      const out = decorateFailure(getsWindows, {});
      expect(out.error).toContain("CALL SHAPE");
      expect(out.argsSuspect).toBe("empty");
    });

    test("an unknown tool name keeps legacy behaviour (fail loud, never silent)", () => {
      const out = decorateFailure({ success: false, error: "x" }, {}, "no_such_tool_p3115");
      expect(out.argsSuspect).toBe("empty");
    });

    test("NEGATIVE CONTROL — wrong-value and success paths are still untouched", () => {
      const wrong = { success: false, error: "boom" };
      expect(decorateFailure(wrong, { command: "ls -la" }, "shell_exec")).toBe(wrong);
      const ok = { success: true, output: "done" };
      expect(decorateFailure(ok, {}, "shell_exec")).toBe(ok);
      const blocked = { success: false, blocked: true, error: "🔒 denied" };
      expect(decorateFailure(blocked, {}, "shell_exec")).toBe(blocked);
    });
  });

  // ── the wiring: executeTool must pass the tool name through ────────────────
  describe("end-to-end through executeTool", () => {
    const { ToolExecutor } = require("../../tool-executor.js");
    const mkEx = () =>
      new ToolExecutor({ loadConfig: () => ({ security: { lockedMode: false, shell: true, fileAccess: true } }) });

    let tmp;
    beforeAll(() => {
      const fs = require("fs");
      const os = require("os");
      const path = require("path");
      tmp = fs.mkdtempSync(path.join(os.tmpdir(), "p3-115-e2e-"));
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

    test("a failing zero-arg tool is not told its arguments were lost", async () => {
      const ex = mkEx();
      ex._executeToolCore = async () => ({
        success: false,
        error: 'Command failed: osascript -e tell application "System Events" to get name of every process',
      });
      const r = await ex.executeTool("get_windows", {});
      expect(r.success).toBe(false);
      expect(String(r.error)).not.toContain("CALL SHAPE");
      expect(r.argsSuspect).toBeUndefined();
    });

    test("a failing argument-needing tool still gets the diagnosis", async () => {
      const ex = mkEx();
      ex._executeToolCore = async () => ({ success: false, error: "shell_exec: command field is empty." });
      const r = await ex.executeTool("shell_exec", {});
      expect(r.argsSuspect).toBe("empty");
      expect(String(r.error)).toContain("CALL SHAPE");
    });
  });
});

describe("P3-115 — a killed osascript is a TIMEOUT, not silence", () => {
  // Measured on this Mac: execFile("osascript", ["-e","delay 3"], {timeout:1000})
  const killedErr = {
    message: "Command failed: osascript -e delay 3\n",
    killed: true,
    signal: "SIGTERM",
    code: null,
  };

  test("the fleet row's exact shape now names the timeout and the seconds", () => {
    const text = cleanOsaError(killedErr, "", { timeoutMs: 5000 });
    expect(text).toMatch(/TIMEOUT/);
    expect(text).toMatch(/within 5s/);
    expect(text).toMatch(/not a refusal/i);
    // it must stop the re-send reflex that cost 5 s twice in the fleet
    expect(text).toMatch(/re-sending the same call burns another 5s/);
    expect(text).not.toMatch(/^Command failed: osascript/);
  });

  test("the advertised timeout is the one reported (snapshot uses 6 s)", () => {
    expect(cleanOsaError(killedErr, "", { timeoutMs: 6000 })).toMatch(/within 6s/);
  });

  test("ETIMEDOUT counts as killed too", () => {
    expect(cleanOsaError({ message: "x", code: "ETIMEDOUT" }, "", { timeoutMs: 5000 })).toMatch(/TIMEOUT/);
  });

  test("REGRESSION — a real refusal still surfaces the AppleScript line, not a timeout claim", () => {
    const refusal = {
      message:
        "Command failed: osascript -e bogus\n36:44: execution error: The variable bogus is not defined. (-2753)\n",
    };
    const text = cleanOsaError(refusal, "36:44: execution error: The variable bogus is not defined. (-2753)\n");
    expect(text).toBe("36:44: execution error: The variable bogus is not defined. (-2753)");
    expect(text).not.toMatch(/TIMEOUT/);
  });

  test("stderr wins even when the child was also killed (no invented timeout)", () => {
    const text = cleanOsaError(
      killedErr,
      "execution error: Not authorized to send Apple events to System Events. (-1743)",
      {
        timeoutMs: 5000,
      },
    );
    expect(text).toMatch(/-1743/);
    expect(text).not.toMatch(/TIMEOUT/);
  });

  test("no cause available at all still yields a usable string (never empty)", () => {
    expect(cleanOsaError({}, "")).toBe("osascript failed");
    expect(typeof cleanOsaError(undefined, undefined)).toBe("string");
  });

  test("WIRING — the get_windows fallback passes stderr + its 5 s budget", () => {
    const src = require("fs").readFileSync(
      require("path").join(__dirname, "..", "..", "tool-handlers", "desktop-tools.js"),
      "utf8",
    );
    // the pre-P3-115 shape dropped stderr and answered with the bare echo
    expect(src).not.toMatch(
      /\(err, stdout\) => \{\s*if \(err\) \{\s*resolve\(\{ success: false, error: err\.message \}\)/,
    );
    expect(src).toContain("windowMatch.cleanOsaError(err, stderr, { timeoutMs: 5000 })");
    expect(src).toContain("windowMatch.cleanOsaError(err, stderr, { timeoutMs: 6000 })");
  });
});
