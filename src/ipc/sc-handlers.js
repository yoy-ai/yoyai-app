/**
 * Software Control (SC) + AppControl IPC Handlers — extracted from main.js (Wave 3)
 * Handles software/app discovery, connection, health checks, milestones, and trusted workflows.
 *
 * Dependencies passed in:
 *   { app, checkSecurity, loadConfig, saveConfig }
 */
const os = require("os");
const boundary = require("../runtime/util/boundary-fs");
const path = require("path");
const logger = require("../runtime/logger.js");
const { exec, execFile } = require("child_process");
const { writeFileAtomicSync } = require("../runtime/util/atomic-write");

// One owner for the 7 swallows that were hand-copied here (4 discovery probes +
// 3 popup-guard fail-opens): warn-once per site, 200-char trail. `*Trail` is the
// suffix audit-silent-catch.cjs credits for a same-file helper that really logs.
const _swallowedSites = new Set();
function _scTrail(site, e) {
  if (_swallowedSites.has(site)) return;
  _swallowedSites.add(site);
  logger.warn("[SC-SWALLOW] " + site + ": " + String((e && e.message) || e).slice(0, 200));
}

// One owner for the 7 hand-copied fail envelopes below (was 7 identical literals).
function _scFail(err) {
  return { ok: false, error: err.message };
}

// [2026-11-09 POPUP-GUARD] one owner for the 3 panes — was 3 hand-copied blocks,
// and those panes had zero guard (Settings erupted). Fail-open is intentional.
function _popupSuppressed(pane) {
  try {
    return !require("../runtime/permission-popup-guard").tryOpen(pane);
  } catch (e) {
    _scTrail("fail-open (optional): guard must never break the IPC — proceed unguarded", e);
    return false;
  }
}
const _suppressed = () => ({ ok: true, suppressed: true, note: "popup suppressed (kill-switch or 30-min rate limit)" });

// [fs owners 2026-11-16] every path below is app-owned: userData configs joined with
// literal filenames, runPS's own scratch file, or literal install roots. No renderer-,
// tool- or model-supplied string reaches fs here (rule stays ON for src/ipc/** by config).
const _readText = (p) => boundary.read(p, "utf8"); // single read owner, app-owned paths only
const _readdir = (p) => boundary.readdir(p); // literal install roots; sentinel catches stay at callers
const _unlinkScratch = (p) => boundary.unlinkCb(p, () => {}); // scratch written by runPS in this module; best-effort by owner contract

// ── Config helpers (local to SC module) ──────────────────────────────────────
function scCfgPath(app) {
  return path.join(app.getPath("userData"), "software-control.json");
}
function scWFPath(app) {
  return path.join(app.getPath("userData"), "trusted-workflows.json");
}

const OFFICE_EXES = { // [dedup 2026-11-16] these four were hand-copied in scanApps + checkHealth
  "microsoft-word": "WINWORD.EXE",
  "microsoft-excel": "EXCEL.EXE",
  "microsoft-outlook": "OUTLOOK.EXE",
  "microsoft-powerpoint": "POWERPNT.EXE",
};

function loadSCCfg(app) {
  try {
    const cfg = JSON.parse(_readText(scCfgPath(app)));
    if (!cfg || typeof cfg !== "object" || !cfg.connected)
      cfg.connected = {}; /* guard: sc.disconnect/healthCheck assume connected map [P3 FinalQA 2026-11-07] */
    return cfg;
  } catch {
    return { connected: {} };
  }
}
function saveSCCfg(app, c) {
  writeFileAtomicSync(scCfgPath(app), JSON.stringify(c, null, 2)); /* atomic [ame port 2026-11-01] */
}
function loadWFs(app) {
  try {
    return JSON.parse(_readText(scWFPath(app)));
  } catch {
    return [];
  }
}
function saveWFs(app, w) {
  writeFileAtomicSync(scWFPath(app), JSON.stringify(w, null, 2)); /* atomic [ame port 2026-11-01] */
}

