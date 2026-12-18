const logger = require("./runtime/logger.js");
const startupTiming = require("./runtime/startup-timing.js");
// [AME C70 2026-10-19] createWindow extracted from main.js L2113-2656 @ 6d5d8d31
// Same-dir placement (src/) — all relative requires byte-verbatim & resolvable (A9 proof in r72 G9).
// Host contract (C63 ctx playbook): caller passes windowInitCtx; main.js top-level `let mainWindow`
// stays the single source of truth (get+set accessor; 2 in-zone writes, 56 outside readers untouched).
// Electron main-process module — changes here need an app restart to take effect.
// Transforms (AST-guided, string/comment/property-safe): +ctx signature; 101 identifier swaps -> ctx.X (census in r72 G5). Round-trip: r72 G1.
// [debt 2026-11-14] Single owner for the 3 fire-and-forget executeJavaScript swallows;
// bounded 200-char trail, log-only, never throws (the old handlers were silent).
function _execJsTrail(site, e) {
  logger.warn(
    `[window-init] executeJavaScript failed (${site}):`,
    String((e && e.message) || e).slice(0, 200),
  );
}

/**
 * Is this instance a headless support worker?
 *
 * [2026-11-18 Boss] "sub agents 應該係 headless…佢哋唔應該畀 user 見到". The env var is authoritative because
 * HQ_CONFIG only carries a whitelisted subset of the build config; the config key stays as a convenience.
 * One helper, because the same test is needed for the window, the taskbar and the tray icon - three copies of the
 * condition is how the tray got missed the first time.
 */
function _isHeadless(ctx) {
  return process.env.YOY_HEADLESS === "1" || (ctx.HQ_CONFIG && ctx.HQ_CONFIG.headless === true);
}

async function createWindow(ctx) {
  // [support-tier 2026-11-15] Headless support agents must never present a window.
  // A support worker exists to be driven by its main agent; a visible window (or a dock icon)
  // is noise the user cannot act on and makes a parallel fleet look like a pile of stray
  // chatrooms. The renderer still runs, so CDP works and the agent thinks normally — only the
  // presentation is suppressed. Enabled by HQ_CONFIG.headless === true.
  // HQ_CONFIG only carries a whitelisted subset of the build config, so an unknown key like
  // "headless" can be dropped on the way in. The environment variable is authoritative and
  // survives that filtering; the config key is kept as a convenience.
  const _headless = _isHeadless(ctx);
  _wiHideDockIfHeadless(_headless);
  _wiLogDevPaths(ctx);
  _wiCreateBrowserWindow(ctx);
  _wiInstallNavigationGuards(ctx);
  _wiInstallShowWhenPainted(ctx, _headless);
  if (!(await _wiLoadUi(ctx))) return;
  _wiHardenSession(ctx);
  _wiInstallContextMenu(ctx);
  _wiInstallRendererDiagnostics(ctx);
  _wiRegisterShortcutsLazily(ctx, _headless);
  _wiWireRendererHealth(ctx);
  // Initial heartbeat — window created successfully
  ctx.nerveBus.heartbeat("electron-window", { event: "created" });
  _wiStartWindowLivenessProbe(ctx);
}

/**
 * [win-sync w1147] Window liveness probe.
 *
 * Before this, nothing ever re-heartbeated "electron-window": the bus's stale checker flipped it to DEGRADED
 * 90s after boot and the degradation switch turned that into L6 for the REST OF THE SESSION — so every lane
 * sat in Emergency Mode with no path back. The window is not a tool dependency (Telegram lanes reply while the
 * desktop UI is dead), so it must never gate the toolset; but its health still has to be reported honestly.
 * This probe is the honest half: a 45s heartbeat while the shell is alive, a `gone` detail when the
 * webContents is crashed or destroyed, and it stops with the window. Failures are bounded and logged once.
 */
function _wiStartWindowLivenessProbe(ctx) {
  const timer = setInterval(() => {
    try {
      const w = ctx.mainWindow;
      if (!w || w.isDestroyed()) {
        clearInterval(timer);
        return;
      }
      const wc = w.webContents;
      const gone = !wc || wc.isDestroyed() || (typeof wc.isCrashed === "function" && wc.isCrashed());
      ctx.nerveBus.heartbeat("electron-window", gone ? { event: "gone" } : { event: "alive" });
    } catch (e) {
      console.warn("[window-init] liveness probe stopped:", String((e && e.message) || e).slice(0, 160));
      clearInterval(timer);
    }
  }, 45000);
  if (timer.unref) timer.unref();
  ctx.mainWindow.once("closed", () => clearInterval(timer));
}

