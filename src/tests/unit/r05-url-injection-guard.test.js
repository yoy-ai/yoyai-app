/**
 * r05-url-injection-guard.test.js — negative security tests
 *
 * Locks the R05 contract: open-url / native-open-url / open-external paths
 * must NEVER execute shell-interpolated URLs. Injection vectors that MUST be
 * rejected or neutralized:
 *   - $(cmd) inside double quotes (executed by /bin/sh — the original RCE)
 *   - `cmd` backticks
 *   - javascript: / file: / other non-http schemes
 *   - URL with embedded quotes
 *
 * The handler module needs Electron only for `shell.openExternal`; we stub
 * electron so no real browser opens during tests.
 */
// vitest globals — no require needed (repo convention)
const path = require("path");
const fs = require("fs");
const os = require("os");

// ── Stub electron BEFORE the module under test loads ────────────────────────
const openedUrls = [];
const electronStub = {
  shell: {
    openExternal: async (url) => {
      openedUrls.push(url);
      return true;
    },
  },
  ipcMain: {
    _handlers: {},
    handle(name, fn) { this._handlers[name] = fn; },
    removeHandler(name) { delete this._handlers[name]; },
    async invoke(name, ...args) {
      const fn = this._handlers[name];
      if (!fn) throw new Error(`no handler: ${name}`);
      return fn({ sender: {} }, ...args);
    },
  },
};
const Module = require("module");
const origResolve = Module._resolveFilename;
Module._resolveFilename = function (request, ...rest) {
  if (request === "electron") return "electron-stub";
  return origResolve.call(this, request, ...rest);
};
require.cache["electron-stub"] = { id: "electron-stub", filename: "electron-stub", loaded: true, exports: electronStub };

const handlerFile = path.join(__dirname, "..", "..", "ipc", "file-shell-handlers.js");

function freshHandlers(securityEnabled = true) {
  delete require.cache[require.resolve(handlerFile)];
  const mod = require(handlerFile);
  const ipcMain = {
    _handlers: {},
    handle(name, fn) { this._handlers[name] = fn; },
    removeHandler(name) { delete this._handlers[name]; },
  };
  mod.register(ipcMain, {
    checkSecurity: (perm) => securityEnabled,
    loadConfig: () => ({}),
  });
  return ipcMain._handlers;
}

describe("R05: open-url / native-open-url injection guard", () => {
  beforeEach(() => { openedUrls.length = 0; });

  it("REJECTS $(...) command-substitution URLs — no RCE", async () => {
    const h = freshHandlers();
    const r = await h["open-url"](null, { url: "$(touch /tmp/pwned)" });
    // Either rejected as invalid/scheme, or opened — but the opened value
    // must NEVER be a command substitution. openExternal receives the URL
    // directly (no shell), so even a weird URL cannot execute anything.
    expect(r.success === false || r.opened).toBeTruthy();
    // Critical: nothing passed through shell interpolation
    for (const u of openedUrls) expect(u.startsWith("$(")).toBe(false);
  });

  it("REJECTS non-http schemes (javascript:, file:, ftp:)", async () => {
    const h = freshHandlers();
    const js = await h["open-url"](null, { url: "javascript:alert(1)" });
    expect(js.success).toBe(false);
    const file = await h["native-open-url"](null, "file:///etc/passwd");
    expect(file.success).toBe(false);
    const ftp = await h["open-url"](null, { url: "ftp://evil/x" });
    expect(ftp.success).toBe(false);
  });

  it("REJECTS backtick injection URLs", async () => {
    const h = freshHandlers();
    const r = await h["native-open-url"](null, "`touch /tmp/pwned`");
    expect(r.success).toBe(false);
  });

  it("ALLOWS normal https URLs via openExternal (no shell)", async () => {
    const h = freshHandlers();
    const r = await h["open-url"](null, { url: "https://yoyai.io/docs" });
    expect(r.success).toBe(true);
    expect(openedUrls).toContain("https://yoyai.io/docs");
  });

  it("SECURITY GATE: disabled openUrls permission rejects before anything", async () => {
    const h = freshHandlers(false);
    const r = await h["open-url"](null, { url: "https://yoyai.io" });
    expect(r.success).toBe(false);
    expect(openedUrls.length).toBe(0);
  });

  it("SOURCE GUARD: no shell-interpolated open command remains in source", () => {
    const src = fs.readFileSync(handlerFile, "utf8");
    // The old pattern: open "${safeUrl}" built via template literal → must be gone
    expect(src.includes('open "${safeUrl}"')).toBe(false);
    expect(src.includes('xdg-open "${safeUrl}"')).toBe(false);
    // Both URL handlers route through the safe opener
    expect(src.includes("_safeOpenExternal(url)")).toBe(true);
  });

  it("run-command AUDIT: every full-trust shell invocation is logged", () => {
    const src = fs.readFileSync(handlerFile, "utf8");
    expect(src.includes("[AUDIT][fullTrustShell]")).toBe(true);
    // The fake sanitizer must be gone (it provided false security)
    expect(src.includes("safeCmd")).toBe(false);
  });
});
