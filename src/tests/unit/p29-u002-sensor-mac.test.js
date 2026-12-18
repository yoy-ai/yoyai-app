/**
 * p29-u002 — browser-sensor-mac.js DISCOVERY suite (canonical API)
 *
 * Pins the macOS discovery contract with a mocked `ps` (no real browser, no
 * real processes), mirroring the Windows p28-u004 discovery tests so both
 * platforms keep an identical output shape. Also pins:
 *   - parseBrowserCmdLine / browserNameFromExe mac semantics
 *   - endpointsFromProcessRows translation to core endpoints
 *   - MacBrowserSensor extends BrowserSensorCore with real wiring
 * Note: plain async fns for mocks — this repo's vitest setup has no jest globals.
 */
const path = require("path");

const REPO = path.resolve(__dirname, "..", "..", "..");
const MAC = path.join(REPO, "src/tools/browser-sensor-mac.js");
const CORE = path.join(REPO, "src/tools/browser-sensor-core.js");
const {
  MacBrowserSensor,
  parsePsLine,
  isCdpBrowserLine,
  parseBrowserCmdLine,
  browserNameFromExe,
  listBrowserProcesses,
  endpointsFromProcessRows,
} = require(MAC);
const { BrowserSensorCore } = require(CORE);

function fakePs() {
  return [
    "    1 /sbin/launchd",
    "  431 /Applications/Google Chrome.app/Contents/MacOS/Google Chrome --remote-debugging-port=9222 --user-data-dir=/tmp/x",
    "  432 /Applications/Google Chrome.app/Contents/MacOS/Google Chrome --type=renderer --remote-debugging-port=9222",
    "  543 /Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge --remote-debugging-port=9333",
    "  654 /Applications/Brave Browser.app/Contents/MacOS/Brave Browser --type=utility",
    "  765 /Applications/Firefox.app/Contents/MacOS/firefox --contentproc",
    "  876 tail -f /Applications/Google Chrome.app/install.log",
  ].join("\n");
}

describe("p29-u002 parsePsLine", () => {
  test("extracts pid and command", () => {
    const p = parsePsLine(
      "  431 /Applications/Google Chrome.app/Contents/MacOS/Google Chrome --remote-debugging-port=9222",
    );
    expect(p).toEqual({
      pid: 431,
      commandLine: "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome --remote-debugging-port=9222",
    });
  });

  test("rejects malformed lines", () => {
    expect(parsePsLine("")).toBeNull();
    expect(parsePsLine("not a ps line")).toBeNull();
    expect(parsePsLine(null)).toBeNull();
  });
});

describe("p29-u002 isCdpBrowserLine", () => {
  test("accepts known bundle with CDP flag", () => {
    expect(
      isCdpBrowserLine("/Applications/Google Chrome.app/Contents/MacOS/Google Chrome --remote-debugging-port=9222"),
    ).toBe(true);
    expect(
      isCdpBrowserLine("/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge --remote-debugging-port=9333"),
    ).toBe(true);
  });

  test("rejects missing flag, unknown bundles, and text mentions", () => {
    expect(isCdpBrowserLine("/Applications/Google Chrome.app/Contents/MacOS/Google Chrome --type=utility")).toBe(false);
    expect(isCdpBrowserLine("/Applications/Firefox.app/Contents/MacOS/firefox --remote-debugging-port=9224")).toBe(
      false,
    );
    expect(isCdpBrowserLine("tail -f /Applications/Google Chrome.app/install.log --remote-debugging-port=1")).toBe(
      false,
    );
    expect(isCdpBrowserLine("")).toBe(false);
  });
});

describe("p29-u002 parseBrowserCmdLine (mac semantics)", () => {
  test("extracts port + bundle binary path from an unquoted mac command line", () => {
    const r = parseBrowserCmdLine(
      "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome --remote-debugging-port=9222 --user-data-dir=/tmp/x",
    );
    expect(r).toBeTruthy();
    expect(r.debugPort).toBe(9222);
    expect(r.exePath).toBe("/Applications/Google Chrome.app/Contents/MacOS/Google Chrome");
    expect(r.exeName).toBe("google chrome");
  });

  test("accepts a { pid, commandLine } row too", () => {
    const r = parseBrowserCmdLine({
      pid: 543,
      commandLine: "/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge --remote-debugging-port=9333",
    });
    expect(r.debugPort).toBe(9333);
    expect(r.exeName).toBe("microsoft edge");
  });

  test("returns null without the flag", () => {
    expect(parseBrowserCmdLine("/Applications/Arc.app/Contents/MacOS/Arc")).toBeNull();
    expect(parseBrowserCmdLine("")).toBeNull();
    expect(parseBrowserCmdLine(null)).toBeNull();
  });
});