// [debt L436 2026-11-20] verbatim relocation from createWindow — owner: headless dock-icon policy (T2-BR)
function _wiHideDockIfHeadless(_headless) {
  // [T2-BR 2026-11-16] A headless worker must not put an icon in the Dock either.
  //
  // Boss, looking at the Grace/Hugo machines: "I see a lot of YOY agent logos opened under the
  // iOS dock". Suppressing the window is not enough - macOS shows a Dock icon for every Electron app
  // unless the app hides itself (or ships LSUIElement). A stack of identical YOY icons makes a parallel
  // fleet look like the user accidentally launched the app eight times, and invites them to "close"
  // workers that are supposed to be invisible back-end processes.
  //
  // dock.hide() is macOS-only and must run after ready; on Windows/Linux it is absent, hence the guard.
  if (_headless) {
    try {
      const electron = require("electron");
      if (electron.app && electron.app.dock && typeof electron.app.dock.hide === "function") {
        electron.app.dock.hide();
        logger.debug("[Window] headless: dock icon hidden");
      }
    } catch (e) {
      // Never let presentation policy break boot; trail it instead of throwing.
      logger.debug(`[Window] headless dock hide skipped: ${e && e.message}`);
    }
  }
}

// [debt L436 2026-11-20] verbatim relocation from createWindow — owner: dev-mode path logging (P0)
function _wiLogDevPaths(ctx) {
  // [P0] Only log dev paths - hide in production for self-contained look
  if (process.env.YOY_DEV_MODE === "1" || process.argv.includes("--dev")) {
    logger.debug("[DEV] __dirname:", __dirname);
    logger.debug("[DEV] preload path:", ctx.path.join(__dirname, "preload.js"));
    logger.debug("[DEV] html path:", ctx.path.join(__dirname, "renderer", "index.html"));
  }
}

// [debt L436 2026-11-20] verbatim relocation from createWindow — owner: BrowserWindow construction + menu/taskbar policy
function _wiCreateBrowserWindow(ctx) {
  // Create window
  global.YOY_MAIN_WINDOW_REF = null; // set after creation — v1.5.213 config-saved broadcast
  ctx.mainWindow = new ctx.BrowserWindow({
    width: 1200,
    height: 800,
    x: 100,
    y: 100,
    minWidth: 400,
    minHeight: 500,
    frame: true,
    autoHideMenuBar: process.platform !== "darwin", // [Fix 14Oct2026] no default Electron menu bar (File/Edit/View/Window/Help) on Windows/Linux — macOS keeps native menu per HIG
    show: false,
    // [2026-11-18 Boss] a headless support worker must not occupy a taskbar slot either. dock.hide() is
    // macOS-only, so the Windows/Linux equivalent is decided at creation time.
    skipTaskbar: _isHeadless(ctx),
    backgroundColor: "#F8FAFC", // near-white — avoids pure-white GPU compositor artifact
    paintWhenInitiallyHidden: true, // ensure renderer paints even while show:false
    icon: ctx.path.join(__dirname, "renderer", process.platform === "darwin" ? "icon-mac.png" : "icon.ico"),
    title: ctx.QA_MODE ? "YOY - AI Agent [QA MODE]" : "YOY - AI Agent",
    webPreferences: {
      preload: ctx.path.join(__dirname, "preload.js"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
      spellcheck: true, // v1.5.86: Enable native OS spellcheck
    },
  });
  // [Fix 14Oct2026] Hide default Electron menu bar on Windows/Linux.
  // Alt key still reveals it (Windows standard). macOS keeps native menu.
  if (process.platform !== "darwin") {
    ctx.mainWindow.setMenuBarVisibility(false);
  }

  global.YOY_MAIN_WINDOW_REF = ctx.mainWindow;

  logger.debug("BrowserWindow created");
}

// [debt L436 2026-11-20] verbatim relocation from createWindow — owner: R05 external-link navigation guards
function _wiInstallNavigationGuards(ctx) {
  // ── External link guard ──────────────────────────────────────────────────
  // Prevent ALL in-app navigation. Clicked links must open in the user's
  // default browser via shell.openExternal — never inside Electron.
  // R05-F001 (2026-10-11): both guards used to hand ARBITRARY schemes to
  // shell.openExternal (javascript:, smb://, x-apple.systempreferences:, …).
  // They now share the same http/https allowlist as the IPC route, and in-app
  // file: navigation must additionally stay inside the app directory.
  const { isSafeExternalUrl, isAppFileUrl } = require("./runtime/safe-open");
  const _appRoot = __dirname;
  const _appFileUrl = (url) => isAppFileUrl(url, _appRoot);
  ctx.mainWindow.webContents.on("will-navigate", (event, url) => {
    if (_appFileUrl(url)) return; // legit in-app page — allow
    event.preventDefault();
    if (isSafeExternalUrl(url)) {
      ctx.shell.openExternal(url).catch((e) => console.warn("[Window] openExternal failed:", e?.message || e));
    } else {
      console.warn("[Security] Blocked in-app navigation to unsafe scheme:", String(url).slice(0, 120));
    }
  });
  ctx.mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (isSafeExternalUrl(url)) {
      ctx.shell.openExternal(url).catch((e) => console.warn("[Window] openExternal failed:", e?.message || e));
    } else {
      console.warn("[Security] Blocked window.open to unsafe scheme:", String(url).slice(0, 120));
    }
    return { action: "deny" }; // deny = don't open inside Electron
  });
}

