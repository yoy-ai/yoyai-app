"use strict";
/**
 * file-shell-handlers IPC smoke — C812 ring33
 *
 * Target: src/ipc/file-shell-handlers.js (11,435B / 16 ipcMain.handle / 0 ipcMain.on)
 *
 * Why this module: it is the last remaining large IPC module with no dedicated
 * behaviour smoke. Existing coverage was partial and negative-only:
 *   - d32-exec-boundary-injection.test.js  → native-type-text, native-mouse-move
 *   - r05-url-injection-guard.test.js      → open-url, native-open-url
 *   - w1109-file-shell-silent-catch        → source-text assertions only
 * Nothing drove gmail.send, run-command, file-read, file-write, read-file,
 * write-file, read-folder, browse-folder or the four clipboard channels.
 *
 * Contract locked here (real handler, real deps injection, no production change):
 *   1. every security gate FAILS CLOSED (checkSecurity=false ⇒ success:false)
 *   2. happy path really does the work (real fs, real exec, stubbed electron)
 *   3. error paths return { success:false, error } instead of throwing
 *
 * Electron is stubbed before the module loads (module requires it lazily inside
 * each handler, so the cache stub is enough — no real browser/dialog/clipboard).
 */

const path = require("path");
const fs = require("fs");
const os = require("os");

// ── electron stub, installed BEFORE the module under test is required ───────
const electronCalls = { opened: [], clipboard: [], dialogs: 0 };
let dialogResult = { canceled: true, filePaths: [] };
const electronStub = {
  shell: {
    openExternal: async (url) => {
      electronCalls.opened.push(url);
      return true;
    },
  },
  dialog: {
    showOpenDialog: async () => {
      electronCalls.dialogs += 1;
      return dialogResult;
    },
  },
  clipboard: {
    readText: () => "clipboard-content",
    writeText: (t) => {
      electronCalls.clipboard.push(t);
    },
  },
};
const Module = require("module");
const origResolve = Module._resolveFilename;
Module._resolveFilename = function (request, ...rest) {
  if (request === "electron") return "electron-stub-fileshell";
  return origResolve.call(this, request, ...rest);
};
require.cache["electron-stub-fileshell"] = {
  id: "electron-stub-fileshell",
  filename: "electron-stub-fileshell",
  loaded: true,
  exports: electronStub,
};

const MODULE_PATH = path.join(__dirname, "..", "..", "ipc", "file-shell-handlers.js");

/** Register the real module against a fake ipcMain. securityMap: {perm: bool} */
function makeIpc(securityMap = {}) {
  const handlers = {};
  const ipcMain = {
    handle(name, fn) {
      handlers[name] = fn;
    },
    removeHandler(name) {
      delete handlers[name];
    },
  };
  delete require.cache[require.resolve(MODULE_PATH)];
  const { register } = require(MODULE_PATH);
  register(ipcMain, {
    checkSecurity: (perm) => securityMap[perm] !== false,
    loadConfig: () => makeIpc.config || {},
  });
  makeIpc.config = {};
  return { handlers, ipcMain };
}

const ALL_PERMS = {
  shell: true,
  openUrls: true,
  fileAccess: true,
  inputControl: true,
};

