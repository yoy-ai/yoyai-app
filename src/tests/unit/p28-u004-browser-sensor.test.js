/**
 * p28-u004 — Windows Browser Sensor core
 *
 * Contract: ONE call answers "which browsers are open -> which windows ->
 * which tabs -> where does each tab point", on Windows, without a browser
 * already being driven by YOY. Before this, browser-tab-watcher.js was
 * JXA/AppleScript only (macOS), so on Windows the agent had no map of reality.
 *
 * Everything is injected (process scan / HTTP / WS grouping) so this suite runs
 * with zero browsers and zero network.
 */
const fs = require("fs");
const path = require("path");

const REPO = path.resolve(__dirname, "..", "..", "..");
const SRC = path.join(REPO, "src/tools/browser-sensor-win32.js");
const { WindowsBrowserSensor, parseBrowserCmdLine, browserNameFromExe, BROWSER_EXE_NAMES } = require(SRC);

function fakeProcs() {
  return [
    {
      ProcessId: 111,
      Name: "chrome.exe",
      ExecutablePath: "C:/Program Files/Google/Chrome/Application/chrome.exe",
      CommandLine:
        '"C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe" --remote-debugging-port=9222 --user-data-dir=x',
    },
    {
      ProcessId: 112,
      Name: "chrome.exe",
      ExecutablePath: "C:/Program Files/Google/Chrome/Application/chrome.exe",
      CommandLine: '"C:\\...\\chrome.exe" --type=renderer --remote-debugging-port=9222',
    },
    {
      ProcessId: 222,
      Name: "msedge.exe",
      ExecutablePath: "C:/Program Files/Microsoft/Edge/Application/msedge.exe",
      CommandLine: '"C:\\Program Files\\Microsoft\\Edge\\Application\\msedge.exe" --remote-debugging-port=9333',
    },
    { ProcessId: 333, Name: "chrome.exe", CommandLine: '"chrome.exe" --type=utility' },
  ];
}

function makeSensor(overrides = {}) {
  const calls = [];
  const sensor = new WindowsBrowserSensor({
    listProcesses: async () => overrides.procs || fakeProcs(),
    fetchJson: async (port, p) => {
      calls.push(`${port}${p}`);
      if (overrides.deadPort === port) throw new Error("ECONNREFUSED");
      if (p === "/json/version") {
        return { Browser: "Chrome/141.0.0.0", webSocketDebuggerUrl: `ws://127.0.0.1:${port}/devtools/browser/abc` };
      }
      if (p === "/json/list") {
        const base = port === 9222 ? 2 : 1;
        const list = [
          { id: `T${port}a`, title: "Inbox", url: "https://mail.test/inbox", type: "page" },
          { id: `T${port}b`, title: "Docs", url: "https://docs.test/", type: "page" },
        ];
        return list.slice(0, base);
      }
      return {};
    },
    resolveWindowIds: async (wsUrl, ids) => {
      // First target -> window 10, rest -> window 11
      const map = {};
      ids.forEach((id, i) => (map[id] = i === 0 ? 10 : 11));
      return map;
    },
  });
  sensor._calls = calls;
  return sensor;
}

describe("p28-u004 sensor discovery", () => {
  it("G1 parses a CDP port and identity out of a real command line", () => {
    const p = parseBrowserCmdLine(
      '"C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe" --remote-debugging-port=9222 --user-data-dir=z',
    );
    expect(p.debugPort).toBe(9222);
    expect(p.exeName).toBe("chrome.exe");
    expect(browserNameFromExe(p.exeName)).toBe("Chrome");
  });

  it("G2 ignores processes with no debug port and maps every known browser", () => {
    expect(parseBrowserCmdLine('"chrome.exe" --type=renderer')).toBeNull();
    expect(parseBrowserCmdLine("")).toBeNull();
    expect(browserNameFromExe("msedge.exe")).toBe("Edge");
    expect(browserNameFromExe("brave.exe")).toBe("Brave");
    expect(browserNameFromExe("vivaldi.exe")).toBe("Vivaldi");
    expect(browserNameFromExe("something-else.exe")).toBe("something-else.exe");
    expect(BROWSER_EXE_NAMES).toContain("chrome.exe");
  });

  it("G3 discover() returns browsers -> windows -> tabs with correct counts", async () => {
    const report = await makeSensor().discover();
    expect(report.ok).toBe(true);
    expect(report.browserCount).toBe(2); // 9222 deduped from 2 processes + 9333
    expect(report.browsers.map((b) => b.name).sort()).toEqual(["Chrome", "Edge"]);
    const chrome = report.browsers.find((b) => b.name === "Chrome");
    expect(chrome.debugPort).toBe(9222);
    expect(chrome.browserVersion).toContain("Chrome/141");
    expect(chrome.tabs.length).toBe(2);
    expect(chrome.tabs[0]).toMatchObject({ targetId: "T9222a", title: "Inbox", type: "page" });
    expect(chrome.windowCount).toBe(2); // T9222a -> 10, T9222b -> 11
    expect(chrome.windows.map((w) => w.windowId).sort()).toEqual([10, 11]);
    expect(report.tabCount).toBe(3);
  });

  it("G4 a port advertised by a process but unreachable is never claimed", async () => {
    const sensor = makeSensor({ deadPort: 9333 });
    const report = await sensor.discover();
    expect(report.browsers.map((b) => b.name)).toEqual(["Chrome"]);
    expect(report.warnings.join(" ")).toContain("9333");
  });

  it("G5 a failing process scan degrades to ok:false, never throws", async () => {
    const sensor = new WindowsBrowserSensor({
      listProcesses: async () => {
        throw new Error("WMI blocked");
      },
    });
    const report = await sensor.discover();
    expect(report.ok).toBe(false);
    expect(report.warnings.join(" ")).toContain("WMI blocked");
    expect(report.browsers).toEqual([]);
  });

  it("G6 window grouping failure falls back to one ungrouped bucket", async () => {
    const sensor = makeSensor();
    sensor._resolveWindowIds = async () => {
      throw new Error("ws nope");
    };
    const report = await sensor.discover();
    const chrome = report.browsers.find((b) => b.name === "Chrome");
    expect(chrome.windows.length).toBe(1);
    expect(chrome.windows[0].windowId).toBe("ungrouped");
    expect(chrome.tabs.length).toBe(2); // tabs still reported
    expect(report.warnings.join(" ")).toContain("grouping failed");
  });

  it("G7 format() renders a compact map and explains an empty result", async () => {
    const report = await makeSensor().discover();
    const text = new WindowsBrowserSensor().format(report);
    expect(text).toContain("Chrome (port 9222)");
    expect(text).toContain("Inbox — https://mail.test/inbox");
    expect(text).toContain("window 10");
    const empty = new WindowsBrowserSensor().format({ browsers: [] });
    expect(empty).toContain("No CDP-reachable browsers");
  });

  it("G8 sensor is read-only — it can never launch, focus or kill a browser", () => {
    const src = fs.readFileSync(SRC, "utf8");
    expect(src).not.toMatch(/taskkill|\bspawn\s*\([^)]*\.exe[\s\S]{0,80}remote-debugging-port/);
    expect(src).not.toMatch(/execFile\(\s*["']powershell["'][\s\S]{0,200}Stop-Process/);
  });
});