// [debt L436 2026-11-20] verbatim relocation from createWindow — owner: white-screen rAF flush + show policy
// [debt L253 2026-11-20] single owner of "the user can see the window" bookkeeping:
// marks the startup-budget milestone once and starts the bounded chat-input probe.
// Fire-and-forget, never throws, never gates the show path.
let _wiChatProbeStarted = false;
function _wiMarkWindowShown(ctx) {
  startupTiming.mark("windowShown");
  if (_wiChatProbeStarted) return;
  if (!ctx.mainWindow || ctx.mainWindow.isDestroyed()) return;
  _wiChatProbeStarted = true;
  startupTiming
    .watchChatInput(ctx.mainWindow.webContents, startupTiming.getStartupTiming())
    .catch((e) => logger.warn("[window-init] chat-input probe failed:", String(e?.message || e).slice(0, 200)));
}

function _wiInstallShowWhenPainted(ctx, _headless) {
  // ── White-screen fix (CPU software renderer) ────────────────────────────
  // Hardware acceleration is disabled to prevent GPU process SIGKILL crashes.
  // SwiftShader (CPU) renders frames but doesn't auto-present to NSWindow surface.
  // Fix: executeJavaScript rAF flush forces CPU compositor output to screen.
  // Runs on EVERY did-finish-load so renderer reloads after network/GPU events
  // also repaint correctly. _windowShown gates mainWindow.show() only — not the flush.
  let _windowShown = false;
  async function _showWhenPainted() {
    if (!ctx.mainWindow || ctx.mainWindow.isDestroyed()) return;
    const needsShow = !_windowShown;
    try {
      await ctx.mainWindow.webContents.executeJavaScript(`
        new Promise(resolve => {
          document.documentElement.style.overflow = 'hidden';
          requestAnimationFrame(() => {
            document.documentElement.style.overflow = '';
            requestAnimationFrame(resolve);
          });
        })
      `);
    } catch (e) {
      /* renderer mid-reload — still proceed */
      console.warn("[Window] rAF repaint flush skipped:", e?.message || e);
    }
    if (!ctx.mainWindow || ctx.mainWindow.isDestroyed()) return;
    if (needsShow && !_headless) {
      _windowShown = true;
      ctx.mainWindow.show();
      ctx.mainWindow.focus();
      _wiMarkWindowShown(ctx);
      logger.debug("[MAIN] Window shown after rAF repaint flush");
    } else if (_headless) {
      logger.debug("[MAIN] headless support agent — window intentionally never shown");
    } else {
      // Window already shown but renderer reloaded — just log the repaint
      logger.debug("[MAIN] Post-reload rAF flush complete");
    }
  }

  ctx.mainWindow.once("ready-to-show", () => {
    setTimeout(() => ctx.autoSetupLocalAI(ctx.mainWindow), 4000);
  });

  // "on" not "once" — re-flush after GPU-crash renderer reloads too
  ctx.mainWindow.webContents.on("did-finish-load", () => {
    setTimeout(_showWhenPainted, 400); // wait for DOMContentLoaded JS to finish
    setTimeout(_showWhenPainted, 1500); // retry if first didn't stick
  });

  // Re-flush on focus — handles compositor state lost when other apps steal focus
  ctx.mainWindow.on("focus", () => {
    if (!ctx.mainWindow || ctx.mainWindow.isDestroyed()) return;
    ctx.mainWindow.webContents
      .executeJavaScript("requestAnimationFrame(() => requestAnimationFrame(() => {}))")
      .catch((e) => _execJsTrail("focus-reflush", e));
  });

  // Hard fallback — force show after 5s regardless (skipped for headless support agents)
  setTimeout(() => {
    if (_headless) return;
    if (_windowShown || !ctx.mainWindow || ctx.mainWindow.isDestroyed()) return;
    _windowShown = true;
    ctx.mainWindow.show();
    ctx.mainWindow.focus();
    _wiMarkWindowShown(ctx);
    console.log("[MAIN] Window shown via 5s fallback");
  }, 5000);
}