// ── PowerShell runner (Windows) ──────────────────────────────────────────────
function runPS(script) {
  return new Promise((res, rej) => {
    const tmp = path.join(os.tmpdir(), `yoy-ps-${Date.now()}.ps1`);
    writeFileAtomicSync(tmp, script); /* atomic [ame port 2026-11-01] */
    exec(
      `powershell -ExecutionPolicy Bypass -NonInteractive -File "${tmp}"`,
      { windowsHide: true, timeout: 15000 },
      (err, out, stderr) => {
        _unlinkScratch(tmp);
        if (err) rej(new Error(stderr || err.message));
        else res(out.trim());
      },
    );
  });
}

// ── App scanner — cross-platform (Mac + Windows) ─────────────────────────────
// [2026-11-16] extracted verbatim from scanApps (self-contained, mutates only `found`):
// scanApps cognitive complexity was 35 (cap 30) — it is now a platform dispatch.
function _scanAppsMac(found) {
  const appsDir = "/Applications";
  const macAppMap = {
    vscode: ["Visual Studio Code.app", "VSCode.app", "Code.app"],
    figma: ["Figma.app"],
    slack: ["Slack.app"],
    discord: ["Discord.app"],
    blender: ["Blender.app"],
    "obs-studio": ["OBS.app", "OBS Studio.app"],
    gimp: ["GIMP.app", "GIMP-2.10.app", "GIMP 2.app"],
    docker: ["Docker.app"],
    ollama: ["Ollama.app"],
    github: ["GitHub Desktop.app"],
    notion: ["Notion.app"],
    zoom: ["zoom.us.app"],
    "microsoft-outlook": ["Microsoft Outlook.app"],
    "microsoft-powerpoint": ["Microsoft PowerPoint.app"],
    sketch: ["Sketch.app"],
    "affinity-photo": ["Affinity Photo.app", "Affinity Photo 2.app"],
    xcode: ["Xcode.app"],
  };
  try {
    const installedApps = new Set(_readdir(appsDir).map((a) => a.toLowerCase()));
    const userAppsDir = path.join(os.homedir(), "Applications");
    try {
      _readdir(userAppsDir).forEach((a) => installedApps.add(a.toLowerCase()));
    } catch (e) {
      _scTrail("optional: ~/Applications is an extra probe — absence is not an error", e);
    }
    for (const [appId, names] of Object.entries(macAppMap)) {
      if (!found[appId] && names.some((n) => installedApps.has(n.toLowerCase()))) {
        found[appId] = { name: appId };
      }
    }
  } catch (e) {
    _scTrail("optional: probe failure = not-found — scanApps returns the found set", e);
  }
  return found;
}

async function scanApps() {
  const found = {};
  if (os.platform() === "darwin") return _scanAppsMac(found); // extracted 2026-11-16

  // ── Windows: existing scanner ─────────────────────────────────────────────
  if (os.platform() !== "win32") return found;

  const pf = process.env.ProgramFiles || "C:\\Program Files";
  const pf86 = process.env["ProgramFiles(x86)"] || "C:\\Program Files (x86)";
  const lcl = path.join(os.homedir(), "AppData", "Local");
  const roam = path.join(os.homedir(), "AppData", "Roaming");
  const prgs = path.join(lcl, "Programs");

  const exists = (p) => {
    try {
      return boundary.exists(p); // literal office roots (OFFICE_EXES) joined with literal exe names
    } catch {
      return false;
    }
  };

  const installedDirs = new Set();
  for (const base of [pf, pf86, prgs]) {
    try {
      _readdir(base).forEach((d) => installedDirs.add(d.toLowerCase()));
    } catch (e) {
      _scTrail("optional: unreadable install root — skip it, not an error", e);
    }
  }
  const inPF = (...names) => names.some((n) => [...installedDirs].some((d) => d.includes(n)));

  const dirMap = {
    gimp: ["gimp"],
    "obs-studio": ["obs studio", "obs-studio"],
    blender: ["blender foundation", "blender"],
    zoom: ["zoom"],
    figma: ["figma"],
    slack: ["slack"],
    vscode: ["visual studio code", "microsoft vs code"],
    autocad: ["autodesk"],
    photoshop: ["adobe"],
    illustrator: ["adobe"],
    "premiere-pro": ["adobe"],
    "after-effects": ["adobe"],
    lightroom: ["adobe"],
    indesign: ["adobe"],
    "microsoft-teams": ["microsoft teams", "teams"],
    "notepad-plus": ["notepad++"],
    "7zip": ["7-zip"],
    winrar: ["winrar"],
    vlc: ["videolan"],
    steam: ["steam"],
    sketchup: ["sketchup", "trimble sketchup"],
    rhino: ["rhino 8", "rhino 7", "rhino 6", "mcneel"],
    archicad: ["graphisoft", "archicad"],
    vectorworks: ["vectorworks"],
    "affinity-photo": ["affinity", "serif"],
  };
  for (const [appId, frags] of Object.entries(dirMap)) {
    if (!found[appId] && inPF(...frags)) found[appId] = { name: appId };
  }

  // Microsoft Office
  const officeRoots = [
    path.join(pf, "Microsoft Office", "root", "Office16"),
    path.join(pf86, "Microsoft Office", "root", "Office16"),
    path.join(pf, "Microsoft Office", "Office16"),
    path.join(pf86, "Microsoft Office", "Office16"),
  ];
  for (const [appId, exe] of Object.entries(OFFICE_EXES)) {
    if (!found[appId]) {
      for (const root of officeRoots) {
        if (exists(path.join(root, exe))) {
          found[appId] = { path: path.join(root, exe) };
          break;
        }
      }
    }
  }

  // User-level installs
  const userExes = {
    discord: [path.join(lcl, "Discord", "Update.exe")],
    spotify: [path.join(roam, "Spotify", "Spotify.exe"), path.join(lcl, "Microsoft", "WindowsApps", "Spotify.exe")],
    ollama: [path.join(lcl, "Programs", "Ollama", "ollama.exe"), path.join(pf, "Ollama", "ollama.exe")],
  };
  for (const [appId, paths] of Object.entries(userExes)) {
    if (!found[appId]) {
      const hit = paths.find((p) => exists(p));
      if (hit) found[appId] = { path: hit };
    }
  }

  return found;
}

