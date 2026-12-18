// @vitest-environment jsdom
// a6-update-banner-dismiss.test.js — behaviour tests for the real update banner.
//
// WHY (2026-12-10, coverage-ledger row 82/83, A6 internal:update-available-flow):
// every existing update test greps update-notifier.js for a string
// ("BRIDGE.onUpdateAvailable(") — none of them ever RAN the banner. Running it
// showed two defects the grep tests could never see:
//
//   1. The × button was wired only inside onUpdateDownloaded, so on the
//      "new version published" and "update check failed" banners it did nothing.
//   2. "Later" was not honoured: the next scheduled check announces the same
//      version again (electron-updater re-emits update-available on every check
//      that finds a newer version), and the banner came back — now with a stale
//      close handler that set _dismissedVersion to `true`, which then suppressed
//      EVERY later version, including new ones.
//
// These tests load the real src/renderer/js/update-notifier.js into jsdom and
// drive it through the same preload bridge shape the app exposes.

import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { createContext, runInContext } from "node:vm";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

const HERE = dirname(fileURLToPath(import.meta.url));
const SRC = readFileSync(join(HERE, "..", "..", "renderer", "js", "update-notifier.js"), "utf8");

const AVAILABLE_TEXT = "新版本 v9.9.9 已發佈 — 正在背景下載";
const DOWNLOADED_TEXT = "新版本 v9.9.9 已下載完成 — 重啟即生效（亦會於下次退出時自動安裝）";
const ERROR_TEXT = "更新檢查失敗：net::ERR_NAME_NOT_RESOLVED — 稍後會自動重試";

let handlers;
let installCalls;
let installResult;

// Same shape as preload-parts/ipc-events.js: each onUpdateX(cb) keeps the latest callback.
function installBridge(extra) {
  const bridge = {
    onUpdateAvailable: (cb) => {
      handlers.available = cb;
    },
    onUpdateProgress: (cb) => {
      handlers.progress = cb;
    },
    onUpdateDownloaded: (cb) => {
      handlers.downloaded = cb;
    },
    onUpdateError: (cb) => {
      handlers.error = cb;
    },
    installUpdate: () => {
      installCalls.push("installUpdate");
      return Promise.resolve(installResult);
    },
    ...extra,
  };
  window.YOY = bridge;
  return bridge;
}

// Runs the real banner script. Call AFTER installBridge(): the module reads
// window.YOY once, while it runs.
function loadNotifier() {
  createContext(window);
  runInContext(SRC, window);
}

function banner() {
  return document.getElementById("yoy-update-banner");
}

// Everything a sighted user can see and press.
function view() {
  const el = banner();
  if (!el) return { exists: false, visible: false, text: "", closeHandler: false };
  const action = el.querySelector("#yoy-upd-action");
  const close = el.querySelector("#yoy-upd-close");
  const visible = el.style.display === "flex";
  const parts = [];
  if (visible) {
    const text = el.querySelector("#yoy-upd-text").textContent;
    const progress = el.querySelector("#yoy-upd-progress").textContent;
    if (text) parts.push(text);
    if (progress) parts.push(progress);
    if (action.style.display === "inline-block") parts.push(`[${action.textContent}]`);
  }
  return {
    exists: true,
    visible,
    text: parts.join(" | "),
    closeHandler: typeof close.onclick === "function",
  };
}

function clickClose() {
  const close = banner().querySelector("#yoy-upd-close");
  expect(close, "banner must have a close button").toBeTruthy();
  close.click();
}

beforeEach(() => {
  handlers = {};
  installCalls = [];
  installResult = { success: true };
});

afterEach(() => {
  window.YOY = undefined;
  const el = banner();
  if (el) el.remove();
});

describe("update banner: what the user sees for each update event", () => {
  it("update-available: announces the version with no restart button", () => {
    installBridge();
    loadNotifier();
    handlers.available({ version: "9.9.9", releaseDate: "2026-11-23" });
    expect(view().text).toBe(AVAILABLE_TEXT);
  });

  it("download progress: shows the percent main sends, rounded by main", () => {
    installBridge();
    loadNotifier();
    handlers.progress({ percent: 42, transferred: 10, total: 24 });
    expect(view().text).toBe("正在下載更新… | 42%");
  });

  it("download progress: 100% leaves the step to the downloaded banner", () => {
    installBridge();
    loadNotifier();
    handlers.progress({ percent: 55 });
    handlers.progress({ percent: 100 });
    expect(view().text).toBe("正在下載更新… | 55%");
  });

  it("download progress: a malformed payload does not throw", () => {
    installBridge();
    loadNotifier();
    expect(() => handlers.progress(undefined)).not.toThrow();
  });

  it("update-downloaded: offers 重啟更新, which calls installUpdate once and does not restart on its own", () => {
    installBridge();
    loadNotifier();
    handlers.downloaded({ version: "9.9.9" });
    expect(view().text).toBe(`${DOWNLOADED_TEXT} | [重啟更新]`);
    banner().querySelector("#yoy-upd-action").click();
    expect(installCalls).toEqual(["installUpdate"]);
    expect(view().visible).toBe(true);
  });

  it("update-error: shows the failure and its message", () => {
    installBridge();
    loadNotifier();
    handlers.error({ message: "net::ERR_NAME_NOT_RESOLVED" });
    expect(view().text).toBe(ERROR_TEXT);
  });

  it("no bridge: stays quiet in a browser window", () => {
    loadNotifier();
    expect(banner()).toBeNull();
  });

  it("bridge without onUpdateDownloaded: stays quiet", () => {
    installBridge({ onUpdateDownloaded: undefined });
    loadNotifier();
    expect(banner()).toBeNull();
  });
});

