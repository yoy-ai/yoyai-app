// p5-folder-progress-events.test.js — [2026-11-25] ROW: attachments folder import — 逐檔進度
//
// WHY THIS EXISTS (user-visible defect, measured @0b215eae6):
//   #4699 (f6803f900) added TWO of the three halves: the renderer creates a
//   "folder-ingest-progress" element and subscribes to onFolderIngestProgress,
//   and preload exposes that listener on "attachments:folder-ingest-progress".
//   MAIN NEVER EMITS IT. So the element is created showing "已複製 0 個檔案",
//   the user's 5,000-file copy runs for minutes, and the counter sits at 0 the
//   whole time — a progress indicator that lies. That is worse than the silence
//   #4699 set out to fix: the UI now claims to be tracking progress it is not.
//
// WHAT THIS PINS (executed values, no source greps):
//   1. MAIN sends on "attachments:folder-ingest-progress" via event.sender.send
//      while copying; 100 files => >=3 events, payload = {fileCount, totalBytes,
//      currentName, elapsedMs}, counts strictly increasing.
//   2. MAIN failure path (mid-copy EACCES on one source file) still resolves
//      {success:false, error} — no hang, no fake success — and progress already
//      streamed before it died.
//   3. RENDERER (the real shipped file, run in a vm sandbox) shows the live
//      count and REMOVES the element on success, on {success:false}, and on a
//      thrown error — never a counter that outlives the import.

const fs = require("fs");
const os = require("os");
const path = require("path");
const vm = require("vm");
const Module = require("module");

const CHANNEL = "attachments:ingestFolder";
const PROGRESS_CHANNEL = "attachments:folder-ingest-progress"; // must equal preload-parts/ipc-events.js:184
const RENDERER_FILE = path.join(__dirname, "..", "..", "renderer", "js", "rich-card-attachment-family.js");

/* -------------------------- MAIN-PROCESS HARNESS -------------------------- */

const { state, ipcMain } = vi.hoisted(() => {
  const state = { handled: {}, removed: [] };
  const ipcMain = {
    removeHandler: (n) => {
      state.removed.push(n);
    },
    handle: (n, fn) => {
      state.handled[n] = fn;
    },
  };
  return { state, ipcMain };
});

const __origLoad = Module._load;
Module._load = function (request) {
  if (request === "electron") return { ipcMain };
  return __origLoad.apply(this, arguments);
};

const tmpRoots = [];
function mkTmp(prefix) {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), "yoy-prog-" + prefix + "-"));
  tmpRoots.push(d);
  return d;
}

/** Fake WebContents: records every send() so assertions read real payloads. */
function makeSender() {
  const sent = [];
  return {
    sent,
    sender: {
      isDestroyed: () => false,
      send: (channel, payload) => {
        sent.push({ channel, payload });
      },
    },
  };
}

let register;
let handler;

beforeAll(() => {
  process.env.YOY_DATA_DIR = mkTmp("data");
  register = require(path.join(__dirname, "..", "..", "ipc", "attachment-folder-handlers.js")).register;
  register();
  handler = state.handled[CHANNEL];
});

afterAll(() => {
  Module._load = __origLoad;
  delete process.env.YOY_DATA_DIR;
  for (const d of tmpRoots) {
    try {
      fs.chmodSync(d, 0o755);
      fs.rmSync(d, { recursive: true, force: true });
    } catch (_) {
      /* best-effort cleanup */
    }
  }
});

