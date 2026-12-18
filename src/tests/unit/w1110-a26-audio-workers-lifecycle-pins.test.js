/**
 * AME W1110-A26 — lifecycle pins for src/main/audio-workers.js
 *
 * Source-level pins (deterministic, no Electron/Python). Every pin below maps to
 * a defect that was real at base ec5de5b92:
 *   P1 both workers attached listeners and NOTHING removed them (9 registrations,
 *      0 removals) — each respawn stacked a fresh closure set on the previous child.
 *   P2 the init-failure branches did `_pyW = null` / `_kokoroWorker = null` only:
 *      the loaded Python process kept running and the next call spawned a SECOND
 *      worker on top of it (unreachable orphan holding the model in RAM).
 *   P3 the exit path swept pending but left the queue to be replayed into the
 *      next worker with stale ids whose resolvers no longer existed.
 *   P4 an in-flight 30s synthesis timer pinned the event loop (no unref).
 *   P5 Kokoro registered 'error' TWICE (one logged only, one nulled the worker
 *      without draining pending); neither was ever removed.
 *   P6 the stdout handlers dereferenced the mutable _pyW/_kokoroWorker, so a late
 *      line after teardown threw an uncaught TypeError inside the main process.
 *   P7 shutdown escalated with `!proc.killed` — .killed is already true right
 *      after SIGTERM, so SIGKILL never fired and the 2s timer was not unref'd.
 */
const fs = require("node:fs");
const path = require("node:path");

const SRC = path.join(__dirname, "..", "..", "main", "audio-workers.js");
const src = fs.readFileSync(SRC, "utf8");

const count = (needle) => src.split(needle).length - 1;

describe("W1110-A26 — audio-workers PyWorker/Kokoro lifecycle", () => {
  it("P1: every child listener is a named handle stored in a wiring record", () => {
    expect(src).toContain("_pyWWiring = { child, onError, onStdout, onStderr, onExit }");
    expect(src).toContain("_kokoroWiring = { child, onError, onStdout, onStderr, onClose }");
    // detached by name, not by removeAllListeners (which would nuke foreign listeners)
    expect(count("removeListener(")).toBeGreaterThanOrEqual(8);
    expect(src).not.toContain("removeAllListeners");
  });

  it("P2: init-failure tears the worker down instead of dropping the reference", () => {
    expect(src).toContain('_teardownPyWorker(msg.error || "init_failed")');
    expect(src).toContain('_teardownKokoroWorker(msg.error || "init_failed")');
    // the only remaining bare nulling is inside the teardown helpers themselves
    const bareNullLines = src.split("\n").filter((l) => /^\s*(_pyW|_kokoroWorker) = null;$/.test(l));
    expect(bareNullLines.length).toBe(2); // exactly one per teardown helper
  });

  it("P3: teardown settles pending ONCE and empties the replay queue", () => {
    expect(src).toContain("_pyWQueue.length = 0;");
    expect(src).toContain("_kokoroQueue.length = 0;");
    expect(src).toContain("if (!wired && !current) return null;"); // idempotent re-entry
    expect(src).toContain('_teardownPyWorker("worker_exited", { kill: false })');
    expect(src).toContain('_teardownKokoroWorker("worker_exited", { kill: false })');
  });

  it("P4: request timers and restart backoff are unref'd", () => {
    expect(src).toContain("if (timer.unref) timer.unref();");
    expect(src).toContain("if (_kokoroRestartTimer?.unref) _kokoroRestartTimer.unref();");
    expect(src).toContain("if (_kokoroStableTimer?.unref) _kokoroStableTimer.unref();");
  });

  it("P5: Kokoro registers 'error' exactly once for the child", () => {
    expect(count('console.error("[Kokoro worker] spawn error:"')).toBe(1);
    expect(count('console.error("[Kokoro] spawn error:"')).toBe(0);
    expect(count('child.on("error", onError)')).toBe(2); // one per worker, no dupes
  });

  it("P6: stdin writes go through the guarded writer, never through a mutable var", () => {
    expect(count(".stdin.write(")).toBe(1); // only inside _writeChild
    expect(src).toContain("function _writeChild(child, line) {");
    expect(src).toContain("_writeChild(child, JSON.stringify(r)");
    expect(src).not.toContain("_pyW.stdin.write(");
    expect(src).not.toContain("_kokoroWorker.stdin.write(");
  });

  it("P7: shutdown escalates on exitCode (not .killed) and drops the restart timer", () => {
    expect(src).toContain("proc.exitCode === null && !proc.killed");
    expect(src).toContain("if (_kokoroRestartTimer) {");
    expect(src).toContain('_teardownKokoroWorker("app_quit", { kill: false })');
    expect(src).toContain('_teardownPyWorker("app_quit", { kill: false })');
  });
});
