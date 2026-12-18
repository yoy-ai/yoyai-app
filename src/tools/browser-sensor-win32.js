/**
 * [PLATFORM: WINDOWS-ONLY DISCOVERY LAYER]
 * This file's DISCOVERY stage (listBrowserProcesses via PowerShell
 * Get-CimInstance + *.exe command-line scan) is Windows-only and MUST NOT be
 * ported to macOS. Stages 2 (ATTACH) and 3 (GROUPING) + report building live
 * in the platform-neutral browser-sensor-core.js (extracted by AME p29-u001);
 * macOS uses src/tools/browser-sensor-mac.js instead of this file.
 * Audit: GraceRoy/workspace/p28-platform-classification-audit.md
 */
/**
 * YOY Windows Browser Sensor (p28-u004; split into core+discovery in p29-u001)
 *
 * The missing "sensor" for browser automation on Windows: ONE call that answers
 *   which browsers are open -> which windows -> which tabs -> what is in each tab.
 *
 * This file now contains ONLY the Windows DISCOVERY layer:
 *   1. DISCOVERY  listBrowserProcesses()  -> PowerShell Get-CimInstance
 *        chrome.exe / msedge.exe / brave.exe / vivaldi.exe / opera.exe /
 *        arc.exe with `--remote-debugging-port=<n>` in their command line.
 * ATTACH + GROUPING + report building + format() all come from
 * browser-sensor-core.js (pure CDP, platform-neutral).
 *
 * Output shape (produced by the core):
 *   {
 *     ok, scannedAt, browserCount, tabCount,
 *     browsers: [{
 *       name, exePath, pid, debugPort, browserVersion, wsUrl, windowCount,
 *       windows: [{ windowId, tabs: [{ targetId, title, url, type }] }],
 *       tabs: [ ... same tab objects, flat ... ]
 *     }],
 *     warnings: [ string ]
 *   }
 *
 * Safety: read-only. It never launches, focuses, navigates or kills a browser.
 */

const { BrowserSensorCore, fetchJson, resolveWindowIds } = require("./browser-sensor-core");

const BROWSER_EXE_NAMES = [
  "chrome.exe",
  "msedge.exe",
  "brave.exe",
  "vivaldi.exe",
  "opera.exe",
  "arc.exe",
  "chromium.exe",
];

/* ─────────────────────────── 1. DISCOVERY ─────────────────────────── */

/** Parse a Windows command line for a CDP port + browser identity. Pure. */
function parseBrowserCmdLine(cmdLine) {
  const line = String(cmdLine || "");
  if (!line) return null;
  const portMatch = line.match(/--remote-debugging-port=(\d{2,5})/);
  if (!portMatch) return null;
  const quoteMatch = line.match(/^"([^"]+\.exe)"|^(\S+\.exe)/i);
  const exePath = (quoteMatch && (quoteMatch[1] || quoteMatch[2])) || "";
  const exeName = (exePath.split(/[\\/]/).pop() || "").toLowerCase();
  return { exePath, exeName, debugPort: Number(portMatch[1]) };
}

/** Friendly name from an executable filename. Pure. */
function browserNameFromExe(exeName) {
  const n = String(exeName || "").toLowerCase();
  if (n.includes("msedge")) return "Edge";
  if (n.includes("brave")) return "Brave";
  if (n.includes("vivaldi")) return "Vivaldi";
  if (n.includes("opera")) return "Opera";
  if (n.includes("arc")) return "Arc";
  if (n.includes("chromium")) return "Chromium";
  if (n.includes("chrome")) return "Chrome";
  return exeName || "Unknown";
}

/** Live process scan via PowerShell CIM (no extra dependency). */
async function listBrowserProcesses() {
  const { execFile } = require("child_process");
  const os = require("os");
  const path = require("path");
  const fsMod = require("fs");
  // WQL has NO single-quoted IN-list: `Name IN ('a','b')` fails with HRESULT
  // 0x80041017 "Invalid query" (measured on this machine). Exact-match OR chain.
  const filter = BROWSER_EXE_NAMES.map((n) => `Name='${n}'`).join(" OR ");
  const script =
    `Get-CimInstance Win32_Process -Filter "${filter}" | ` +
    `Select-Object ProcessId,Name,ExecutablePath,CommandLine | ConvertTo-Json -Depth 3`;
  // Execute via temp .ps1 + -File: immune to -Command quoting/stripping (house rule).
  const tmpScript = path.join(os.tmpdir(), "p28-sensor-scan.ps1");
  fsMod.writeFileSync(tmpScript, script, "utf8");
  const raw = await new Promise((resolve, reject) => {
    execFile(
      "powershell",
      ["-NoProfile", "-NonInteractive", "-ExecutionPolicy", "Bypass", "-File", tmpScript],
      { windowsHide: true, maxBuffer: 8 * 1024 * 1024, timeout: 15000 },
      (err, stdout) => (err ? reject(err) : resolve(stdout)),
    );
  });
  const text = String(raw || "").trim();
  if (!text) return [];
  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch (_) {
    return [];
  }
  return Array.isArray(parsed) ? parsed : [parsed];
}

/** Map raw CIM process rows onto core endpoints (name/exePath/pid/debugPort). */
function endpointsFromProcessRows(procs) {
  const endpoints = [];
  for (const p of procs) {
    const parsed = parseBrowserCmdLine(p.CommandLine || p.commandLine);
    if (!parsed) continue;
    endpoints.push({
      name: browserNameFromExe(p.Name || parsed.exeName),
      exePath: p.ExecutablePath || parsed.exePath,
      pid: p.ProcessId || p.pid || null,
      debugPort: parsed.debugPort,
    });
  }
  return endpoints;
}

/* ───────────────────────────── SENSOR ─────────────────────────────── */

/**
 * Windows sensor = core pipeline + Windows discovery.
 * Backward-compatible with the pre-split p28-u004 options shape:
 * `listProcesses` (raw CIM rows) is accepted and translated to core
 * `listEndpoints`; `fetchJson` / `resolveWindowIds` / `timeoutMs` /
 * `groupWindows` pass straight through to the core.
 */
class WindowsBrowserSensor extends BrowserSensorCore {
  constructor(options = {}) {
    const listProcesses = options.listProcesses || listBrowserProcesses;
    super({
      ...options,
      listEndpoints: async () => endpointsFromProcessRows(await listProcesses()),
    });
  }
}

module.exports = {
  WindowsBrowserSensor,
  parseBrowserCmdLine,
  browserNameFromExe,
  listBrowserProcesses,
  endpointsFromProcessRows,
  fetchJson,
  resolveWindowIds,
  BROWSER_EXE_NAMES,
};
