/**
 * R21 — install-update busy guard contract
 *
 * 弱炸彈修復：install-update IPC 之前零忙碌守衛 — 任務行緊嗰陣撳「安裝更新」
 * 即刻 quitAndInstall() 殺 app 殺 task。auto-restart 有三重忙碌探測，呢度冇。
 *
 * 契約：
 * 1. install-update handler 必須有 busy guard（_isTaskBusy）
 * 2. busy 時 return success:false + reason:"busy" — 唔准 quitAndInstall
 * 3. 探測用同 auto-restart 一致嘅 global markers（__YOY_NOTE_ACTIVITY_AT /
 *    __YOY_DESKTOP_AGENT / __YOY_TASK_TRACKER）
    expect(src).toContain("unknown state");
 * 5. autoInstallOnAppQuit 保持 true（收工自動裝 — 冇 busy 風險）
 */

const fs = require("fs");
const path = require("path");

const SRC = path.join(__dirname, "../../ipc/update-handlers.js");
const MAIN = path.join(__dirname, "../../main.js");

function read(p) {
  return fs.readFileSync(p, "utf8");
}

describe("R21 install-update busy guard", () => {
  let src, main;

  beforeAll(() => {
    src = read(SRC);
    main = read(MAIN);
  });

  test("GUARD-1: install-update handler has busy guard before quitAndInstall", () => {
    expect(src).toContain("_isTaskBusy()");
    // guard must run BEFORE quitAndInstall in the handler body
    const guardPos = src.indexOf("_isTaskBusy()");
    const quitPos = src.indexOf("autoUpdater.quitAndInstall()");
    expect(guardPos).toBeGreaterThan(-1);
    expect(quitPos).toBeGreaterThan(guardPos);
  });

  test("GUARD-2: busy path returns structured refusal (no quit)", () => {
    expect(src).toContain('reason: "busy"');
    expect(src).toContain("A task is running");
  });

  test("GUARD-3: probes mirror auto-restart global markers", () => {
    expect(src).toContain("__YOY_NOTE_ACTIVITY_AT");
    expect(src).toContain("__YOY_DESKTOP_AGENT");
    expect(src).toContain("__YOY_TASK_TRACKER");
  });

  test("GUARD-4: unknown state treated as busy (safe default)", () => {
    // catch → return true
    expect(src).toMatch(/catch \(_e\) \{\s*\n\s*return true; \/\/ unknown state/);
  });

  test("GUARD-5: autoInstallOnAppQuit still true (auto-install on clean quit)", () => {
    // AME C175 re-pin: auto-update staggered config extracted to src/main/whenready-autoupdate.js
    const autoupd = read(path.join(__dirname, "../../main/whenready-autoupdate.js"));
    expect(autoupd).toContain("autoInstallOnAppQuit = true");
  });

  test("GUARD-6: download/update check handlers unchanged (no guard on non-destructive ops)", () => {
    // checking + downloading are safe while busy — only INSTALL is destructive
    expect(src).toContain('"download-update"');
    expect(src).toContain('"check-for-updates"');
  });
});