// [debt L436 2026-11-20] verbatim relocation from createWindow — owner: UI load + loadURL fallback + destroyed guards
async function _wiLoadUi(ctx) {
  // Load the YOY UI â€" loads main UI directly (auth handled at renderer level)
  let htmlPath;
  htmlPath = ctx.path.join(__dirname, "renderer", "index.html");
  if (!ctx.fs.existsSync(htmlPath)) {
    htmlPath = ctx.path.join(__dirname, "renderer", "YOY-simple.html");
  }
  logger.debug("Loading HTML from:", htmlPath);

  // Load file — fallback to loadURL if loadFile fails
  // Guard: a destroyed window/webContents makes loadFile/loadURL throw
  // "Object has been destroyed". That surfaced as an unhandled rejection and
  // killed the entire main process. Bail out cleanly instead of dying.
  if (!ctx.mainWindow || ctx.mainWindow.isDestroyed() || !ctx.mainWindow.webContents || ctx.mainWindow.webContents.isDestroyed()) {
    console.log("[MAIN] Window destroyed before load - aborting createWindow (no crash)");
    return false;
  }
  try {
    await ctx.mainWindow.loadFile(htmlPath);
    logger.debug("HTML loaded successfully via loadFile");
  } catch (loadErr) {
    console.log("loadFile failed, trying loadURL:", loadErr.message);
    if (!ctx.mainWindow || ctx.mainWindow.isDestroyed() || !ctx.mainWindow.webContents || ctx.mainWindow.webContents.isDestroyed()) {
      console.log("[MAIN] Window destroyed during load - skipping loadURL fallback (no crash)");
    } else {
      try {
        await ctx.mainWindow.loadURL("file://" + htmlPath);
        console.log("HTML loaded successfully via loadURL fallback");
      } catch (urlErr) {
        console.log("loadURL also failed:", urlErr.message);
      }
    }
  }

  ctx.mainWindow.on("closed", () => {
    ctx.mainWindow = null;
  });
  return true;
}