describe("file-shell-handlers IPC smoke — C812 ring33", () => {
  let ipc;
  let tmpDir;

  beforeEach(() => {
    electronCalls.opened.length = 0;
    electronCalls.clipboard.length = 0;
    electronCalls.dialogs = 0;
    dialogResult = { canceled: true, filePaths: [] };
    tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "ame-c812-"));
    ipc = makeIpc(ALL_PERMS);
  });

  afterEach(() => {
    try {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    } catch (_) {
      /* test cleanup is best-effort */
    }
  });

  test.each([
    "gmail.send",
    "run-command",
    "open-url",
    "file-read",
    "file-write",
    "read-file",
    "write-file",
    "read-folder",
    "browse-folder",
    "native-type-text",
    "native-mouse-move",
    "native-open-url",
    "native-clipboard-get",
    "native-clipboard-set",
    "set-clipboard",
    "clipboard-write-powershell",
  ])("registers the named channel: %s", (channel) => {
    expect(typeof ipc.handlers[channel]).toBe("function");
  });

  // ── gate contract: fail closed ────────────────────────────────────────────
  describe("security gates fail closed", () => {
    test.each([
      ["run-command", { command: "echo should-not-run" }, "shell"],
      ["open-url", { url: "https://example.com" }, "openUrls"],
      ["file-read", { path: "/etc/hosts" }, "fileAccess"],
      ["file-write", { path: "/tmp/nope-c812", content: "x" }, "fileAccess"],
      ["read-file", "/etc/hosts", "fileAccess"],
      ["write-file", { path: "/tmp/nope-c812", content: "x" }, "fileAccess"],
      ["read-folder", "/tmp", "fileAccess"],
      ["native-type-text", { text: "x", targetApp: "Notes" }, "inputControl"],
      ["native-mouse-move", { x: 1, y: 2 }, "inputControl"],
      ["native-open-url", "https://example.com", "openUrls"],
    ])("%s is blocked when %s permission is off", async (channel, arg, perm) => {
      const gated = makeIpc({ ...ALL_PERMS, [perm]: false });
      const res = await gated.handlers[channel]({}, arg);
      expect(res.success).toBe(false);
      expect(String(res.error)).toMatch(/disabled|🔒/i);
    });

    test("blocked open-url never reaches shell.openExternal", async () => {
      const gated = makeIpc({ ...ALL_PERMS, openUrls: false });
      await gated.handlers["open-url"]({}, { url: "https://example.com" });
      expect(electronCalls.opened).toEqual([]);
    });
  });

  // ── gmail.send ────────────────────────────────────────────────────────────
  describe("gmail.send", () => {
    test("reports not-connected when no access token is configured", async () => {
      const res = await ipc.handlers["gmail.send"]({}, { to: "a@b.c", subject: "s", body: "b" });
      expect(res).toEqual({
        success: false,
        error: "Gmail not connected. Go to Settings > Cloud to connect.",
      });
    });

    test("returns the OAuth guidance message when a token exists", async () => {
      // register a dedicated instance whose loadConfig reports a live token
      delete require.cache[require.resolve(MODULE_PATH)];
      const { register } = require(MODULE_PATH);
      const handlers = {};
      register(
        {
          handle: (n, fn) => (handlers[n] = fn),
          removeHandler: (n) => delete handlers[n],
        },
        {
          checkSecurity: () => true,
          loadConfig: () => ({ integrations: { gmail: { accessToken: "tok" } } }),
        },
      );
      const res = await handlers["gmail.send"]({}, { to: "a@b.c", subject: "s", body: "b" });
      expect(res.success).toBe(true);
      expect(res.message).toMatch(/Settings > Cloud/);
    });
  });

  // ── run-command ───────────────────────────────────────────────────────────
  describe("run-command", () => {
    test("executes a real command and returns stdout", async () => {
      const res = await ipc.handlers["run-command"]({}, { command: "printf ame-c812-ok" });
      expect(res.success).toBe(true);
      expect(res.stdout).toContain("ame-c812-ok");
    }, 15000);

    test("surfaces a failing command as success:false with stderr", async () => {
      const res = await ipc.handlers["run-command"]({}, {
        command: "printf boom >&2; exit 3",
      });
      expect(res.success).toBe(false);
      expect(String(res.error).length).toBeGreaterThan(0);
    }, 15000);
  });

  // ── file read/write pair ──────────────────────────────────────────────────
  describe("file-read / file-write", () => {
    test("file-write then file-read round-trips content", async () => {
      const target = path.join(tmpDir, "roundtrip.txt");
      const w = await ipc.handlers["file-write"]({}, { path: target, content: "hello-ring33" });
      expect(w.success).toBe(true);
      expect(w.message).toContain(target);
      expect(fs.readFileSync(target, "utf8")).toBe("hello-ring33");

      const r = await ipc.handlers["file-read"]({}, { path: target });
      expect(r).toEqual({ success: true, content: "hello-ring33" });
    });

    test("file-read returns an error object for a missing file", async () => {
      const r = await ipc.handlers["file-read"]({}, { path: path.join(tmpDir, "absent.txt") });
      expect(r.success).toBe(false);
      expect(r.error).toMatch(/ENOENT|no such file/i);
    });
  });

  // ── read-file / write-file (dual argument shapes) ─────────────────────────
  describe("read-file / write-file", () => {
    test("write-file accepts { path, content } and lands atomically", async () => {
      const target = path.join(tmpDir, "dual.txt");
      const w = await ipc.handlers["write-file"]({}, { path: target, content: "dual-shape" });
      expect(w.success).toBe(true);
      expect(fs.readFileSync(target, "utf8")).toBe("dual-shape");
    });

    test("read-file accepts a bare string path", async () => {
      const target = path.join(tmpDir, "bare.txt");
      fs.writeFileSync(target, "bare-content", "utf8");
      await expect(ipc.handlers["read-file"]({}, target)).resolves.toEqual({
        success: true,
        content: "bare-content",
      });
    });

    test("read-file also accepts the legacy { path } object shape", async () => {
      const target = path.join(tmpDir, "shaped.txt");
      fs.writeFileSync(target, "object-shape", "utf8");
      await expect(ipc.handlers["read-file"]({}, { path: target })).resolves.toEqual({
        success: true,
        content: "object-shape",
      });
    });

    // CONTRACT UPDATED (2026-11-26, readfile-readfolder-noparam-message):
    // the team-wide message is the single sentence owned by _resolvePathArg
    // in the handler (#4709, merged). This branch's contribution: every
    // NON-STRING shape must reach the same sentence — not a TypeError of its
    // own — and the security gate must still speak before the argument check.
    test.each([
      ["no argument at all", undefined],
      ["an empty string", ""],
      ["a whitespace-only string", "   "],
      ["an object without a path key", { nope: true }],
    ])("read-file with %s returns the team's one sentence (no raw fs noise)", async (_label, arg) => {
      const res = await ipc.handlers["read-file"]({}, arg);
      expect(res.success).toBe(false);
      expect(res.error).toMatch(/No path was provided/i);
      // the raw Node text must be gone — a user cannot act on "open ''"
      expect(res.error).not.toMatch(/ENOENT|no such file|EISDIR|TypeError|must be of type|Cannot destructure/i);
    });

    test("read-file missing path still reports the disabled capability first when gated", async () => {
      // security boundary unchanged: the gate runs BEFORE the argument check
      const gated = makeIpc({ ...ALL_PERMS, fileAccess: false });
      const res = await gated.handlers["read-file"]({});
      expect(res.success).toBe(false);
      expect(String(res.error)).toMatch(/File access disabled/i);
      expect(String(res.error)).not.toMatch(/No path was provided/i);
    });
  });

  // ── read-folder ───────────────────────────────────────────────────────────
  describe("read-folder", () => {
    test("lists files and directories with isDirectory and size", async () => {
      fs.writeFileSync(path.join(tmpDir, "a.txt"), "12345", "utf8");
      fs.mkdirSync(path.join(tmpDir, "sub"));
      const res = await ipc.handlers["read-folder"]({}, tmpDir);
      expect(res.success).toBe(true);
      const byName = Object.fromEntries(res.items.map((i) => [i.name, i]));
      expect(byName["a.txt"].isDirectory).toBe(false);
      expect(byName["a.txt"].size).toBe(5);
      expect(byName["sub"].isDirectory).toBe(true);
    });

    test("returns an error object for a missing folder", async () => {
      const res = await ipc.handlers["read-folder"]({}, path.join(tmpDir, "gone"));
      expect(res.success).toBe(false);
      expect(String(res.error).length).toBeGreaterThan(0);
    });

    // ── [ROW 2026-11-25] missing path answers a clear sentence, not raw Node text ──
    // Before: undefined reached boundary.readdir → 'The "path" argument must be of
    // type string. Received undefined' (ERR_INVALID_ARG_TYPE) verbatim.
    // CONTRACT UPDATED (2026-11-26): wording follows the team-wide single sentence
    // owned by _resolvePathArg (#4709, merged); { path: <valid> } is the accepted
    // legacy object shape, so the non-string case is an object WITHOUT a path key.
    test.each([
      ["no argument at all", undefined],
      ["an empty string", ""],
      ["a whitespace-only string", "   "],
      ["a non-string object", { nope: true }],
    ])("read-folder with %s explains what is missing instead of leaking a TypeError", async (_label, arg) => {
      const res = await ipc.handlers["read-folder"]({}, arg);
      expect(res.success).toBe(false);
      expect(res.error).toMatch(/No path was provided/i);
      expect(res.error).not.toMatch(/must be of type string|Received undefined|ERR_INVALID_ARG_TYPE|TypeError/i);
    });

    test("read-folder missing path still reports the disabled capability first when gated", async () => {
      const gated = makeIpc({ ...ALL_PERMS, fileAccess: false });
      const res = await gated.handlers["read-folder"]({});
      expect(res.success).toBe(false);
      expect(String(res.error)).toMatch(/File access disabled/i);
      expect(String(res.error)).not.toMatch(/No path was provided/i);
    });
  });

  // ── browse-folder (dialog) ────────────────────────────────────────────────
  describe("browse-folder", () => {
    test("reports cancellation without inventing a path", async () => {
      dialogResult = { canceled: true, filePaths: [] };
      await expect(ipc.handlers["browse-folder"]({})).resolves.toEqual({
        success: false,
        cancelled: true,
      });
      expect(electronCalls.dialogs).toBe(1);
    });

    test("returns the chosen directory", async () => {
      dialogResult = { canceled: false, filePaths: ["/Users/me/Documents"] };
      await expect(ipc.handlers["browse-folder"]({})).resolves.toEqual({
        success: true,
        path: "/Users/me/Documents",
      });
    });
  });

  // ── clipboard family ─────────────────────────────────────────────────────
  describe("clipboard channels", () => {
    test("native-clipboard-get returns the stub clipboard text", async () => {
      await expect(ipc.handlers["native-clipboard-get"]({})).resolves.toEqual({
        success: true,
        text: "clipboard-content",
      });
    });

    test.each(["native-clipboard-set", "set-clipboard", "clipboard-write-powershell"])(
      "%s writes the given text to the clipboard",
      async (channel) => {
        const res = await ipc.handlers[channel]({}, "ring33-text");
        expect(res).toEqual({ success: true });
        expect(electronCalls.clipboard.at(-1)).toBe("ring33-text");
      },
    );
  });
});