// ── Health check (Windows) ───────────────────────────────────────────────────
async function checkHealth(appId, conn) {
  if (!conn) return { health: "not-connected" };
  try {
    const exeMap = {
      ...OFFICE_EXES, // dedup 2026-11-16: was 4 hand-copied entries
      zoom: "Zoom.exe",
      slack: "slack.exe",
      figma: "Figma.exe",
      "obs-studio": "obs64.exe",
      blender: "blender.exe",
      gimp: "gimp-2.10.exe",
      discord: "Discord.exe",
      "microsoft-teams": "Teams.exe",
      vscode: "Code.exe",
      autocad: "acad.exe",
    };
    const exe = exeMap[appId];
    if (exe) {
      await new Promise((res, rej) => {
        exec(`tasklist /FI "IMAGENAME eq ${exe}" /NH 2>nul`, { timeout: 5000 }, (err, out) => {
          out?.toLowerCase().includes(exe.toLowerCase()) ? res() : rej(new Error("not running"));
        });
      });
      return { health: "running" };
    }
    if (appId === "ollama") {
      await new Promise((res, rej) =>
        exec("curl -s http://localhost:11434/api/tags --max-time 3", { windowsHide: true, timeout: 5000 }, (e) =>
          e ? rej(e) : res(),
        ),
      );
      return { health: "running" };
    }
    return { health: "connected" };
  } catch {
    return { health: "offline" };
  }
}

// Pending milestones
const _pending = {};

/**
 * Register all SC + AppControl IPC handlers.
 * @param {import("electron").IpcMain} ipcMain
 * @param {{ app: any, checkSecurity: Function, loadConfig: Function, saveConfig: Function }} deps
 */
