const logger = require("../runtime/logger.js");
const { writeFileAtomicSync } = require("../runtime/util/atomic-write");
const boundary = require("../runtime/util/boundary-fs");
/**
 * File, Shell & Native IPC Handlers
 * Handles: file-read/write, read-file/write-file, read-folder, browse-folder,
 *          run-command, open-url, gmail.send,
 *          native-type-text, native-mouse-move, native-open-url,
 *          native-clipboard-get/set, set-clipboard, clipboard-write-powershell
 * Dependencies: checkSecurity, loadConfig
 */
function register(ipcMain, deps) {
  const shared = _registerSharedHelpers(ipcMain, deps);
  _registerGmailHandlers(shared);
  _registerShellHandlers(shared);
  _registerFileHandlers(shared);
  _registerNativeHandlers(shared);
  _registerClipboardHandlers(shared);
}

function _registerSharedHelpers(ipcMain, deps) {
  const { checkSecurity, loadConfig } = deps;

  // [lane-d] ONE owner for the IPC fail envelope (was hand-copied 7x).
  const _ipcFail = (e) => ({ success: false, error: e.message });
  // Single owner for the "capability disabled" gate envelope. Callers pass only the
  // capability display name; the shared suffix lives here so no gate can report a
  // different remedy than its siblings.
  const _denied = (what) => ({ success: false, error: `${what} disabled. Enable in Security settings.` });

  // [DEBT-1114] ONE owner for the re-register guard (was hand-copied 9x).
  function _handle(channel, fn) {
    try {
      ipcMain.removeHandler(channel);
    } catch (_) {
      /* expected: not yet registered — idempotent re-register */
    }
    if (fn) ipcMain.handle(channel, fn);
  }

  // ── R05 shared: safe external URL opener (no shell, scheme-gated) ─────────
  function _safeOpenExternal(url) {
    const { shell } = require("electron");
    let parsed;
    try {
      parsed = new URL(String(url));
    } catch (_) {
      return Promise.resolve({ success: false, error: "Invalid URL" });
    }
    if (parsed.protocol !== "http:" && parsed.protocol !== "https:") {
      return Promise.resolve({
        success: false,
        error: `Scheme not allowed: ${parsed.protocol} (only http/https)`,
      });
    }
    return shell
      .openExternal(parsed.href)
      .then(() => ({ success: true, opened: parsed.href }))
      .catch((err) => ({
        success: false,
        error: String((err && err.message) || err).slice(0, 200),
      }));
  }
  return { ipcMain, checkSecurity, loadConfig, _ipcFail, _denied, _handle, _safeOpenExternal };
}

function _registerGmailHandlers({ ipcMain, loadConfig, _ipcFail }) {
  // ============================================
  // GMAIL
  // ============================================

  ipcMain.handle("gmail.send", async (event, { to, subject, body }) => {
    const config = loadConfig();
    if (!config.integrations?.gmail?.accessToken) {
      return { success: false, error: "Gmail not connected. Go to Settings > Cloud to connect." };
    }
    try {
      return { success: true, message: "Gmail integration requires OAuth setup. Use Settings > Cloud tab." };
    } catch (e) {
      return _ipcFail(e);
    }
  });
}

function _registerShellHandlers({ checkSecurity, _denied, _handle, _safeOpenExternal }) {
  // ============================================
  // SHELL COMMAND EXECUTION (Power Mode)
  // ============================================

  _handle("run-command", async (event, { command }) => {
    if (!checkSecurity("shell")) return _denied("Shell commands");
    const { exec } = require("child_process");
    // R05-F004: the previous "sanitizer" (strip ; && ||) was cosmetic —
    // $(), backticks, pipes and newlines all still passed. This handler is
    // BY DESIGN a full-trust shell behind checkSecurity("shell"); log every
    // invocation so abuse is auditable.
    try {
      logger.debug(`[AUDIT][fullTrustShell] run-command: ${String(command).slice(0, 300)}`);
    } catch (_) {
      /* best-effort: audit trail must never break shell exec */
    }
    return new Promise((resolve) => {
      exec(command, { windowsHide: true, timeout: 30000 }, (error, stdout, stderr) => {
        if (error) {
          resolve({ success: false, error: error.message, stderr });
        } else {
          resolve({ success: true, stdout, stderr });
        }
      });
    });
  });

  _handle("open-url", async (event, { url }) => {
    if (!checkSecurity("openUrls")) return _denied("URL opening");
    // R05-F001: never build a shell command from user URLs — $(...) executes
    // inside double quotes under /bin/sh (verified). Use Electron's direct
    // opener + http/https scheme allowlist instead.
    return _safeOpenExternal(url);
  });
}