describe("[P5-1] main emits per-file progress while copying", () => {
  test("100 files => >=3 progress events on " + PROGRESS_CHANNEL + " with a real payload", async () => {
    const src = mkTmp("hundred");
    for (let i = 0; i < 100; i++) {
      fs.writeFileSync(path.join(src, "f" + String(i).padStart(3, "0") + ".txt"), "x".repeat(10));
    }
    const h = makeSender();
    const res = await handler({ sender: h.sender }, { folderPath: src, origin: "test" });

    expect(res.success).toBe(true);
    expect(res.fileCount).toBe(100);

    const progress = h.sent.filter((s) => s.channel === PROGRESS_CHANNEL).map((s) => s.payload);
    expect(progress.length).toBeGreaterThanOrEqual(3);

    for (const p of progress) {
      expect(typeof p.fileCount).toBe("number");
      expect(typeof p.totalBytes).toBe("number");
      expect(typeof p.currentName).toBe("string");
      expect(p.currentName.length).toBeGreaterThan(0);
      expect(typeof p.elapsedMs).toBe("number");
      expect(Number.isFinite(p.elapsedMs)).toBe(true);
      expect(p.elapsedMs).toBeGreaterThanOrEqual(0);
    }
    for (let i = 1; i < progress.length; i++) {
      expect(progress[i].fileCount).toBeGreaterThan(progress[i - 1].fileCount);
      expect(progress[i].totalBytes).toBeGreaterThanOrEqual(progress[i - 1].totalBytes);
    }
    expect(progress[progress.length - 1].fileCount).toBeLessThanOrEqual(res.fileCount);
  });

  test("a dead webContents never breaks the copy (send throws)", async () => {
    const src = mkTmp("deadsender");
    for (let i = 0; i < 30; i++) fs.writeFileSync(path.join(src, "d" + i + ".txt"), "y");
    const sender = {
      isDestroyed: () => false,
      send: () => {
        throw new Error("Object has been destroyed");
      },
    };
    const res = await handler({ sender }, { folderPath: src });
    expect(res.success).toBe(true);
    expect(res.fileCount).toBe(30);
  });
});

describe("[P5-2] main reports failure — never a silent success", () => {
  test("unreadable source file mid-copy => {success:false, error}", async () => {
    const src = mkTmp("broken");
    for (let i = 0; i < 60; i++) fs.writeFileSync(path.join(src, "b" + String(i).padStart(3, "0") + ".txt"), "z");
    fs.chmodSync(path.join(src, "b030.txt"), 0o000);

    const h = makeSender();
    const res = await handler({ sender: h.sender }, { folderPath: src });

    expect(res.success).toBe(false);
    expect(typeof res.error).toBe("string");
    expect(res.error.length).toBeGreaterThan(0);
    expect(h.sent.some((s) => s.channel === PROGRESS_CHANNEL)).toBe(true);
  });
});

/* ---------------------------- RENDERER SANDBOX ---------------------------- */

const PROGRESS_ID = "folder-ingest-progress"; // id set by the shipped renderer

function makeFakeDom() {
  const body = {
    children: [],
    appendChild(el) {
      this.children.push(el);
      el.parentNode = this;
      return el;
    },
    removeChild(el) {
      this.children = this.children.filter((c) => c !== el);
      el.parentNode = null;
      return el;
    },
  };
  const makeNode = (tag) => {
    const node = {
      tagName: String(tag).toUpperCase(),
      id: "",
      className: "",
      textContent: "",
      attrs: {},
      parentNode: null,
      setAttribute(k, v) {
        this.attrs[k] = v;
      },
      remove() {
        if (this.parentNode) this.parentNode.removeChild(this);
      },
    };
    return node;
  };
  return {
    document: {
      body,
      documentElement: body,
      getElementById: (id) => body.children.find((c) => c.id === id) || null,
      createElement: makeNode,
    },
  };
}

