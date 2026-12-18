/**
 * p3-201 — bare `kill <pid>` must be judged by its TARGET, not its words.
 *
 * Fleet evidence (2026-11-02): GraceRoy on mini1 restarted at 19:21, 19:51,
 * 20:22, 20:53 and 21:03 with crash reports showing SIGABRT / "abort() called".
 * Her log's last command was `kill 49064 2>&1` — a stale Chrome PID that had
 * been recycled onto her own Electron process. Every existing guard is
 * word-based, so a number was invisible; she killed the app, launchd restarted
 * it 30 s later, she re-ran the same mission, repeat. Zero completed work in a day.
 */
const fs = require("fs");
const path = require("path");
const { classifyPidKill, numericKillTargets } = require("../../runtime/loop-engine/shell-preflight/self-kill");

const SRC = fs.readFileSync(
  path.join(__dirname, "../../tool-handlers/shell-exec-engine-family.js"), // [AME C592] pid-guard consult moved verbatim
  "utf8",
);

const OURS = (pid) => ({ pid, ppid: 1, comm: "/Applications/YOY.app/Contents/MacOS/Electron" });
const CHROME = (pid) => ({ pid, ppid: 1, comm: "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome" });

describe("P3-201 numeric kill targets", () => {
  it("extracts PIDs from every kill shape the fleet actually used", () => {
    expect(numericKillTargets("kill 49064")).toEqual([49064]);
    expect(numericKillTargets("kill -9 1234 5678")).toEqual([1234, 5678]);
    expect(numericKillTargets("kill -TERM 42 2>&1; sleep 3")).toEqual([42]);
    expect(numericKillTargets("echo hi && kill 77")).toEqual([77]);
    // killall/pkill name processes, not PIDs — out of scope here
    expect(numericKillTargets("killall Electron")).toEqual([]);
    expect(numericKillTargets("ls -la")).toEqual([]);
    // a number that is not a kill target must not be extracted
    expect(numericKillTargets("echo 49064")).toEqual([]);
  });

  it("blocks the real GraceRoy command (target resolves to Electron)", () => {
    const v = classifyPidKill("kill 49064 2>&1; sleep 3", { resolve: OURS, selfPid: 999 });
    expect(v.verdict).toBe("block");
    expect(v.pid).toBe(49064);
    expect(v.comm).toMatch(/Electron/);
  });

  it("allows killing a genuine stale Chrome", () => {
    const v = classifyPidKill("kill 49064 2>&1", { resolve: CHROME, selfPid: 999 });
    expect(v.verdict).toBe("allow");
  });

  it("blocks killing its own pid even when ps cannot resolve it", () => {
    const v = classifyPidKill("kill -9 4242", { resolve: () => null, selfPid: 4242 });
    expect(v.verdict).toBe("block");
    expect(v.comm).toBe("this process");
  });

  it("an unresolvable foreign pid stays allowed (no false prison)", () => {
    const v = classifyPidKill("kill 31337", { resolve: () => null, selfPid: 999 });
    expect(v.verdict).toBe("allow");
  });

  it("resolver throwing never blocks a legitimate kill", () => {
    const v = classifyPidKill("kill 31337", {
      resolve: () => {
        throw new Error("ps exploded");
      },
      selfPid: 999,
    });
    expect(v.verdict).toBe("allow");
  });

  it("wiring: shell-run-command consults the pid guard and explains the escape hatch", () => {
    expect(SRC).toContain("classifyPidKill(command)");
    expect(SRC).toContain("that is YOY's own process");
    // the message must teach the safe alternative, not just refuse
    expect(SRC).toMatch(/ps -p <pid> -o comm=/);
  });
});