describe("p29-u002 browserNameFromExe (mac)", () => {
  test("maps bundle binary names to friendly names", () => {
    expect(browserNameFromExe("Google Chrome")).toBe("Chrome");
    expect(browserNameFromExe("Microsoft Edge")).toBe("Edge");
    expect(browserNameFromExe("Brave Browser")).toBe("Brave");
    expect(browserNameFromExe("Vivaldi")).toBe("Vivaldi");
    expect(browserNameFromExe("Opera GX")).toBe("Opera GX");
    expect(browserNameFromExe("Opera")).toBe("Opera");
    expect(browserNameFromExe("Arc")).toBe("Arc");
    expect(browserNameFromExe("Chromium")).toBe("Chromium");
  });
});

describe("p29-u002 endpointsFromProcessRows", () => {
  test("maps raw ps rows onto core endpoints, dropping non-CDP rows", () => {
    const eps = endpointsFromProcessRows([
      {
        pid: 431,
        commandLine: "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome --remote-debugging-port=9222",
      },
      {
        pid: 543,
        commandLine: "/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge --remote-debugging-port=9333",
      },
      { pid: 654, commandLine: "/Applications/Brave Browser.app/Contents/MacOS/Brave Browser --type=utility" },
    ]);
    expect(eps).toHaveLength(2);
    expect(eps[0]).toEqual({
      name: "Chrome",
      exePath: "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
      pid: 431,
      debugPort: 9222,
    });
    expect(eps[1].name).toBe("Edge");
    expect(eps[1].debugPort).toBe(9333);
  });
});

describe("p29-u002 listBrowserProcesses (mocked ps)", () => {
  test("returns only browser processes carrying the CDP flag, with mac shape", async () => {
    const procs = await listBrowserProcesses({ exec: async () => fakePs() });
    expect(procs).toHaveLength(3);
    expect(procs[0]).toEqual({
      pid: 431,
      commandLine:
        "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome --remote-debugging-port=9222 --user-data-dir=/tmp/x",
    });
  });

  test("handles empty ps output", async () => {
    expect(await listBrowserProcesses({ exec: async () => "" })).toEqual([]);
  });

  test("propagates exec failure", async () => {
    await expect(
      listBrowserProcesses({
        exec: async () => {
          throw new Error("ps blew up");
        },
      }),
    ).rejects.toThrow("ps blew up");
  });
});

describe("p29-u002 MacBrowserSensor wiring", () => {
  test("extends BrowserSensorCore (real inheritance)", () => {
    expect(Object.getPrototypeOf(MacBrowserSensor)).toBe(BrowserSensorCore);
  });

  test("full pipeline: mocked ps -> endpoints -> ATTACH -> GROUP -> report", async () => {
    const calls = [];
    const sensor = new MacBrowserSensor({
      listProcesses: () => listBrowserProcesses({ exec: async () => fakePs() }),
      fetchJson: async (port, p) => {
        calls.push({ port, path: p });
        if (p === "/json/version")
          return { Browser: "Chrome/120.0.0.0", webSocketDebuggerUrl: `ws://127.0.0.1:${port}/devtools/browser/abc` };
        if (p === "/json/list") return [{ id: "t1", title: "YOY", url: "https://yoy.ai", type: "page" }];
        return {};
      },
      resolveWindowIds: async () => ({ t1: 7 }),
    });
    const snap = await sensor.discover();

    expect(snap.ok).toBe(true);
    expect(snap.browserCount).toBe(2); // chrome 9222 + edge 9333, dedup by port
    expect(snap.browsers[0].name).toBe("Chrome");
    expect(snap.browsers[0].debugPort).toBe(9222);
    expect(snap.browsers[0].windows).toHaveLength(1);
    expect(snap.browsers[0].windows[0].windowId).toBe(7);
    expect(snap.browsers[0].tabs).toHaveLength(1);
    expect(snap.tabCount).toBe(2);
    // ATTACH stage actually hit both endpoints over the mocked transport:
    expect(calls.some((c) => c.port === 9222 && c.path === "/json/version")).toBe(true);
    expect(calls.some((c) => c.port === 9333 && c.path === "/json/list")).toBe(true);
  });

  test("format() inherited from the core", () => {
    const sensor = new MacBrowserSensor({ listProcesses: async () => [] });
    expect(sensor.format({ browsers: [] })).toContain("No CDP-reachable browsers");
  });
});
