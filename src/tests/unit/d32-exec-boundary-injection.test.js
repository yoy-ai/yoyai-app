/**
 * d32-exec-boundary-injection.test.js — D32 安全執行邊界
 *
 * D32-F001: native-type-text built a PowerShell command by string-interpolating
 * untrusted `text`:
 *     const safe = String(text).replace(/"/g, '`"').replace(/'/g, "''");
 *     exec("powershell -Command \"Set-Clipboard -Value '" + safe + "'\"")
 *
 * The R05 contract (locked by r05-url-injection-guard.test.js) says: NEVER
 * build a shell command from user content. The `"` → `` `" `` "escape" is a
 * PowerShell idiom, not a cmd.exe one — cmd.exe still sees the literal `"`,
 * breaks out of the quoted argument, and any following `&`/`|` executes.
 * native-mouse-move was already fixed (R05-F002 → parse ints); native-type-text
 * was missed.
 *
 * This is a BEHAVIOURAL negative test: we stub both `electron` (so the safe
 * clipboard path is exercised) and `child_process` (so we can inspect every
 * command the handler hands to the shell). The payload must NEVER reach a
 * shell command string.
 */
const path = require("path");

// ── Stub electron + child_process BEFORE the module under test loads ─────────
const clipboardWrites = [];
const execCalls = [];

const electronStub = {
  shell: { openExternal: async () => true },
  clipboard: { writeText: (t) => clipboardWrites.push(String(t)) },
  ipcMain: {
    _handlers: {},
    handle(name, fn) { this._handlers[name] = fn; },
    removeHandler(name) { delete this._handlers[name]; },
  },
  dialog: { showOpenDialog: async () => ({ canceled: true, filePaths: [] }) },
};

const childProcessStub = {
  exec: (cmd, opts, cb) => {
    execCalls.push(String(cmd));
    const done = typeof opts === "function" ? opts : cb;
    if (typeof done === "function") done(null, "", "");
    return { on() {} };
  },
};

const Module = require("module");
const origResolve = Module._resolveFilename;
Module._resolveFilename = function (request, ...rest) {
  if (request === "electron") return "electron-stub";
  if (request === "child_process") return "child_process-stub";
  return origResolve.call(this, request, ...rest);
};
require.cache["electron-stub"] = { id: "electron-stub", filename: "electron-stub", loaded: true, exports: electronStub };
require.cache["child_process-stub"] = { id: "child_process-stub", filename: "child_process-stub", loaded: true, exports: childProcessStub };

const handlerFile = path.join(__dirname, "..", "..", "ipc", "file-shell-handlers.js");

function freshHandlers() {
  delete require.cache[require.resolve(handlerFile)];
  const mod = require(handlerFile);
  const ipcMain = { _handlers: {}, handle(n, f) { this._handlers[n] = f; }, removeHandler(n) { delete this._handlers[n]; } };
  mod.register(ipcMain, { checkSecurity: () => true, loadConfig: () => ({}) });
  return ipcMain._handlers;
}

describe("D32-F001: native-type-text must not interpolate untrusted text into a shell command", () => {
  beforeEach(() => { clipboardWrites.length = 0; execCalls.length = 0; });

  it("payload text NEVER appears inside any shell command string", async () => {
    const h = freshHandlers();
    const payload = 'x" & touch /tmp/PWNED & "y';
    await h["native-type-text"](null, { text: payload, targetApp: "Notes" });
    for (const cmd of execCalls) {
      expect(cmd.includes("/tmp/PWNED")).toBe(false);
      expect(cmd.includes("touch")).toBe(false);
    }
  });

  it("text is delivered via the safe Electron clipboard (no shell)", async () => {
    const h = freshHandlers();
    const payload = 'x" & touch /tmp/PWNED & "y';
    await h["native-type-text"](null, { text: payload, targetApp: "Notes" });
    expect(clipboardWrites).toContain(payload);
  });

  it("any exec the handler still runs uses a CONSTANT command (no interpolation)", async () => {
    const h = freshHandlers();
    await h["native-type-text"](null, { text: "hello world", targetApp: "Notes" });
    // After the fix the only remaining exec is the fixed paste (Ctrl+V) string.
    for (const cmd of execCalls) {
      expect(cmd.includes("hello world")).toBe(false);
    }
  });

  it("SOURCE GUARD: vulnerable interpolation is gone; safe clipboard path present", () => {
    const fs = require("fs");
    const src = fs.readFileSync(handlerFile, "utf8");
    const start = src.indexOf('ipcMain.handle("native-type-text"');
    const end = src.indexOf('ipcMain.removeHandler("native-mouse-move")');
    const body = src.slice(start, end > start ? end : start + 3000);
    expect(body.includes("+ safe +")).toBe(false);
    expect(body.includes("Set-Clipboard -Value '\" +")).toBe(false);
    expect(body.includes("clipboard.writeText")).toBe(true);
  });
});