function _registerFileHandlers({ ipcMain, checkSecurity, _denied, _handle, _ipcFail }) {
  // ============================================
  // FILE ACCESS (Security Gated)
  // ============================================

  // ── ONE owner for "the request arrived without its path" ──────────────────
  // Observed in the running app: `file-read` destructured its IPC payload in the
  // handler signature, so a call with no argument threw
  //   TypeError: Cannot destructure property 'path' of 'undefined' ...
  // BEFORE the body (and therefore the security gate) ever ran — that raw JS
  // string was the whole error the user got. `read-folder` produced the same
  // class one step later from boundary.readdir(undefined):
  //   TypeError [ERR_INVALID_ARG_TYPE]: The "path" argument must be of type string.
  // Every path-taking channel in this module now resolves its argument here and
  // answers with this one sentence. The gate still runs first and the fs call
  // still goes through boundary-fs untouched, so the safety boundary does not move.
  const _NO_PATH = "No path was provided — this request needs a file path or folder path to act on.";
  const _resolvePathArg = (raw) => {
    const candidate = typeof raw === "string" ? raw : raw && typeof raw === "object" ? raw.path : undefined;
    if (typeof candidate !== "string" || candidate.trim() === "") {
      return { path: null, error: _NO_PATH };
    }
    return { path: candidate, error: null };
  };

  ipcMain.handle("file-read", async (event, payload) => {
    if (!checkSecurity("fileAccess")) return _denied("File access");
    const { path: target, error } = _resolvePathArg(payload);
    if (error) return { success: false, error };
    try {
      const content = boundary.read(target, "utf8");
      return { success: true, content };
    } catch (e) {
      return _ipcFail(e);
    }
  });

  _handle("file-write", async (event, payload) => {
    if (!checkSecurity("fileAccess")) return _denied("File access");
    const { path: target, error } = _resolvePathArg(payload);
    if (error) return { success: false, error };
    const content = payload && typeof payload === "object" ? payload.content : undefined;
    try {
      writeFileAtomicSync(target, content); /* atomic [ame port 2026-11-01] */
      return { success: true, message: "File written: " + target };
    } catch (e) {
      return _ipcFail(e);
    }
  });

  _handle("read-file", async (event, pathArg) => {
    if (!checkSecurity("fileAccess")) return { success: false, error: "File access disabled." };
    const { path: filePath, error } = _resolvePathArg(pathArg);
    if (error) return { success: false, error };
    try {
      const content = boundary.read(filePath, "utf8");
      return { success: true, content };
    } catch (e) {
      return _ipcFail(e);
    }
  });

  // [2026-12-24] binary-safe read for inline previews that need raw bytes
  // (binary STL / GLB). The utf8 read-file above mangles every byte >= 0x80, so
  // binary formats could never be previewed through it.
  _handle("read-file-b64", async (event, pathArg) => {
    if (!checkSecurity("fileAccess")) return { success: false, error: "File access disabled." };
    const { path: filePath, error } = _resolvePathArg(pathArg);
    if (error) return { success: false, error };
    try {
      const buf = boundary.read(filePath);
      return { success: true, base64: buf.toString("base64"), bytes: buf.length };
    } catch (e) {
      return _ipcFail(e);
    }
  });

  _handle("write-file", async (event, payload) => {
    if (!checkSecurity("fileAccess")) return { success: false, error: "File access disabled." };
    const { path: filePath, error } = _resolvePathArg(payload);
    if (error) return { success: false, error };
    const content = payload && typeof payload === "object" ? payload.content : undefined;
    try {
      writeFileAtomicSync(filePath, content); /* atomic [ame port 2026-11-01] */
      return { success: true, message: "File written: " + filePath };
    } catch (e) {
      return _ipcFail(e);
    }
  });

  ipcMain.handle("read-folder", async (event, folderArg) => {
    if (!checkSecurity("fileAccess")) return _denied("File access");
    const { path: folderPath, error } = _resolvePathArg(folderArg);
    if (error) return { success: false, error };
    try {
      const path = require("path");
      const items = boundary.readdir(folderPath);
      const result = items.map((item) => {
        const fullPath = path.join(folderPath, item);
        const stat = boundary.stat(fullPath);
        return { name: item, isDirectory: stat.isDirectory(), size: stat.size };
      });
      return { success: true, items: result };
    } catch (e) {
      return _ipcFail(e);
    }
  });

  ipcMain.handle("browse-folder", async (event) => {
    const { dialog } = require("electron");
    try {
      const result = await dialog.showOpenDialog({ properties: ["openDirectory"] });
      if (result.canceled) return { success: false, cancelled: true };
      return { success: true, path: result.filePaths[0] };
    } catch (e) {
      return _ipcFail(e);
    }
  });
}

