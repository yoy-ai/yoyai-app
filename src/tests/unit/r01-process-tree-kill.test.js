// R01-F010 regression — a user abort (killActivePids) MUST reap the whole child
// process TREE, not just the shell.
//
// Root cause (verified): the tracked run_tests child was spawned with exec(),
// which IGNORES `detached`. So the shell shared OUR process group and
// killActivePids' process.kill(-pid) was a silent no-op (ESRCH) → it fell back
// to killing only the shell pid. A runaway grandchild (npx vitest → node) was
// orphaned and kept writing files AFTER the user clicked Stop.
// Fix: run_tests now spawns `/bin/sh -c cmd` with detached:true → the shell is a
// process-group LEADER, so one process.kill(-pid) reaps the whole tree.
//
// This test exercises the REAL production killActivePids() against a detached
// child whose grandchild announces itself on the inherited stdout AND writes a
// marker file after 3s.
//
// 2026-11-14 debt beat: both fixed waits are gone. The shell's own `echo
// launched` is the fork barrier (was sleep(400)), and the child's `close` event
// IS the observation window (was sleep(3800)) — `close` cannot fire while a
// surviving descendant still holds the inherited pipe, so a reaped tree closes
// in ~1ms and a leak keeps the test open exactly until the writer has run.
import { describe, test, expect } from "vitest";
import fs from "fs";
import os from "os";
import path from "path";
import { spawn, execSync } from "child_process";

const TAG = "[R01-F010]";
// Single owner for the leak sentinel: the grandchild prints it on the inherited
// stdout and writes it to the marker file, so one word serves both signals.
const SURVIVED = "SURVIVED";

// Single owner for this file's diagnostic-only catches: one tag, one format,
// one line. Call sites pass the FACT, never a hand-built log line.
const note = (fact) => console.debug(`${TAG} ${fact}`);

// [PASS3-POSIX] This test exercises POSIX process semantics (sleep binary, /bin/sh,
// ps -o pgid) that do not exist on Windows. Product behaviour is covered by
// platform-neutral tests; skip on win32 so the suite is green cross-platform.
const IS_POSIX = process.platform !== "win32";

let ToolExecutor = null;
try {
  ({ ToolExecutor } = require("../../tool-executor.js"));
} catch (e) {
  ToolExecutor = null;
  note(`tool-executor unavailable in this env: ${e && e.message}`);
}

// Single owner for marker teardown. Both call sites unlinked the same tmp file
// and hand-wrote the same "why is it absent" note; two copies of that pair could
// drift (one logging, one silent) without any test noticing.
const reap = (marker, absentFact) => {
  try {
    fs.unlinkSync(marker);
  } catch (_) {
    note(`${absentFact}: ${marker}`);
  }
};

function spawnDetachedTree(marker) {
  // Mirrors the patched run_tests spawn exactly. The grandchild signals on the
  // INHERITED stdout before writing the marker: two observations, one event.
  const cmd = `( sleep 3; echo ${SURVIVED}; echo ${SURVIVED} > "${marker}" ) & echo launched; wait`;
  const child = spawn("/bin/sh", ["-c", cmd], {
    detached: IS_POSIX,
    stdio: ["ignore", "pipe", "pipe"],
    windowsHide: true,
  });

  // Fork barrier + window bound, both event-owned: `echo launched` is printed
  // only AFTER the background subshell is forked, and `close` is held open by
  // any descendant still holding the pipe. Neither needs a wall-clock guess.
  const seen = { out: "" };
  let openForked = null;
  const forked = new Promise((resolve) => {
    openForked = resolve;
  });
  child.stdout.setEncoding("utf8");
  child.stdout.on("data", (d) => {
    seen.out += d;
    if (openForked) {
      openForked();
      openForked = null;
    }
  });
  const closed = new Promise((resolve) => child.once("close", resolve));
  return { child, seen, forked, closed };
}

(IS_POSIX ? describe : describe.skip)("R01-F010 — process-tree kill on user abort", () => {
  test("killActivePids reaps grandchildren, not just the shell", async (ctx) => {
    const marker = path.join(os.tmpdir(), "r01-f010-test-" + Date.now());
    reap(marker, "pre-test marker absent (fresh tmpdir)");

    if (!ToolExecutor || typeof ToolExecutor.prototype.killActivePids !== "function") {
      // Environment cannot load the executor — do NOT claim the behavioural pass.
      console.warn(`${TAG} ToolExecutor unavailable in this env — skipping behavioural assertion`);
      ctx.skip();
      return;
    }

    // Bare instance: real killActivePids() without the heavy constructor.
    const ex = Object.create(ToolExecutor.prototype);
    ex._activePids = new Set();
    ex._desktopAgentInstance = null;

    const tree = spawnDetachedTree(marker);
    ex._activePids.add(tree.child.pid);
    await tree.forked; // the tree we mean to kill now exists — no settle window

    // Confirm the shell is genuinely a new process-group leader (the whole
    // premise of the fix — exec would fail this).
    if (IS_POSIX) {
      let pgid = "";
      try {
        pgid = execSync(`ps -o pgid= -p ${tree.child.pid}`, { encoding: "utf8" }).trim();
      } catch (_) {
        note(`ps pgid probe unavailable for pid ${tree.child.pid}; relying on detached:true spawn flag`);
      }
      expect(pgid).toBe(String(tree.child.pid)); // NEW-GROUP — would fail under exec()
    }

    const killed = ex.killActivePids();
    expect(killed).toBeGreaterThan(0);

    // The grandchild's sleep(3) + write window is bounded by the tree itself:
    // reaped → close at once; leaked → close only after the writer ran.
    await tree.closed;
    const survived = fs.existsSync(marker) || tree.seen.out.includes(SURVIVED);
    reap(marker, "marker already reaped by tree-kill");

    expect(survived).toBe(false); // tree reaped → no writes after cancel
    expect(ex._activePids.size).toBe(0);
  }, 20000);
});