describe("update banner: the × button dismisses whichever banner is showing", () => {
  it("update-available: × hides the banner", () => {
    installBridge();
    loadNotifier();
    handlers.available({ version: "9.9.9" });
    clickClose();
    expect(view().visible).toBe(false);
  });

  it("download progress: × hides the banner", () => {
    installBridge();
    loadNotifier();
    handlers.progress({ percent: 42 });
    clickClose();
    expect(view().visible).toBe(false);
  });

  it("update-error: × hides the banner", () => {
    installBridge();
    loadNotifier();
    handlers.error({ message: "boom" });
    clickClose();
    expect(view().visible).toBe(false);
  });

  it("update-downloaded: × hides the banner", () => {
    installBridge();
    loadNotifier();
    handlers.downloaded({ version: "9.9.9" });
    clickClose();
    expect(view().visible).toBe(false);
  });
});

describe("update banner: 'later' is remembered for that version only", () => {
  it("a dismissed version does not come back when it is announced again", () => {
    installBridge();
    loadNotifier();
    handlers.downloaded({ version: "9.9.9" });
    clickClose(); // later
    handlers.available({ version: "9.9.9" }); // next scheduled check
    expect(view().visible).toBe(false);
  });

  it("a dismissed version does not come back when it is reported downloaded again", () => {
    installBridge();
    loadNotifier();
    handlers.downloaded({ version: "9.9.9" });
    clickClose(); // later
    handlers.downloaded({ version: "9.9.9" });
    expect(view().visible).toBe(false);
  });

  it("saying 'later' to a version does not hide a newer one", () => {
    installBridge();
    loadNotifier();
    handlers.downloaded({ version: "9.9.9" });
    clickClose(); // later
    handlers.downloaded({ version: "9.9.10" });
    expect(view().text).toBe(`${DOWNLOADED_TEXT.replace("9.9.9", "9.9.10")} | [重啟更新]`);
  });

  it("a full check cycle after 'later' ends with the banner hidden", () => {
    installBridge();
    loadNotifier();
    handlers.downloaded({ version: "9.9.9" });
    clickClose(); // later
    handlers.available({ version: "9.9.9" });
    handlers.progress({ percent: 42 });
    handlers.downloaded({ version: "9.9.9" });
    expect(view().visible).toBe(false);
  });

  it("dismissing a downloaded banner does not hide a later check failure", () => {
    installBridge();
    loadNotifier();
    handlers.downloaded({ version: "9.9.9" });
    clickClose(); // later
    handlers.error({ message: "net::ERR_NAME_NOT_RESOLVED" });
    expect(view().text).toBe(ERROR_TEXT);
  });

  it("closing the downloading notice keeps the rest of that download hidden", () => {
    installBridge();
    loadNotifier();
    handlers.available({ version: "9.9.9" });
    clickClose();
    handlers.progress({ percent: 42 });
    expect(view().visible).toBe(false);
  });

  it("closing the downloading notice does not suppress the restart prompt", () => {
    installBridge();
    loadNotifier();
    handlers.available({ version: "9.9.9" });
    clickClose();
    handlers.progress({ percent: 42 });
    handlers.downloaded({ version: "9.9.9" });
    expect(view().text).toBe(`${DOWNLOADED_TEXT} | [重啟更新]`);
  });

  it("a newer version after 'later' shows its progress again", () => {
    installBridge();
    loadNotifier();
    handlers.downloaded({ version: "9.9.9" });
    clickClose(); // later
    handlers.available({ version: "9.9.10" });
    handlers.progress({ percent: 42 });
    expect(view().text).toBe("正在下載更新… | 42%");
    handlers.downloaded({ version: "9.9.10" });
    expect(view().text).toBe(`${DOWNLOADED_TEXT.replace("9.9.9", "9.9.10")} | [重啟更新]`);
  });

  it("closing an error banner does not hide later download progress", () => {
    installBridge();
    loadNotifier();
    handlers.error({ message: "boom" });
    clickClose();
    handlers.progress({ percent: 42 });
    expect(view().text).toBe("正在下載更新… | 42%");
  });
});
