/**
 * [P3-136 2026-10-31 fleet audit] The master abort gate blamed the user for
 * aborts the runtime performed itself.
 *
 * Live evidence (5 agents × 200-row failure-logs, pulled 2026-10-31):
 *   Brian 56 / DavidParker 32 / GraceRoy 40 / HugoDay 20  = 148 of ~800 rows
 *   read the same string: "Task stopped by user."
 * Joining those rows against main.log by timestamp, most have NO abort line
 * within two minutes — and every real abort path in the SDK logs one
 * ("🛑 Abort triggered: user-stop", "🛑 Scoped abort (_home): smart-merge",
 * "Stream idle timeout", watchdog stall). E.g. Brian 2026-10-31T03:15:24.979Z
 * shell_exec: nearest abort log is days earlier.
 *
 * WHY IT MATTERS:
 *  1. The gate discarded `AbortSignal.reason`, which agent.js already fills in
 *     (`_taskAbort.abort("stream_idle_timeout")`, `... ("no_progress_watchdog")`).
 *     So a watchdog stall was reported to the MODEL as "the user stopped you".
 *     The model then tells the Boss "you stopped me" about something nobody did.
 *  2. The gate logged at `debug`, which production agents do not write — the
 *     abort source was untraceable in main.log, which is why these 148 rows sat
 *     unattributed in the fleet audit.
 *  3. Failure-log analytics counted runtime give-ups as human stops (30% of
 *     GraceRoy's failure rows), hiding real stalls behind "the user did it".
 *
 * Behaviour locks:
 *  1. runtime-initiated aborts (idle timeout / no-progress watchdog / task
 *     timeout) never claim the user did it, and name the reason
 *  2. genuine user aborts (user-stop, smart-merge, user-preempt, unknown,
 *     legacy _missionKilled) keep the byte-identical legacy string — relay
 *     suppression, retry guards and existing pins depend on it
 *  3. the gate still blocks: no tool runs, no side effect
 *  4. the gate is traceable at WARN level with the reason
 */
const fs = require("fs");
const os = require("os");
const path = require("path");

const ROOT = path.resolve(__dirname, "../../..");
const { ToolExecutor } = require(path.join(ROOT, "src/tool-executor"));
const { classifyAbortForGate } = require(path.join(ROOT, "src/runtime/sdk/abort-gate"));

const LEGACY = "Task stopped by user.";

function ex() {
  const e = new ToolExecutor();
  return e;
}

function abortWith(reason) {
  const ctrl = new AbortController();
  if (reason === undefined) ctrl.abort();
  else ctrl.abort(reason);
  return ctrl;
}

describe("P3-136 — the abort gate says who aborted", () => {
  test("replayed fleet row: no-progress watchdog is not a user stop", async () => {
    const e = ex();
    e.setAbortSignal(abortWith("no_progress_watchdog").signal);
    const r = await e._executeToolCore("read_file", { path: "/tmp/whatever.txt" });
    expect(r.success).toBe(false);
    expect(r.aborted).toBe(true);
    expect(r.abortReason).toBe("no_progress_watchdog");
    expect(r.error).not.toBe(LEGACY);
    expect(r.error).toMatch(/aborted by the runtime/);
    expect(r.error).toMatch(/no_progress_watchdog/);
    expect(r.error).toMatch(/user did not stop/);
  });

  test("replayed fleet row: stream idle timeout is not a user stop", async () => {
    const e = ex();
    e.setAbortSignal(abortWith("stream_idle_timeout").signal);
    const r = await e._executeToolCore("shell_exec", { command: "echo hi" });
    expect(r.success).toBe(false);
    expect(r.abortReason).toBe("stream_idle_timeout");
    expect(r.error).toMatch(/stream_idle_timeout/);
    expect(r.error).not.toMatch(/Task stopped by user/);
  });

  test("genuine user stop keeps the byte-identical legacy string", async () => {
    const e = ex();
    e.setAbortSignal(abortWith("user-stop").signal);
    const r = await e._executeToolCore("read_file", { path: "/tmp/x" });
    expect(r.error).toBe(LEGACY);
    expect(r.abortReason).toBe("user_stop");
  });

  test("smart-merge and user-preempt keep the legacy string (relay relies on it)", async () => {
    for (const reason of ["smart-merge", "user-preempt", "autoloop-abort"]) {
      const e = ex();
      e.setAbortSignal(abortWith(reason).signal);
      const r = await e._executeToolCore("read_file", { path: "/tmp/x" });
      expect(r.error).toBe(LEGACY);
    }
  });

  test("a bare abort() with no reason stays legacy, tagged unknown", async () => {
    const e = ex();
    e.setAbortSignal(abortWith(undefined).signal);
    const r = await e._executeToolCore("read_file", { path: "/tmp/x" });
    expect(r.error).toBe(LEGACY);
    expect(r.abortReason).toBe("unknown");
  });

  test("legacy _missionKilled flag stays a user stop", async () => {
    const e = ex();
    e._missionKilled = true;
    const r = await e._executeToolCore("read_file", { path: "/tmp/x" });
    expect(r.error).toBe(LEGACY);
    expect(r.abortReason).toBe("mission_killed");
  });

  test("the gate still blocks — an aborted tool produces no side effect", async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), "p3136-"));
    const target = path.join(dir, "should-not-exist.txt");
    try {
      const e = ex();
      e.setAbortSignal(abortWith("no_progress_watchdog").signal);
      const r = await e._executeToolCore("shell_exec", { command: `touch ${target}` });
      expect(r.success).toBe(false);
      expect(fs.existsSync(target)).toBe(false);
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  });

  test("the gate is traceable at WARN with the reason", async () => {
    const logger = require(path.join(ROOT, "src/runtime/logger"));
    const seen = [];
    const orig = logger.warn;
    logger.warn = (msg) => seen.push(String(msg));
    try {
      const e = ex();
      e.setAbortSignal(abortWith("stream_idle_timeout").signal);
      await e._executeToolCore("read_file", { path: "/tmp/x" });
    } finally {
      logger.warn = orig;
    }
    expect(seen.join("\n")).toMatch(/ABORT GATE: read_file blocked/);
    expect(seen.join("\n")).toMatch(/stream_idle_timeout/);
  });

  test("classifier table", () => {
    expect(classifyAbortForGate("no_progress_watchdog")).toMatchObject({
      userInitiated: false,
      reason: "no_progress_watchdog",
    });
    expect(classifyAbortForGate("stream_idle_timeout")).toMatchObject({ userInitiated: false });
    expect(classifyAbortForGate("task_timeout")).toMatchObject({ userInitiated: false });
    expect(classifyAbortForGate("user-stop")).toMatchObject({ userInitiated: true, error: LEGACY });
    expect(classifyAbortForGate(undefined)).toMatchObject({ userInitiated: true, reason: "unknown" });
    expect(classifyAbortForGate(null, true)).toMatchObject({ userInitiated: true });
    // an Error reason is read through .message, not stringified to "[object Object]"
    expect(classifyAbortForGate(new Error("stream_idle_timeout")).reason).toBe("stream_idle_timeout");
  });
});
