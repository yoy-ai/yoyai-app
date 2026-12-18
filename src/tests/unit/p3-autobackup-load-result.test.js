// p3-autobackup-load-result — RED-first guard for the silent-defaults paint in loadAutoBackupSettings().
//
// DEFECT (2026-11-25, sibling of the #4674 saveAutoBackup fix): src/renderer/js/backup-restore.js
// loadAutoBackupSettings() does `(await window.YOY.loadSecurity?.()) || {}`. The codebase convention
// (ipc-result.js, Boss 2026-11-23) is that the main process answers {success:false, error} instead of
// throwing. When loadSecurity answers {success:false} (corrupt config, locked keyring, read failure),
// the `|| {}` swallows the envelope, sec.autoBackup is undefined, and the function silently paints
// the DEFAULTS (enabled / daily / 01:00) over the user's saved schedule — with only a console.warn.
// The user sees their auto-backup settings "reset" with no error to diagnose. A user feels this as
// "the app forgot my settings again".
//
// This suite is behavioural: it loads the real loadAutoBackupSettings body out of the source, runs it
// against a fake DOM + fake YOY bridge, and asserts on the toast the user actually sees. No model, no
// key, no app. Mirrors p3-autobackup-save-result.test.js (Charles #4674).
import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";

const HERE = path.dirname(new URL(import.meta.url).pathname);
const SRC = path.join(HERE, "../../renderer/js/backup-restore.js");

function loadFn() {
  const src = fs.readFileSync(SRC, "utf8");
  const start = src.indexOf("async function loadAutoBackupSettings()");
  expect(start, "loadAutoBackupSettings() must exist in backup-restore.js").toBeGreaterThan(-1);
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
  expect(end, "loadAutoBackupSettings body must be balanced").toBeGreaterThan(open);
  const body = src.slice(start, end);
  // eslint-disable-next-line no-new-func
  return new Function("document", "window", "showToast", "console", `${body}; return loadAutoBackupSettings;`);
}

function makeEl(value, checked, style) {
  return { value, checked, style: style || { display: "" } };
}

function run(loadSecurityResult) {
  const els = {
    "auto-backup-toggle": makeEl(undefined, undefined),
    "backup-frequency": makeEl(""),
    "backup-time": makeEl(""),
    "backup-settings": makeEl(undefined, undefined),
    "backup-works": makeEl(undefined, undefined),
    "auto-backup-settings": makeEl(undefined, undefined, { display: "" }),
  };
  const document = { getElementById: (id) => els[id] || null };
  const toasts = [];
  const showToast = (msg, kind) => toasts.push({ msg, kind });
  const warnings = [];
  const fakeConsole = { warn: (...a) => warnings.push(a.join(" ")) };
  const window = {
    ipcFailed: (res) => !!(res && (res.success === false || res.ok === false)),
    YOY: {
      loadSecurity: async () => loadSecurityResult,
    },
  };
  const factory = loadFn();
  const fn = factory(document, window, showToast, fakeConsole);
  return fn().then(() => ({ toasts, warnings, els }));
}

describe("loadAutoBackupSettings — a failed load must not silently paint defaults", () => {
  it("a {success:false} answer must surface an error toast, not a silent defaults paint", async () => {
    const { toasts } = await run({ success: false, error: "config read failed (disk)" });
    // RED on parent: currently there is NO toast at all — only console.warn — and the UI
    // paints the default schedule over the user's saved one.
    expect(toasts.length).toBeGreaterThanOrEqual(1);
    expect(toasts.some((t) => t.kind === "error")).toBe(true);
  });

  it("the error toast must carry the real reason from the envelope", async () => {
    const { toasts } = await run({ success: false, error: "config read failed (disk)" });
    const err = toasts.find((t) => t.kind === "error");
    expect(err && /config read failed/i.test(err.msg)).toBe(true);
  });

  it("a successful load still paints the saved settings (no regression)", async () => {
    const { toasts, els } = await run({
      autoBackup: { enabled: false, frequency: "weekly", time: "03:00", includeSettings: true, includeWorks: true },
    });
    expect(toasts).toHaveLength(0);
    expect(els["auto-backup-toggle"].checked).toBe(false);
    expect(els["backup-frequency"].value).toBe("weekly");
    expect(els["backup-time"].value).toBe("03:00");
    expect(els["auto-backup-settings"].style.display).toBe("none");
  });

  it("a missing bridge (undefined) still falls back to defaults with no error toast", async () => {
    const { toasts, els } = await run(undefined);
    expect(toasts).toHaveLength(0);
    expect(els["auto-backup-toggle"].checked).toBe(true);
    expect(els["auto-backup-settings"].style.display).toBe("block");
  });
});
