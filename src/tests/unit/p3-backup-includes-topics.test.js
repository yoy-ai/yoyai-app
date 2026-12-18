/**
 * p3-backup-includes-topics.test.js
 *
 * FOUND BY THE 2026-12-07 TRIAGE (ledger internal/backup-what-is-actually-included was FAIL since 11-21,
 * re-confirmed in code today): create-backup copied config, memory, dci-memory, daily-logs, dci-corpus and
 * (optionally) works — and NOT topics/ (every conversation) nor profile/tasks/ (scheduled tasks). A user
 * could "back up", restore later, and lose every chat while the UI called it a backup.
 *
 * CONTRACT PINNED HERE
 *   1. the export COPIES topics/ and tasks/ into the backup folder
 *   2. the restore NEVER overwrites a live topics/ — it writes topics-restored-<ts>/ and reports where
 *   3. tasks are restored only when absent (additive-safe)
 *   4. the restore result tells the user where the conversations landed
 */
import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";

const FILE = path.resolve(__dirname, "../../ipc/backup-handlers.js");
const src = fs.readFileSync(FILE, "utf8");

/** The create-backup handler body: from the "create-backup" registration to the next ipcMain.handle. */
function between(startMarker, endMarker) {
  const a = src.indexOf(startMarker);
  expect(a).toBeGreaterThan(-1);
  const b = src.indexOf(endMarker, a + 1);
  expect(b).toBeGreaterThan(a);
  return src.slice(a, b);
}

describe("backup includes what the user thinks it includes", () => {
  const create = between('ipcMain.handle("create-backup"', 'ipcMain.handle("restore-backup"');
  const restore = between('ipcMain.handle("restore-backup"', "// ── Get backup status");

  it("1. the export copies topics/ and tasks/ into the backup folder", () => {
    expect(create).toContain('getPath("topics"');
    expect(create).toContain('_copyDirRecursive(topicsDir, path.join(backupFolder, "topics"))');
    expect(create).toContain('getPath("tasks"');
    expect(create).toContain('_copyDirRecursive(tasksDir, path.join(backupFolder, "tasks"))');
  });

  it("2. the restore never overwrites a live topics/ — it writes topics-restored-<ts>/ and says so", () => {
    expect(restore).toContain("topics-restored-");
    // the guard reads the live dir before choosing the destination
    expect(restore).toMatch(/hasLive/);
    // and an unguarded overwrite does not exist
    expect(restore).not.toContain("_copyDirRecursive(topicsBackup, topicsDest);");
    expect(restore).toContain("restoredTopicsTo");
  });

  it("3. tasks are restored only when the target does not exist", () => {
    expect(restore).toMatch(/boundary\.exists\(tasksDest\)/);
  });

  it("4. the result tells the user where the conversations landed", () => {
    expect(restore).toContain("restoredTopicsTo: topicsRestoredTo");
  });
});