// [debt L436 2026-11-20] verbatim relocation from createWindow — owner: spellcheck setup + electron permission gates
function _wiHardenSession(ctx) {
  // ── Spellcheck Setup ──────────────────────────────────────────────────────
  // Must set dictionary download path BEFORE setting languages so Electron
  // knows where to download Hunspell dictionaries for suggestions.
  const spellDictPath = ctx.path.join(ctx.app.getPath("userData"), "dictionaries");
  try {
    ctx.fs.mkdirSync(spellDictPath, { recursive: true });
  } catch (mkdirErr) {
    console.warn("[Spellcheck] Dictionary dir mkdir failed:", mkdirErr.message);
  }
  // Guard: not available in all Electron versions
  try {
    if (typeof ctx.mainWindow.webContents.session.setSpellCheckerDictionaryDownloadPath === "function") {
      ctx.mainWindow.webContents.session.setSpellCheckerDictionaryDownloadPath(spellDictPath);
      logger.debug("[Spellcheck] Dictionary download path:", spellDictPath);
    } else {
      console.log("[Spellcheck] setSpellCheckerDictionaryDownloadPath not available — skipping");
    }
  } catch (spellErr) {
    console.log("[Spellcheck] Dictionary path setup skipped:", spellErr.message);
  }

  // Set spellchecker language — en-US only, no fallback
  // NOTE: On macOS, Electron uses OS spellcheck for red underlines but
  // Hunspell for dictionarySuggestions. Must set language to get BOTH.
  try {
    ctx.mainWindow.webContents.session.setSpellCheckerLanguages(["en-US"]);
    logger.debug("[Spellcheck] Language set: en-US");
  } catch (e) {
    console.warn("[Spellcheck] Could not set language:", e.message);
  }

  // ── Electron permission gate ────────────────────────────────────────────────
  // Blocks Web API permission prompts (clipboard-read, camera, microphone, etc.)
  // according to YOY security settings. Without this, navigator.clipboard.readText()
  // and other Web APIs show OS-level permission dialogs that bypass the security gate.
  // [A2 scope fix] deviceSemantics is hoisted to _wiHardenSession scope because BOTH
  // handlers below consume it: the REQUEST handler decides camera/media requests and
  // the CHECK handler answers permission *queries* (cached permissions). It used to
  // live inside the REQUEST handler only, so the CHECK handler threw ReferenceError
  // on any media query — caught by a2-gate-ui-wiring.test.js on its first run.
  const deviceSemantics = require("./shared/security-device-semantics");
  ctx.mainWindow.webContents.session.setPermissionRequestHandler((webContents, permission, callback, details) => {
    const sec = ctx.loadConfig().security || {};

    // Always allow notifications (used internally by YOY UI)
    if (permission === "notifications") {
      callback(true);
      return;
    }

    // Clipboard read: only allow when inputControl is explicitly enabled
    if (permission === "clipboard-read" || permission === "clipboardRead") {
      const allowed = !sec.lockedMode && sec.inputControl === true;
      if (!allowed) console.log("[SECURITY] clipboard-read permission DENIED (inputControl not enabled)");
      callback(allowed);
      return;
    }

    // Camera/microphone: mic is ON by default — user must explicitly disable in Security settings.
    // Voice is a basic feature and must NOT be gated by lockedMode (that's for shell/file/browser).
    // A2 settings:security-toggle-effect — gate consumes the SHARED semantics module
    // (src/shared/security-device-semantics.js) so the Settings UI checkboxes and
    // this gate can never drift apart. Semantics frozen: camera opt-in, mic opt-out.
    // (declaration hoisted to _wiHardenSession scope — see comment above the gate)
    if (permission === "media") {
      const kinds = details?.mediaTypes ? details.mediaTypes : [];
      if (kinds.includes("video")) {
        const camAllowed = deviceSemantics.cameraAllowed(sec); // default OFF — only allowed if explicitly enabled in Security
        if (!camAllowed)
          logger.debug(
            "[SECURITY] camera permission DENIED (disabled in Security settings — enable Privacy & Voice → Camera)",
          );
        callback(camAllowed);
        return;
      }
      if (kinds.includes("audio")) {
        const allowed = deviceSemantics.micAllowed(sec); // default true — only blocked if explicitly set false
        if (!allowed) console.log("[SECURITY] microphone permission DENIED (disabled in Security settings)");
        callback(allowed);
        return;
      }
    }

    // Block all other unrecognised permission requests by default (secure default)
    console.log(`[SECURITY] Permission '${permission}' DENIED by default`);
    callback(false);
  });

  // Also set permission CHECK handler (for permissions already cached)
  ctx.mainWindow.webContents.session.setPermissionCheckHandler((webContents, permission, requestingOrigin, details) => {
    const sec = ctx.loadConfig().security || {};
    if (permission === "clipboard-read" || permission === "clipboardRead") {
      return !sec.lockedMode && sec.inputControl === true;
    }
    if (permission === "notifications") return true;
    // Microphone: ON by default (not gated by lockedMode)
    if (permission === "media" || permission === "microphone" || permission === "audioCapture") {
      return deviceSemantics.micAllowed(sec);
    }
    return false; // deny by default
  });
  // ────────────────────────────────────────────────────────────────────────────

}

