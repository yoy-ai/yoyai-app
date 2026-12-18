const fs = require("fs");
const { getPath } = require("../../runtime/paths"); // canonical path map
const path = require("path");
const { writeFileAtomicSync } = require("../../runtime/util/atomic-write"); // single owner: temp name + rename + self-cleanup

// Bounded swallow-log (debt beat 2026-11-14): the cleanup catch below was
// `catch (_) {}` — failures vanished without trace. Log the first N, then stay
// quiet so a pathological loop cannot flood stderr. No behaviour change: the
// suppression itself is intentional best-effort cleanup; only visibility added.
const SWALLOW_LOG_MAX = 5;
let _swallowLogged = 0;
function logSwallow(site, err) {
  if (_swallowLogged >= SWALLOW_LOG_MAX) return;
  _swallowLogged += 1;
  console.error(`[TaskStore] ${site}: suppressed: ${err && err.message}`);
}

class TaskStore {
  constructor(options = {}) {
    this.dataDir = options.dataDir || ".";
    this.tasksDir = path.join(getPath("tasks", this.dataDir), "active");
    fs.mkdirSync(this.tasksDir, { recursive: true });
  }

  save(task) {
    const filePath = path.join(this.tasksDir, `${task.id}.json`);
    // AME v3 (2026-10-29): was a direct writeFileSync onto the live path. A crash
    // mid-write left a torn file, which get() then quarantined -> the task vanished
    // with only a console line. The unique temp name, the mkdir, the rename and the
    // temp self-cleanup are now owned by atomic-write: this was the last hand-rolled
    // copy of that mechanism outside the owner (debt beat 2026-11-16 19:15).
    writeFileAtomicSync(filePath, JSON.stringify(task, null, 2));
    return filePath;
  }

  get(taskId) {
    const filePath = path.join(this.tasksDir, `${taskId}.json`);
    if (!fs.existsSync(filePath)) return null;
    try {
      return JSON.parse(fs.readFileSync(filePath, "utf8"));
    } catch (e) {
      // Corrupt task file: quarantine instead of crashing every list/scan
      try {
        fs.renameSync(filePath, filePath + ".corrupt");
      } catch (qErr) {
        logSwallow("get: quarantine rename", qErr);
      }
      console.error("[TaskStore] Corrupt task file quarantined: " + taskId + " (" + e.message + ")");
      return null;
    }
  }
}

module.exports = { TaskStore };
