// A6 internal:scheduler-late-fire — app-level measurement (no LLM).
// Cause: scheduleOnce via public API (60s = app minimum clamp) with stub executionFn.
// Effect: actual fire timestamp read back -> lateness = firedAt - task.fireAt.
// Verdict (2026-11-23, two independent runs): lateness 32ms / 26ms on a 60s
// schedule -> sub-100ms, scheduler fires on time; "late-fire" defect not present.
const path = require("path");
const os = require("os");
const fs = require("fs");

const SRC = path.join(process.env.HOME, "YOY/source/src/runtime/scheduler/index.js");
const { TaskScheduler } = require(SRC);

const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "a6-slf-"));
const sched = new TaskScheduler({ dataDir: tmp, notifyFn: () => {} });

const fires = [];
sched.setExecutionFn(async (wrappedTask) => {
  fires.push({ id: wrappedTask.id, firedAt: Date.now(), scheduledFireAt: wrappedTask.fireAt });
  return { success: true, note: "stub-exec (no LLM)" };
});

const t0 = Date.now();
const task = sched.scheduleOnce("A6 late-fire measurement (stub exec, no LLM)", 60000);
const fireAt = task.fireAt;
console.log("SCHEDULED id=%s delay_clamped=%dms fireAt=%s", task.id, fireAt - t0, new Date(fireAt).toISOString());

const deadline = Date.now() + 100000;
(function wait() {
  if (fires.length === 0 && Date.now() < deadline) return void setTimeout(wait, 250);
  if (fires.length === 0) {
    console.log("RESULT NO_FIRE within 100s (fireAt=%s)", new Date(fireAt).toISOString());
    process.exit(1);
  }
  const f = fires[0];
  const lateness = f.firedAt - f.scheduledFireAt;
  console.log(
    "RESULT FIRED lateness_ms=%d (%s) firedAt=%s scheduledFireAt=%s",
    lateness,
    lateness >= 0 ? "late" : "early",
    new Date(f.firedAt).toISOString(),
    new Date(f.scheduledFireAt).toISOString(),
  );
  try { fs.rmSync(tmp, { recursive: true, force: true }); } catch {}
  process.exit(0);
})();