/** Boot the REAL renderer file with a fake DOM + fake YOY bridge. */
function bootRenderer(opts) {
  const dom = makeFakeDom();
  const toasts = [];
  const booted = { sandbox: null, dom, toasts, progressCb: null, unsubCalls: 0 };
  const sandbox = {
    console: { debug() {}, log() {}, warn() {}, error() {} },
    setTimeout,
    clearTimeout,
    Date,
    Math,
    JSON,
    Promise,
    document: dom.document,
    pendingAttachments: [],
    showToast: (msg, kind) => toasts.push({ msg, kind }),
    showAttachmentPreview: () => {},
    restoreChatInputFocus: () => {},
    YOY: {
      ingestFolder: opts.ingestFolder,
      onFolderIngestProgress: (cb) => {
        booted.progressCb = cb;
        return () => {
          booted.unsubCalls++;
          booted.progressCb = null;
        };
      },
    },
  };
  sandbox.self = sandbox;
  sandbox.globalThis = sandbox;
  sandbox.window = sandbox;
  booted.sandbox = sandbox;

  const ctx = vm.createContext(sandbox);
  if (!fs.existsSync(RENDERER_FILE)) throw new Error("MISSING: " + RENDERER_FILE);
  vm.runInContext(fs.readFileSync(RENDERER_FILE, "utf8"), ctx, { filename: "rich-card-attachment-family.js" });
  // The shipped renderer declares its OWN showAttachmentPreview() (line ~269), which
  // shadows the stub above and then touches .input-area / .style DOM this harness does
  // not model -> TypeError -> ingestFolderAttachment swallowed it and returned null,
  // failing [P5-3] for a reason unrelated to the progress-element contract. Re-pin the
  // stub so the test measures the thing it claims to measure.
  vm.runInContext("showAttachmentPreview = function () {};", ctx);
  return booted;
}

describe("[P5-3] renderer shows live counts and always clears the element", () => {
  test("element exists during the copy, text follows events, gone after success", async () => {
    let textMidCopy = null;
    let nodeMidCopy = null;
    const booted = bootRenderer({
      ingestFolder: async () => {
        booted.progressCb({ fileCount: 25, totalBytes: 250, currentName: "a.png", elapsedMs: 40 });
        booted.progressCb({ fileCount: 50, totalBytes: 500, currentName: "b.png", elapsedMs: 90 });
        nodeMidCopy = booted.dom.document.getElementById(PROGRESS_ID);
        textMidCopy = nodeMidCopy ? nodeMidCopy.textContent : null;
        return {
          success: true,
          folderName: "shots",
          manifestPath: "/tmp/m",
          inputDir: "/tmp/i",
          fileCount: 50,
          totalBytes: 500,
          skipped: 0,
          tree: "shots/",
        };
      },
    });

    const att = await booted.sandbox.ingestFolderAttachment("/tmp/shots", "test");

    expect(att).not.toBeNull();
    expect(att.fileCount).toBe(50);
    // the user actually saw a live number + the file being copied
    expect(nodeMidCopy).not.toBeNull();
    expect(textMidCopy).toBe("已複製 50 個檔案（b.png）");
    // cleared after completion
    expect(booted.dom.document.getElementById(PROGRESS_ID)).toBeNull();
    expect(booted.dom.document.body.children.length).toBe(0);
    expect(booted.unsubCalls).toBe(1);
    expect(booted.toasts.some((t) => t.kind === "success")).toBe(true);
  });

  test("element is removed when the import THROWS (no permanent counter)", async () => {
    const booted = bootRenderer({
      ingestFolder: async () => {
        booted.progressCb({ fileCount: 25, totalBytes: 100, currentName: "boom.png", elapsedMs: 20 });
        throw new Error("EACCES: permission denied");
      },
    });

    const att = await booted.sandbox.ingestFolderAttachment("/tmp/broken", "test");

    expect(att).toBeNull();
    expect(booted.dom.document.getElementById(PROGRESS_ID)).toBeNull();
    expect(booted.dom.document.body.children.length).toBe(0);
    expect(booted.unsubCalls).toBe(1);
    expect(booted.toasts.some((t) => t.kind === "error")).toBe(true);
  });

  test("element is removed when main returns {success:false}", async () => {
    const booted = bootRenderer({
      ingestFolder: async () => ({ success: false, error: "Folder not found: /tmp/nope" }),
    });

    const att = await booted.sandbox.ingestFolderAttachment("/tmp/nope", "test");

    expect(att).toBeNull();
    expect(booted.dom.document.getElementById(PROGRESS_ID)).toBeNull();
    expect(booted.dom.document.body.children.length).toBe(0);
    expect(booted.unsubCalls).toBe(1);
    expect(booted.toasts.some((t) => t.kind === "error" && /Folder not found/.test(t.msg))).toBe(true);
  });
});
