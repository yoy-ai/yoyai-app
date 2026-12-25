/**
 * restart-no-autoresume — Boss policy 2026-12-21.
 *
 * A restart must NEVER look like an automatic re-run. The crashed turn stays
 * dead until the USER sends a message. This guard pins the three source-level
 * guarantees that make that true, so a future edit cannot quietly restore the
 * old "ask the user whether to re-run" loop (which, in a daily-log notice
 * re-injected every turn, became the assistant re-raising the dead task on
 * its own — effectively an auto-resume the user could never stop).
 */
const fs = require("fs");
const path = require("path");

const REPO = path.resolve(__dirname, "../../..");
const INIT = fs.readFileSync(path.join(REPO, "src/chatroom-init.js"), "utf8");
const TASK_STATE = fs.readFileSync(path.join(REPO, "src/task-state.js"), "utf8");

describe("restart must never auto-resume (Boss policy 2026-12-21)", () => {
  test("the interruption notice forbids re-running and forbids asking unprompted", () => {
    expect(INIT).toContain("**Policy (do NOT auto-run):**");
    expect(INIT).toContain("DO NOT re-run or resume this task, and DO NOT ask the user about it");
    expect(INIT).toContain("only continue if the user explicitly sends a message asking to continue");
  });

  test("the old 'confirm with the user whether to re-run' instruction is gone", () => {
    expect(INIT).not.toContain("confirm with the user whether to re-run");
    expect(INIT).not.toContain("assistant can ask whether to re-run");
  });

  test("the boot warn line says it is NOT re-running and waits for the user", () => {
    expect(INIT).toContain("NOT re-running — waiting for the user to send a message");
    expect(INIT).not.toContain("Ask user whether to re-run");
  });

  test("notice is one-shot per taskId (marker written + duplicate skipped)", () => {
    expect(INIT).toContain("<!-- turn-interrupted:${crashed.taskId} -->");
    expect(INIT).toContain("interruption notice already present for this task — skipped (no duplicate)");
  });

  test("recoverCrashedTurn never replays steps (comment contract intact)", () => {
    expect(TASK_STATE).toContain("The caller decides how to surface it. This NEVER replays steps.");
  });

  test("no auto-resume / auto-rerun helper exists in chatroom-init", () => {
    expect(INIT).not.toMatch(/autoResume\s*\(/);
    expect(INIT).not.toMatch(/autoContinue\s*\(/);
    expect(INIT).not.toMatch(/replayTurn\s*\(/);
  });
});