// [debt L436 2026-11-20] verbatim relocation from createWindow — owner: v1.5.86 context menu (spellcheck/reply/copy)
function _wiInstallContextMenu(ctx) {
  // v1.5.86: Enhanced right-click context menu with spellcheck, reply-to, and copy
  const { Menu, session: electronSession, app: electronApp } = require("electron");
ctx.mainWindow.webContents.on("context-menu", (event, params) => {
    const menuItems = [];

    // Diagnostic: log spellcheck params to help debug empty suggestions
    if (params.misspelledWord) {
      logger.debug(
        "[Spellcheck] Misspelled:",
        params.misspelledWord,
        "| Suggestions:",
        params.dictionarySuggestions?.length || 0,
        "| Suggestions list:",
        JSON.stringify(params.dictionarySuggestions || []),
      );
    }

    // 1. Spelling suggestions (if misspelled word detected)
    if (params.misspelledWord && params.dictionarySuggestions && params.dictionarySuggestions.length > 0) {
      for (const suggestion of params.dictionarySuggestions.slice(0, 5)) {
        menuItems.push({
          label: suggestion,
          click: () => ctx.mainWindow.webContents.replaceMisspelling(suggestion),
        });
      }
      menuItems.push({ type: "separator" });
      // Add to dictionary option
      menuItems.push({
        label: `Add "${params.misspelledWord}" to dictionary`,
        click: () => ctx.mainWindow.webContents.session.addWordToSpellCheckerDictionary(params.misspelledWord),
      });
      menuItems.push({ type: "separator" });
    } else if (params.misspelledWord) {
      // Misspelled but no suggestions
      menuItems.push({ label: "No spelling suggestions", enabled: false });
      menuItems.push({
        label: `Add "${params.misspelledWord}" to dictionary`,
        click: () => ctx.mainWindow.webContents.session.addWordToSpellCheckerDictionary(params.misspelledWord),
      });
      menuItems.push({ type: "separator" });
    }

    // 2. Editable field actions (input, textarea, contenteditable)
    if (params.isEditable) {
      menuItems.push({ role: "undo" }, { role: "redo" }, { type: "separator" });
      menuItems.push({ role: "cut" }, { role: "copy" }, { role: "paste" }, { type: "separator" });
      menuItems.push({ role: "selectAll" });
    } else if (params.selectionText) {
      // 3. Text selection on non-editable content (message bubbles, etc.)
      menuItems.push({ role: "copy" });
      menuItems.push({ type: "separator" });

      // Copy message text (sends JS to extract full bubble text)
      menuItems.push({
        label: "📋 Copy Full Message",
        click: () => {
          ctx.mainWindow.webContents
            .executeJavaScript(`
            (function() {
              const sel = window.getSelection();
              if (sel.rangeCount > 0) {
                let node = sel.anchorNode;
                while (node && !node.classList?.contains('message-bubble')) {
                  node = node.parentElement;
                }
                if (node) {
                  (window._writeClipboard || (t => navigator.clipboard.writeText(t)))(node.innerText || node.textContent);
                }
              }
            })();
          `)
            .catch((e) => _execJsTrail("copy-selection", e));
        },
      });

      // Reply-to: quote selected text into input
      menuItems.push({
        label: "↩️ Reply to this",
        click: () => {
          const quoteText = params.selectionText.substring(0, 500);
          ctx.mainWindow.webContents
            .executeJavaScript(`
            (function() {
              const input = document.getElementById('message-input');
              if (input) {
                const quote = ${JSON.stringify("> " + quoteText.replace(/\n/g, "\n> ") + "\n\n")};
                input.value = quote + input.value;
                input.focus();
                input.setSelectionRange(input.value.length, input.value.length);
                // Show visual reply indicator
                let indicator = document.getElementById('reply-indicator');
                if (!indicator) {
                  indicator = document.createElement('div');
                  indicator.id = 'reply-indicator';
                  indicator.style.cssText = 'padding:6px 12px;background:var(--bg);border-left:3px solid var(--primary);margin:0 16px 4px;border-radius:0 8px 8px 0;font-size:12px;color:var(--gray);display:flex;justify-content:space-between;align-items:center;';
                  input.parentElement.insertBefore(indicator, input);
                }
                const preview = ${JSON.stringify(quoteText.substring(0, 80))} + (${quoteText.length} > 80 ? '...' : '');
                indicator.innerHTML = '↩️ Replying: <em>' + preview.replace(/</g,'&lt;') + '</em> <span style="cursor:pointer;padding:2px 6px;" onclick="this.parentElement.remove();document.getElementById(\\'message-input\\').value=document.getElementById(\\'message-input\\').value.replace(/^>.*\\\\n\\\\n/s,\\'\\')">&times;</span>';
              }
            })();
          `)
            .catch((e) => _execJsTrail("reply-quote", e));
        },
      });
    } else {
      // 4. Default: right-click on empty area or non-text element
      menuItems.push({ role: "selectAll" });
      menuItems.push({ role: "copy" });
    }

    // 5. Always add inspect element in dev mode
    if (process.env.NODE_ENV === "development" || process.argv.includes("--dev")) {
      menuItems.push({ type: "separator" });
      menuItems.push({
        label: "Inspect Element",
        click: () => ctx.mainWindow.webContents.inspectElement(params.x, params.y),
      });
    }

    if (menuItems.length > 0) {
      Menu.buildFromTemplate(menuItems).popup();
    }
  });
}

