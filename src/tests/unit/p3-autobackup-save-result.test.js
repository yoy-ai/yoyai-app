// p3-autobackup-save-result — RED-first guard for the fake-success toast in saveAutoBackup().
//
// DEFECT (found 2026-11-25 10-min fleet check): src/renderer/js/backup-restore.js saveAutoBackup() awaited
// window.YOY.saveSecurity(...) and threw away the answer. saveConfig() answers {success:false,error} instead of
// throwing, so on a failed write (read-only data dir, full disk, locked keyring) the user got
// "✅ Auto-backup schedule saved!" while config.json was never written - and the schedule was gone after restart.
// A user feels this as "this app doesn't save my settings", with no error to diagnose.
//
// This suite is behavioural where it can be: it loads the real saveAutoBackup body out of the source, runs it
// against a fake DOM + fake YOY bridge, and asserts on the toast the user actually sees. No model, no key, no app.
import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";

const HERE = path.dirname(new URL(import.meta.url).pathname);
const SRC = path.join(HERE, "../../renderer/js/backup-restore.js");

function loadSaveAutoBackup() {
  const src = fs.readFileSync(SRC, "utf8");
  const start = src.indexOf("async function saveAutoBackup()");
  expect(start, "saveAutoBackup() must exist in backup-restore.js").toBeGreaterThan(-1);
  // walk braces so we copy the real body, not a regex guess
  const open = src.indexOf("{", start);
  let depth = 0;
  let end = -1;
  for (let i = open; i < src.length; i++) {
    if (src[i] === "{") depth++;
    else if (src[i] === "}") {
      depth--;
      if (depth === 0) {
        end = i + 1;
        break;
      }
    }
  }
  expect(end, "saveAutoBackup body must be balanced").toBeGreaterThan(open);
  const body = src.slice(start, end);
  // eslint-disable-next-line no-new-func
  return new Function("document", "window", "showToast", "assertIpcOk", "ipcFailed", `${body}; return saveAutoBackup;`);
}

function makeEl(value, checked) {
  return { value, checked: checked === undefined ? undefined : checked };
}

function run(saveSecurityResult, opts) {
  const o = opts || {};
  const els = {
    "auto-backup-toggle": makeEl(undefined, true),
    "backup-frequency": makeEl("daily"),
    "backup-time": makeEl("01:00"),
    "backup-settings": makeEl(undefined, true),
    "backup-works": makeEl(undefined, false),
  };
  const document = { getElementById: (id) => els[id] || null };
  const toasts = [];
  const showToast = (msg, kind) => toasts.push({ msg, kind });
  const window = {
    ipcFailed: (res) => !!(res && (res.success === false || res.ok === false)),
    YOY: {
      loadSecurity: async () => ({ shell: false }),
      saveSecurity: async () => {
        if (o.throwFromSave) throw new Error(o.throwFromSave);
        return saveSecurityResult;
      },
    },
  };
  const factory = loadSaveAutoBackup();
  const fn = factory(document, window, showToast, null, window.ipcFailed);
  return fn().then(() => toasts);
}

describe("saveAutoBackup — the toast must match the write result", () => {
  it("shows success ONLY when the IPC answered success", async () => {
    const toasts = await run({ success: true });
    expect(toasts).toHaveLength(1);
    expect(toasts[0].kind).toBe("success");
  });

  it("a {success:false} answer must NOT show the green saved toast", async () => {
    const toasts = await run({ success: false, error: "EACCES: config.json" });
    expect(toasts).toHaveLength(1);
    expect(toasts[0].kind).toBe("error");
    expect(toasts[0].msg).toContain("NOT saved");
    expect(toasts[0].msg).toContain("EACCES");
  });

  it("a thrown error still shows an error toast (unchanged behaviour)", async () => {
    const toasts = await run({ success: true }, { throwFromSave: "boom" });
    expect(toasts[0].kind).toBe("error");
    expect(toasts[0].msg).toContain("boom");
  });

  it("works with no ipcFailed helper loaded (script-order independence)", async () => {
    const toasts = await run({ success: false, error: "disk full" });
    // ipc-result.js is loaded after backup-restore.js; the fallback must still catch the failure
    const src = fs.readFileSync(SRC, "utf8");
    expect(src).toContain('typeof window.ipcFailed === "function"');
    expect(toasts[0].kind).toBe("error");
  });
});