function registerScHandlers(ipcMain, { app, checkSecurity, loadConfig, saveConfig }) {
  // One owner for the four hand-copied App Control guards (was 4 identical inline literals).
  const _appControlOff = () => ({ ok: false, error: "App Control disabled. Enable in Security settings." });
  const _appControlGuard = (fn) => (e, ...a) => (checkSecurity("appControl") ? fn(e, ...a) : _appControlOff());
  // ── SC handlers ────────────────────────────────────────────────────────────
  ipcMain.handle("sc.getConfig", () => ({ ...loadSCCfg(app), trustedWorkflows: loadWFs(app) }));

  ipcMain.handle("sc.saveConfig", (e, cfg) => {
    saveSCCfg(app, cfg);
    return { ok: true };
  });

  ipcMain.handle("sc.scan", async () => {
    const found = await scanApps();
    return { found, scannedAt: new Date().toISOString() };
  });

  ipcMain.handle("sc.connect", async (e, appId) => {
    const methodMap = {
      "microsoft-word": "powershell",
      "microsoft-excel": "powershell",
      "microsoft-outlook": "powershell",
      "microsoft-powerpoint": "powershell",
      autocad: "powershell",
      zoom: "desktop",
      slack: "desktop",
      figma: "desktop",
      discord: "desktop",
      "affinity-photo": "desktop",
      gimp: "cli",
      "obs-studio": "cli",
      blender: "cli",
      ollama: "cli",
      vscode: "cli",
      "notepad-plus": "cli",
      gmail: "browser",
      "google-calendar": "browser",
      "google-docs": "browser",
      "google-sheets": "browser",
      "notion-web": "browser",
      youtube: "browser",
      linkedin: "browser",
      "twitter-x": "browser",
    };
    const method = methodMap[appId] || "desktop";
    const cfg = loadSCCfg(app);
    cfg.connected[appId] = { method, connectedAt: new Date().toISOString(), health: "connected" };
    saveSCCfg(app, cfg);
    return cfg.connected[appId];
  });

  const { connectCustomApp: _connectCustomApp } = require("../software-control/generator");
  ipcMain.handle("sc.generateCustom", async (event, appName) => {
    try {
      return await _connectCustomApp(appName);
    } catch (err) { return _scFail(err); }
  });

  ipcMain.handle("sc.disconnect", (e, appId) => {
    const cfg = loadSCCfg(app);
    delete cfg.connected[appId];
    saveSCCfg(app, cfg);
    return { ok: true };
  });

  ipcMain.handle("sc.healthCheck", async () => {
    const cfg = loadSCCfg(app);
    const results = {};
    for (const [id, conn] of Object.entries(cfg.connected || {})) {
      results[id] = { ...conn, ...(await checkHealth(id, conn)) };
      cfg.connected[id] = results[id];
    }
    saveSCCfg(app, cfg);
    return results;
  });

  ipcMain.handle("sc.execute", async (e, { appId, cmd }) => {
    const cfg = loadSCCfg(app);
    const conn = cfg.connected?.[appId];
    if (!conn) throw new Error(`${appId} not connected`);
    if (conn.method === "powershell" || conn.method === "com") return await runPS(cmd);
    return new Promise((res, rej) =>
      exec(cmd, { windowsHide: true, timeout: 30000 }, (err, out, se) =>
        err ? rej(new Error(se || err.message)) : res(out.trim()),
      ),
    );
  });

  ipcMain.handle("sc.runPowerShell", async (e, script) => {
    if (os.platform() !== "win32") throw new Error("Windows only");
    return await runPS(script);
  });

  // ── v1.6.9 Permission Wizard — real TCC detection (ported from scripts/permissions-doctor.js) ──
  const _PANES = {
    Accessibility: "x-apple.systempreferences:com.apple.preference.security?Privacy_Accessibility",
    ScreenRecording: "x-apple.systempreferences:com.apple.preference.security?Privacy_ScreenCapture",
    InputMonitoring: "x-apple.systempreferences:com.apple.preference.security?Privacy_ListenEvent",
    // [2026-11-09 POPUP-GUARD] Voice picker "open voice setup". Previously it
    // went through open-url, which only allows http/https (R05 scheme gate),
    // so the macOS deep link was silently dropped and the button did nothing.
    Voice: "x-apple.systempreferences:com.apple.preference.universalaccess?Hearing",
  };

  function _helperPath() {
    const candidates = app.isPackaged
      ? [path.join(process.resourcesPath, "a11y-helper", "a11y-tree")]
      : [path.join(__dirname, "..", "tools", "a11y-helper", "a11y-tree")];
    for (const p of candidates) {
      try {
        boundary.accessXok(p);
        return p;
      } catch (e) {
        _scTrail("optional: candidate not executable — try next; null = helper-not-found", e);
      }
    }
    return null;
  }

  function _checkAccessibilityMac() {
    return new Promise((resolve) => {
      const helper = _helperPath();
      if (!helper) return resolve({ granted: false, reason: "helper-not-found" });
      const { execFile } = require("child_process");
      execFile(helper, ["windows", "--json"], { windowsHide: true, timeout: 8000 }, (err, out) => {
        if (err) return resolve({ granted: false, reason: "helper-error" });
        try {
          const data = JSON.parse(out);
          const granted = Array.isArray(data) && data.length > 0;
          resolve({ granted, reason: granted ? null : "tcc-blocked" });
        } catch {
          resolve({ granted: false, reason: "parse-error" });
        }
      });
    });
  }

  // [C763 2026-11-08] ROOT CURE for recurring System-Settings eruptions: probing
  // via `screencapture -x` made macOS TCC auto-launch Settings panes on every
  // ungranted check (15 eruptions logged 2026-11-07, unified-log signature
  // screencapture TCCAccessRequest -> 2x open LAUNCH). getMediaAccessStatus is a
  // pure status query — zero TCC UI, zero child processes.
  function _checkScreenRecordingMac() {
    try {
      if (os.platform() !== "darwin") return Promise.resolve({ granted: true });
      const { systemPreferences } = require("electron");
      const status = systemPreferences.getMediaAccessStatus("screen");
      return Promise.resolve({ granted: status === "granted" });
    } catch (_) {
      return Promise.resolve({ granted: false });
    }
  }

  function _checkAutomationMac() {
    return new Promise((resolve) => {
      exec(
        `osascript -e 'tell application "System Events" to get name of first process'`,
        { windowsHide: true, timeout: 8000 },
        (err, stdout, stderr) => {
          resolve({ granted: !err && !String(stderr).includes("-1743") });
        },
      );
    });
  }

  async function _permissionStatus() {
    if (os.platform() === "darwin") {
      const [Accessibility, ScreenRecording, Automation] = await Promise.all([
        _checkAccessibilityMac(),
        _checkScreenRecordingMac(),
        _checkAutomationMac(),
      ]);
      return { platform: "darwin", permissions: { Accessibility, ScreenRecording, Automation } };
    }
    // Windows: UIA + SendInput need no OS-level grants — everything works out of the box
    return {
      platform: os.platform(),
      permissions: { Accessibility: { granted: true, note: "UIA — no OS permission required" } },
    };
  }

  ipcMain.handle("sc.permissionStatus", () => _permissionStatus());

  ipcMain.handle("sc.permissionOpenPane", (e, name) => {
    if (os.platform() !== "darwin") {
      exec("start ms-settings:easeofaccess", { windowsHide: true });
      return { ok: true };
    }
    if (_popupSuppressed(String(name || "Accessibility"))) return _suppressed();

    if (name === "Automation") {
      // Fire a real AppleEvent to surface macOS's native consent dialog
      execFile("osascript", ["-e", 'tell application "System Events" to get name of first process'], {
        windowsHide: true,
        stdio: "ignore",
      });
      return { ok: true, note: "consent-dialog" };
    }
    const link = _PANES[name];
    if (!link) return { ok: false, error: "unknown pane" };
    exec(`open "${link}"`, { windowsHide: true, stdio: "ignore" });
    return { ok: true };
  });

  // v1.6.9: real detection (was a stub that always returned granted:true)
  ipcMain.handle("sc.checkAccessibility", async () => {
    if (os.platform() !== "darwin") return { granted: true };
    return _checkAccessibilityMac();
  });

  // v1.6.9: platform-aware (macOS deep link was missing — button did nothing on Mac)
  ipcMain.handle("sc.openAccessibilitySettings", () => {
    if (os.platform() === "darwin") {
      if (_popupSuppressed("Accessibility")) return { ok: true, suppressed: true };
      exec(`open "${_PANES.Accessibility}"`, { windowsHide: true, stdio: "ignore" });
    } else {
      exec("start ms-settings:easeofaccess");
    }
    return { ok: true };
  });

  // [2026-11-09 POPUP-GUARD] Voice setup pane, guarded exactly like the
  // permission panes: kill-switch + 30-minute per-pane rate limit.
  ipcMain.handle("sc.openVoiceSetup", () => {
    if (os.platform() !== "darwin") {
      exec("start ms-settings:speech", { windowsHide: true });
      return { ok: true };
    }
    if (_popupSuppressed("Voice")) return _suppressed();
    exec(`open "${_PANES.Voice}"`, { windowsHide: true, stdio: "ignore" });
    return { ok: true };
  });

  ipcMain.handle("sc.milestoneProceed", (e, id) => {
    if (_pending[id]) {
      _pending[id]("confirmed");
      delete _pending[id];
    }
    return { ok: true };
  });
  ipcMain.handle("sc.milestoneCancel", (e, id) => {
    if (_pending[id]) {
      _pending[id]("cancelled");
      delete _pending[id];
    }
    return { ok: true };
  });

  ipcMain.handle("sc.addTrustedWorkflow", (e, wf) => {
    const wfs = [...loadWFs(app), wf];
    saveWFs(app, wfs);
    return { ok: true };
  });
  ipcMain.handle("sc.removeTrustedWorkflow", (e, id) => {
    saveWFs(
      app,
      loadWFs(app).filter((w) => w.id !== id),
    );
    return { ok: true };
  });
  ipcMain.handle("sc.getTrustedWorkflows", () => loadWFs(app));

  // ── AppControl handlers ────────────────────────────────────────────────────
  ipcMain.handle("appcontrol.get-consent", () => {
    try {
      const cfg = loadConfig();
      return {
        ok: true,
        consent: cfg.appControlScanConsent || null,
        lastScan: cfg.appControlLastScan || null,
        appCount: (cfg.appControlApps || []).length,
      };
    } catch (err) { return _scFail(err); }
  });

  ipcMain.handle("appcontrol.set-consent", _appControlGuard((_e, consent) => {
    try {
      const cfg = loadConfig();
      cfg.appControlScanConsent = consent;
      saveConfig(cfg);
      if (consent === "always" || consent === "once") {
        scanApps()
          .then((found) => {
            const cfg2 = loadConfig();
            cfg2.appControlApps = Object.keys(found);
            cfg2.appControlLastScan = new Date().toISOString();
            saveConfig(cfg2);
            logger.debug("[AppControl] Scan complete:", Object.keys(found).length, "apps found");
          })
          .catch((err) => console.warn("[AppControl] Scan failed:", err.message));
      }
      return { ok: true };
    } catch (err) { return _scFail(err); }
  }));

  ipcMain.handle("appcontrol.manual-scan", _appControlGuard(async () => {
    try {
      const found = await scanApps();
      const cfg = loadConfig();
      cfg.appControlApps = Object.keys(found);
      cfg.appControlLastScan = new Date().toISOString();
      saveConfig(cfg);
      const prevApps = new Set(cfg.appControlPrevApps || []);
      const newApps = Object.keys(found).filter((id) => !prevApps.has(id));
      if (newApps.length > 0) {
        cfg.appControlPrevApps = Object.keys(found);
        saveConfig(cfg);
      }
      return { ok: true, found, total: Object.keys(found).length, newApps };
    } catch (err) { return _scFail(err); }
  }));

  ipcMain.handle("appcontrol.probe-app", _appControlGuard(async (_event, appName) => {
    try {
      const { HarnessGenerator } = require("../app-control/harness-generator");
      const hg = new HarnessGenerator();
      const result = await hg.probe(appName);
      return { ok: true, probe: result };
    } catch (err) { return _scFail(err); }
  }));

  ipcMain.handle("appcontrol.add-app", _appControlGuard(async (_event, appName) => {
    try {
      const { HarnessGenerator } = require("../app-control/harness-generator");
      const { dynamicRegistry } = require("../runtime/sdk/dynamic-registry");
      const hg = new HarnessGenerator();
      const status = await hg.createAndRegister(appName, dynamicRegistry);
      return { ok: true, message: status };
    } catch (err) { return _scFail(err); }
  }));

  ipcMain.handle("appcontrol.list-apps", async () => {
    try {
      const { dynamicRegistry } = require("../runtime/sdk/dynamic-registry");
      const names = dynamicRegistry.getNames();
      const detail = names.map((n) => {
        const meta = dynamicRegistry.getMetadata(n) || {};
        return { name: n, appName: meta.appName, method: meta.controlMethod, source: meta.source };
      });
      return { ok: true, apps: detail, total: names.length };
    } catch (err) { return _scFail(err); }
  });
}

module.exports = { registerScHandlers };