// [debt L436 2026-11-20] verbatim relocation from createWindow — owner: did-fail-load + renderer console trails
function _wiInstallRendererDiagnostics(ctx) {
ctx.mainWindow.webContents.on("did-fail-load", (event, errorCode, errorDescription) => {
    console.error("[MAIN] Load failed:", errorCode, errorDescription);
    ctx.nerveBus.error("electron-window", `Load failed: ${errorCode} ${errorDescription}`);
  });
  // Debug: capture renderer console warnings/errors (cross-platform — no hardcoded /tmp/ paths)
  // [2026-09-12] Consolidated: single handler, correct WARN/ERROR tagging (level 2=warn, 3=error).
  // Old duplicate handler #1 wrote warnings via console.error → mislabeled as ERROR in main.log.
  ctx.mainWindow.webContents.on("console-message", (event, level, message, line, sourceId) => {
    if (level >= 2) {
      const tag = level === 3 ? "❌ ERROR" : "⚠️ WARN";
      const entry = `[Renderer:${tag}] ${message} (${sourceId}:${line})`;
      if (level === 3) console.error(entry);
      else console.warn(entry);
    }
  });
}

// [debt L436 2026-11-20] verbatim relocation from createWindow — owner: v1.6.1 lazy global shortcut registration
function _wiRegisterShortcutsLazily(ctx, _headless) {
  // [v1.6.1] LAZY GLOBAL SHORTCUT REGISTRATION
  // On macOS, globalShortcut.register() creates a CGEventTap which triggers the
  // Accessibility/Input Monitoring permission prompt. By deferring registration
  // until the window is focused (not at startup), we avoid the prompt on every launch.
  // Shortcuts are registered on first window focus or after 3 seconds, whichever comes first.
  let _shortcutsRegistered = false;
  function registerGlobalShortcuts() {
    if (_shortcutsRegistered) return;
    _shortcutsRegistered = true;
    try {
      // Register global shortcut: Ctrl+Shift+S to capture and send screenshot to Telegram
      ctx.globalShortcut.register("CommandOrControl+Shift+S", async () => {
        logger.debug("Screenshot shortcut triggered");
        if (!ctx.checkSecurity("screenCapture")) {
          logger.debug("[SECURITY] Screenshot shortcut BLOCKED - screenCapture not enabled");
          return;
        }
        try {
          const { desktopCapturer } = require("electron");
          const config = ctx.loadConfig();
          const telegram = config.channel;

          if (!telegram?.botToken || !telegram.chatId || telegram.enabled === false) {
            logger.debug("Telegram not configured for screenshot");
            return;
          }

          const sources = await desktopCapturer.getSources({
            types: ["screen"],
            thumbnailSize: { width: 1920, height: 1080 },
          });
          if (sources.length > 0) {
            const imageBuffer = sources[0].thumbnail.toPNG();

            const formData = new FormData();
            formData.append("chat_id", telegram.chatId);
            formData.append("photo", new Blob([imageBuffer]), "screenshot.png");
            formData.append("caption", "📸 YOY Screenshot - " + new Date().toLocaleString());

            const url = `https://api.telegram.org/bot${telegram.botToken}/sendPhoto`;
            const response = await fetch(url, { signal: AbortSignal.timeout(60000),  method: "POST", body: formData });
            const data = await response.json();
            console.log("Screenshot sent:", data.ok ? "SUCCESS" : "FAILED");
          }
        } catch (e) {
          console.log("Screenshot error:", e.message);
        }
      });

      // [debt 2026-11-14] Single owner for the 3 duplicated shortcut handlers; error
      // strings preserved byte-for-byte so existing log grep patterns keep matching.
      const _registerShortcut = (accelerator, channel, site, extra) =>
        ctx.globalShortcut.register(accelerator, () => {
          try {
            if (ctx.mainWindow && !ctx.mainWindow.isDestroyed()) {
              // headless support agents stay invisible even when a shortcut fires
              if (!_headless) ctx.mainWindow.show();
              ctx.mainWindow.webContents.send(channel);
              if (extra) logger.debug(extra);
            }
          } catch (e) {
            console.log(`[${site}] Shortcut ${channel} error:`, e.message);
          }
        });
      // Ctrl+Shift+N: New chat
      _registerShortcut("CommandOrControl+Shift+N", "new-chat", "P0");
      // Ctrl+Shift+,: Open settings
      _registerShortcut("CommandOrControl+Shift+,", "open-settings", "P0");
      // Ctrl+Shift+B: Quick Bug Report overlay
      _registerShortcut(
        "CommandOrControl+Shift+B",
        "open-beta-report",
        "Beta",
        "[Beta] Quick report shortcut triggered",
      );
    } catch (e) {
      console.error("[Main] Global shortcut registration error:", e.message);
    }
  }

  // Register shortcuts after window gains focus (user is actively using YOY)
  ctx.mainWindow.once("focus", () => setTimeout(registerGlobalShortcuts, 500));
  // Fallback: register after 3 seconds even without focus
  setTimeout(() => {
    if (!_shortcutsRegistered) registerGlobalShortcuts();
  }, 3000);

  // macOS: subscribe to accessibility permission changes — re-register when granted
  if (process.platform === "darwin" && ctx.systemPreferences && ctx.systemPreferences.subscribeNotification) {
    try {
      ctx.systemPreferences.subscribeNotification("com.apple.accessibility.api", () => {
        _shortcutsRegistered = false;
        registerGlobalShortcuts();
      });
    } catch (subErr) {
      console.warn("[Shortcuts] Accessibility change subscription failed:", subErr.message);
    }
  }
}

