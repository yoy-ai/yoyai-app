/**
 * [PLATFORM: MACOS-ONLY DISCOVERY LAYER]
 * This file's DISCOVERY stage (listBrowserProcesses via `ps -axo pid=,command=`
 * + /Applications bundle markers) is macOS-only and MUST NOT be ported to
 * Windows. ATTACH + GROUPING + report building all live in the platform-neutral
 * browser-sensor-core.js (extracted by AME p29-u001); Windows runs its own
 * src/tools/browser-sensor-win32.js discovery half with the identical output
 * shape. Byte-identity of the core on both sides: SHA-256 D5C88379… (p29-u002).
 * Audit: GraceRoy/workspace/p28-platform-classification-audit.md
 */
/**
 * YOY macOS Browser Sensor — DISCOVERY half (p29-u002)
 *
 * Mirrors src/tools/browser-sensor-win32.js: ONE call that answers
 *   which browsers are open -> which windows -> which tabs -> what is in each tab.
 *
 * This file contains ONLY the macOS DISCOVERY layer:
 *   1. DISCOVERY  listBrowserProcesses()  -> `ps -axo pid=,command=` snapshot,
 *        filtered to Chromium-family bundle executables
 *        (.../<Bundle>.app/Contents/MacOS/<Binary>) whose command line carries
 *        --remote-debugging-port=<n>.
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

const BROWSER_APP_MARKERS = [
  "/Google Chrome.app/",
  "/Microsoft Edge.app/",
  "/Brave Browser.app/",
  "/Vivaldi.app/",
  "/Opera GX.app/",
  "/Opera.app/",
  "/Chromium.app/",
  "/Arc.app/",
];

/** The executable must live inside the bundle binary dir — kills false hits
 * like `tail -f /Applications/Google Chrome.app/install.log`. */
const BUNDLE_BIN_MARKER = "/Contents/MacOS/";

const CDP_FLAG = "--remote-debugging-port=";

/* ─────────────────────────── 1. DISCOVERY ─────────────────────────── */

/** Parse a `ps` line into { pid, commandLine }. Pure. */
function parsePsLine(line) {
  const text = String(line || "");
  if (!text) return null;
  const m = text.match(/^\s*(\d+)\s+(.+)$/);
  if (!m) return null;
  return { pid: Number(m[1]), commandLine: m[2].trim() };
}

/** True when a ps command line's executable belongs to a known browser bundle
 * AND carries the CDP flag. Pure. */
function isCdpBrowserLine(commandLine) {
  const s = String(commandLine || "");
  if (!s.includes(CDP_FLAG)) return false;
  if (!s.includes(BUNDLE_BIN_MARKER)) return false;
  return BROWSER_APP_MARKERS.some((marker) => s.includes(marker));
}

/**
 * Parse a macOS command line for a CDP port + browser identity. Pure.
 * Accepts either a raw command line string or a { pid, commandLine } row
 * straight from listBrowserProcesses().
 */
function parseBrowserCmdLine(cmdLine) {
  const line = String((cmdLine && cmdLine.commandLine) || cmdLine || "");
  if (!line) return null;
  const portMatch = line.match(/--remote-debugging-port=(\d{2,5})/);
  if (!portMatch) return null;
  // Executable = tokens up to the first flag (paths contain spaces, so do not
  // split on whitespace; everything before the first " --" is the binary).
  const exePath = (line.split(/\s+--/)[0] || "").trim();
  const exeName = (exePath.split("/").pop() || "").toLowerCase();
  return { exePath, exeName, debugPort: Number(portMatch[1]) };
}

/** Friendly name from a bundle binary name. Pure. */
function browserNameFromExe(exeName) {
  const n = String(exeName || "").toLowerCase();
  if (n.includes("microsoft edge") || n.includes("msedge")) return "Edge";
  if (n.includes("brave")) return "Brave";
  if (n.includes("vivaldi")) return "Vivaldi";
  if (n.includes("opera gx")) return "Opera GX";
  if (n.includes("opera")) return "Opera";
  if (n.includes("arc")) return "Arc";
  if (n.includes("chromium")) return "Chromium";
  if (n.includes("chrome")) return "Chrome";
  return exeName || "Unknown";
}

/**
 * Live process scan via one `ps` snapshot (no extra dependency).
 * @param {object} [options] { exec: async (cmd, args) => stdout } — injectable for tests.
 */
async function listBrowserProcesses(options = {}) {
  const exec =
    options.exec ||
    ((cmd, args) =>
      new Promise((resolve, reject) => {
        require("child_process").execFile(cmd, args, { maxBuffer: 8 * 1024 * 1024, timeout: 10000 }, (err, stdout) =>
          err ? reject(err) : resolve(stdout),
        );
      }));
  const raw = await exec("ps", ["-axo", "pid=,command="]);
  const procs = [];
  for (const line of String(raw || "").split("\n")) {
    const parsed = parsePsLine(line);
    if (!parsed) continue;
    if (!isCdpBrowserLine(parsed.commandLine)) continue;
    procs.push(parsed);
  }
  return procs;
}

/** Map raw mac process rows onto core endpoints (name/exePath/pid/debugPort). */
function endpointsFromProcessRows(procs) {
  const endpoints = [];
  for (const p of procs) {
    const parsed = parseBrowserCmdLine(p.CommandLine || p.commandLine || p);
    if (!parsed) continue;
    endpoints.push({
      name: browserNameFromExe(parsed.exeName),
      exePath: parsed.exePath,
      pid: p.ProcessId || p.pid || null,
      debugPort: parsed.debugPort,
    });
  }
  return endpoints;
}

/* ───────────────────────────── SENSOR ─────────────────────────────── */

/**
 * macOS sensor = core pipeline + macOS discovery.
 * Mirrors WindowsBrowserSensor: `listProcesses` (raw { pid, commandLine } rows)
 * is accepted and translated to core `listEndpoints`; `fetchJson` /
 * `resolveWindowIds` / `timeoutMs` / `groupWindows` pass straight through.
 */
class MacBrowserSensor extends BrowserSensorCore {
  constructor(options = {}) {
    const listProcesses = options.listProcesses || listBrowserProcesses;
    super({
      ...options,
      listEndpoints: async () => endpointsFromProcessRows(await listProcesses()),
    });
  }
}

module.exports = {
  MacBrowserSensor,
  parsePsLine,
  isCdpBrowserLine,
  parseBrowserCmdLine,
  browserNameFromExe,
  listBrowserProcesses,
  endpointsFromProcessRows,
  fetchJson,
  resolveWindowIds,
  BROWSER_APP_MARKERS,
  BUNDLE_BIN_MARKER,
  CDP_FLAG,
};
