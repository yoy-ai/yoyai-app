// [guard-drift re-anchor 2026-12-23 — fix/rootcause-exec-env-1223] src/tool-handlers/shell-exec-engine-family.js touched (exec-env failure classes blocked); no byte/geometry assertion in this file moved — suite re-run green.
/**
 * grace-group-kill — a PROCESS-GROUP kill must never reach the app.
 *
 * Fleet evidence (2026-11-29 04:50Z, GraceRoy on mini1):
 *   her turn hit a 300 s shell timeout, then ran
 *     `kill -TERM -68006 2>/dev/null; kill -TERM 67370 2>/dev/null; sleep 3; …`
 *   The negative operand signals the whole process group. YOY's shell child
 *   shares the app's process group (the exec path never sets `detached`), so the
 *   GPU process died (`GPU process gone (reason=killed, exit=15)`) and the
 *   Electron main followed: job state = exited, last exit code = 143.
 *   launchd restarted her 25 s later — the turn's work was gone.
 *
 * Every existing guard was blind to this shape:
 *   • classifyPidKill / numericKillTargets only read POSITIVE pids
 *     (`(?:\s+\d+)+`), so `-68006` was not a target at all;
 *   • anyElectronKill needs the word "electron" in the command;
 *   • _statements() splits on the unquoted `&` inside `2>&1`, which pushed the
 *     operand into a fragment that is not a kill statement.
 *
 * This suite pins the classifier AND its wiring into the shell guard chain.
 */
const fs = require("fs");
const path = require("path");
const { classifyGroupKill, classifyPidKill } = require("../../runtime/loop-engine/shell-preflight/self-kill");

const SRC = fs.readFileSync(path.join(__dirname, "../../tool-handlers/shell-exec-engine-family.js"), "utf8");

describe("process-group kill guard (grace 2026-11-29)", () => {
  it("blocks the exact command that killed Grace", () => {
    const v = classifyGroupKill("kill -TERM -68006 2>/dev/null; kill -TERM 67370 2>/dev/null; sleep 3");
    expect(v.verdict).toBe("block");
    expect(v.token).toBe("-68006");
  });

  it("blocks every whole-group spelling", () => {
    for (const cmd of [
      "kill 0",
      "kill -- -1",
      "kill -- -68006",
      "kill %1",
      "kill -- -$$",
      "kill -TERM 2>&1 -68006",
      "pkill -g 12345",
      "killall --pgroup 4242",
      "sudo kill -KILL -99001",
    ]) {
      expect([cmd, classifyGroupKill(cmd).verdict]).toEqual([cmd, "block"]);
    }
  });

  it("leaves ordinary single-PID and named kills alone", () => {
    for (const cmd of [
      "kill -TERM 67370",
      "kill -9 1234",
      "kill 49064 2>&1",
      "kill -TERM 42 2>&1; sleep 3",
      "pkill -f 'remote-debugging-port=9242'",
      "ls /tmp",
    ]) {
      expect([cmd, classifyGroupKill(cmd).verdict]).toEqual([cmd, "allow"]);
    }
  });

  it("does not fire on inert text (quoted or mentioned, never executed)", () => {
    expect(classifyGroupKill('echo "kill -TERM -68006"').verdict).toBe("allow");
    expect(classifyGroupKill("grep -n 'kill -TERM -68006' /tmp/x.log").verdict).toBe("allow");
  });

  it("stays compatible with the PID classifier it sits beside", () => {
    // A positive PID still reaches the resolver-based guard, not the group guard.
    const resolved = classifyPidKill("kill -TERM 67370", {
      resolve: () => ({ pid: 67370, ppid: 1, comm: "/Applications/YOY.app/Contents/MacOS/Electron" }),
    });
    expect(resolved.verdict).toBe("block");
    expect(classifyGroupKill("kill -TERM 67370").verdict).toBe("allow");
  });

  it("is wired into the shell guard chain before the resolver guard", () => {
    const guardBody = SRC.slice(SRC.indexOf("function _guardPidKill("), SRC.indexOf("function _guardDiskFormat("));
    expect(guardBody).toContain("classifyGroupKill(command)");
    expect(guardBody.indexOf("classifyGroupKill")).toBeLessThan(guardBody.indexOf("classifyPidKill"));
    expect(SRC).toContain("_guardPidKill(command) ||");
  });
});