// [debt L436 2026-11-20] verbatim relocation from createWindow — owner: nerve registration + renderer recovery + GPU persistence
function _wiWireRendererHealth(ctx) {
  // ── Nerve System: Electron window health monitoring ──────────────────────
  ctx.nerveBus.register("electron-window", { type: "process", critical: true, recovery: "restart" });

  // [Renderer recovery] A dead renderer keeps painting its last frame while the main
  // process carries on — the window looks frozen, and nothing else in the app notices
  // (Telegram keeps replying, memory keeps persisting). Reload it, bounded, instead of
  // only logging. Logic + budget: runtime/renderer-recovery.js.
  const { createRendererRecovery } = require("./runtime/renderer-recovery");
  const rendererRecovery = createRendererRecovery({
    isAlive: () => !!ctx.mainWindow && !ctx.mainWindow.isDestroyed(),
    reload: () => {
      if (ctx.mainWindow && !ctx.mainWindow.isDestroyed()) ctx.mainWindow.webContents.reload();
    },
    afterReload: (reason) => {
      const notice = `Desktop view recovered after a renderer crash (${reason}) — chat history is intact.`;
      logger.debug(`[Recovery] ${notice}`);
      try {
        ctx.mainWindow.webContents.once("did-finish-load", () => {
          try {
            ctx.mainWindow.webContents.send("system-notice", { text: notice, level: "warn" });
          } catch (e) {
            console.warn("[Recovery] could not deliver the recovery notice:", e.message);
          }
        });
      } catch (e) {
        console.warn("[Recovery] could not attach the recovery notice:", e.message);
      }
    },
    onGiveUp: (reason) => {
      console.error(`[Recovery] Renderer unrecoverable (${reason}) — YOY needs a manual restart.`);
      try {
        ctx.nerveBus.error("electron-window", `Renderer unrecoverable: ${reason}`);
      } catch (e) {
        console.warn("[Recovery] nerveBus unreachable while reporting give-up:", e.message);
      }
    },
  });
  ctx.rendererRecovery = rendererRecovery;

  ctx.mainWindow.on("unresponsive", () => {
    console.error("[NERVE] Window became unresponsive");
    ctx.nerveBus.error("electron-window", "Renderer process unresponsive");
    rendererRecovery.handleUnresponsive();
  });
  ctx.mainWindow.on("responsive", () => {
    ctx.nerveBus.heartbeat("electron-window", { event: "responsive" });
    rendererRecovery.handleResponsive();
  });
  ctx.mainWindow.webContents.on("render-process-gone", (event, details) => {
    console.error("[NERVE] Renderer process gone:", details.reason, details.exitCode);
    ctx.nerveBus.error("electron-window", `Renderer crashed: ${details.reason} (exit ${details.exitCode})`);
    rendererRecovery.handleGone(details);
  });
  ctx.mainWindow.webContents.on("gpu-process-crashed", (event, details) => {
    console.error("[NERVE] GPU process crashed:", details?.message || "unknown");
    ctx.nerveBus.error("electron-window", `GPU crash: ${details?.message || "unknown"}`);
  });
  // ── R01 GPU recovery: after repeated GPU crashes, persist a software-render
  // fallback so the NEXT launch avoids the crash loop (see runtime/gpu-mode.js). ──
  ctx.app.on("child-process-gone", (event, details) => {
    if (details && details.type === "GPU") {
      try {
        const r = require("./runtime/gpu-mode").noteGpuCrash(ctx.app.getPath("userData"));
        console.error(
          `[MAIN] GPU process gone (reason=${details.reason}, exit=${details.exitCode}); crashes=${r.count}` +
            (r.persistedDisable ? " \u2192 software rendering on next launch" : "")
        );
      } catch (e) {
        console.error("[MAIN] GPU crash handler error:", e.message);
      }
    }
  });
}

module.exports = { createWindow };