function _registerNativeHandlers({ ipcMain, checkSecurity, _handle, _safeOpenExternal }) {
  // ============================================
  // NATIVE PC TOOLS (Security Gated)
  // ============================================

  _handle("native-type-text");
  ipcMain.handle("native-type-text", async (event, { text, targetApp }) => {
    if (!checkSecurity("inputControl")) {
      logger.debug("[SECURITY] native-type-text BLOCKED");
      return { success: false, error: "🔒 Keyboard control disabled — enable in Security settings." };
    }
    if (!targetApp || targetApp.toLowerCase().includes("yoy")) {
      return { success: false, error: "Use normal chat for YOY" };
    }
    // D32-F001: never build a shell command from untrusted text.
    // The old "escape" (String(text).replace(/"/g, '`"').replace(/'/g, "''"))
    // was a PowerShell idiom, not a cmd.exe one — cmd.exe still saw the literal
    // double-quote, closed the "-quoted argument, and executed any following
    // `&`/`|` (violating the R05 contract locked in r05-url-injection-guard.test).
    // Text is now delivered through Electron's clipboard (no shell at all); the
    // only shell step left is the FIXED Ctrl+V paste, which interpolates nothing.
    const { exec } = require("child_process");
    try {
      const { clipboard } = require("electron");
      clipboard.writeText(String(text == null ? "" : text));
    } catch (e) {
      return { success: false, error: "Clipboard unavailable: " + ((e && e.message) || e) };
    }
    return new Promise((resolve) => {
      exec(
        "powershell -Command \"Add-Type -AssemblyName System.Windows.Forms; [System.Windows.Forms.SendKeys]::SendWait('^v')\"",
        { timeout: 5000, windowsHide: true },
        (err2) => resolve(err2 ? { success: false, error: err2.message } : { success: true }),
      );
    });
  });

  _handle("native-mouse-move", async (event, { x, y, targetApp }) => {
    if (!checkSecurity("inputControl")) {
      return { success: false, error: "🔒 Mouse control disabled — enable in Security settings." };
    }
    // R05-F002: interpolate integers only — raw ${x} allowed code injection.
    const nx = Number.parseInt(x, 10);
    const ny = Number.parseInt(y, 10);
    if (!Number.isFinite(nx) || !Number.isFinite(ny)) {
      return { success: false, error: "x/y must be integers" };
    }
    const { exec } = require("child_process");
    return new Promise((resolve) => {
      exec(
        `powershell -Command "Add-Type -AssemblyName System.Windows.Forms; [System.Windows.Forms.Cursor]::Position = New-Object System.Drawing.Point(${nx},${ny})"`,
        { timeout: 5000, windowsHide: true },
        (error) => resolve(error ? { success: false, error: error.message } : { success: true }),
      );
    });
  });

  ipcMain.handle("native-open-url", async (event, url) => {
    if (!checkSecurity("openUrls")) {
      return { success: false, error: "🔒 URL opening disabled — enable in Security settings." };
    }
    // R05-F001: no shell interpolation — scheme-gated openExternal (same fix as open-url)
    return _safeOpenExternal(url);
  });
}

function _registerClipboardHandlers({ ipcMain, checkSecurity, _handle }) {
  // [DEBT-1114] ONE clipboard-write mechanism (3 channel names, was copied 3x).
  // [2026-11-23 00:30 Charles, ported from window-sandbox 4180a65ee] Reject non-string payloads explicitly: coercing an
  // object to "[object Object]" onto the user's clipboard is worse than telling the caller it was refused. The write is
  // awaited because Electron's clipboard API is promise-based.
  async function _writeClipboard(text) {
    const { clipboard } = require("electron");
    if (typeof text !== "string") return { success: false, error: "clipboard write expects a string" };
    await clipboard.writeText(text);
    return { success: true };
  }

  // [2026-11-23 00:30 Charles, ported from window-sandbox 4180a65ee] readText() can resolve to a Promise (Electron 45's
  // clipboard API is promise-based). Returning that inside an IPC payload fails structured clone with the useless message
  // "An object could not be cloned." — paste never worked and nothing said why. Await and normalise to a string.
  // [A4 row 186 2026-12-12] Restore the read gate that ff02b1235 (2026-08-06) dropped when it
  // extracted this handler out of src/main.js. The renderer Web API path
  // (navigator.clipboard.readText) is gated by the window-init permission handlers on
  // inputControl; without this gate the IPC path reads the clipboard with inputControl off
  // and in locked mode (18/18 probe rows, 0 checkSecurity calls), a side door around that gate.
  // Denial shape restored from main.js@ff02b1235^ (lines 9042-9050).
  ipcMain.handle("native-clipboard-get", async () => {
    // Guarded: a throw inside an async ipcMain.handle becomes an uncaught renderer rejection with no user feedback.
    if (!checkSecurity("inputControl")) {
      logger.debug("[SECURITY] native-clipboard-get BLOCKED");
      return { success: false, error: "🔒 Clipboard access disabled." };
    }
    try {
      const { clipboard } = require("electron");
      const _raw = await clipboard.readText();
      return { success: true, text: typeof _raw === "string" ? _raw : String(_raw ?? "") };
    } catch (e) {
      return { success: false, error: `clipboard read failed: ${e?.message || e}` };
    }
  });

  ipcMain.handle("native-clipboard-set", async (event, text) => _writeClipboard(text));

  _handle("set-clipboard", async (event, text) => _writeClipboard(text));

  _handle("clipboard-write-powershell", async (event, text) => _writeClipboard(text));
}

module.exports = { register };
