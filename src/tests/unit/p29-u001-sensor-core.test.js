/**
 * p29-u001 — Browser Sensor CORE (platform-neutral, canonical API)
 *
 * The core's contract (identical file on Windows AND macOS, byte-exact):
 *   constructor takes listEndpoints() -> [{ name, exePath, pid, debugPort }]
 *   (injected by the platform discovery layer), plus overridable fetchJson /
 *   resolveWindowIds. Contains ZERO platform-specific code.
 *
 * This suite pins that contract with injected mocks (zero browsers, zero
 * network), plus one real-socket test of the built-in fetchJson transport.
 * Note: plain async fns for mocks — this repo's vitest setup has no jest globals.
 */
const path = require("path");
const http = require("http");

const REPO = path.resolve(__dirname, "..", "..", "..");
const SRC = path.join(REPO, "src/tools/browser-sensor-core.js");
const { BrowserSensorCore, fetchJson, resolveWindowIds, DEFAULT_TIMEOUT } = require(SRC);

function fakeEndpoints() {
  return [
    {
      name: "Chrome",
      exePath: "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
      pid: 111,
      debugPort: 9222,
    },
    {
      name: "Chrome",
      exePath: "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
      pid: 112,
      debugPort: 9222, // same port — second renderer proc, must dedup away
    },
    {
      name: "Edge",
      exePath: "/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge",
      pid: 222,
      debugPort: 9333,
    },
  ];
}

function makeCore(overrides = {}) {
  const calls = [];
  const resolveCalls = [];
  const core = new BrowserSensorCore({
    listEndpoints: async () => overrides.endpoints || fakeEndpoints(),
    fetchJson: async (port, p) => {
      calls.push(`${port}${p}`);
      if (overrides.deadPort === port) throw new Error("ECONNREFUSED");
      if (p === "/json/version") {
        return {
          Browser: "Chrome/141.0.0.0",
          webSocketDebuggerUrl: `ws://127.0.0.1:${port}/devtools/browser/abc`,
        };
      }
      if (p === "/json/list") {
        const list = [
          { id: `T${port}a`, title: "Inbox", url: "https://mail.test/inbox", type: "page" },
          { id: `T${port}b`, title: "Docs", url: "https://docs.test/", type: "page" },
        ];
        return port === 9222 ? list : list.slice(0, 1);
      }
      return {};
    },
    resolveWindowIds: async (wsUrl, ids) => {
      resolveCalls.push({ wsUrl, ids });
      return overrides.windowMap || {};
    },
    ...overrides.ctor,
  });
  return { core, calls, resolveCalls };
}

describe("p29-u001 core contract", () => {
  test("exports the pipeline pieces and no platform helpers", () => {
    expect(typeof BrowserSensorCore).toBe("function");
    expect(typeof fetchJson).toBe("function");
    expect(typeof resolveWindowIds).toBe("function");
    expect(DEFAULT_TIMEOUT).toBe(1500);
    // Platform EXECUTION lives in the platform layers, NOT the core
    // (the header comment may NAME those layers — naming is not porting):
    const src = require("fs").readFileSync(SRC, "utf8");
    expect(src).not.toContain("child_process"); // core never spawns processes
    expect(src).not.toContain("powershell"); // no PowerShell invocation
    expect(src).not.toContain("execFile"); // no process execution of any kind
  });

  test("default listEndpoints: empty world -> ok:true, zero browsers", async () => {
    const core = new BrowserSensorCore({});
    const report = await core.discover();
    expect(report.ok).toBe(true);
    expect(report.browserCount).toBe(0);
    expect(report.tabCount).toBe(0);
    expect(report.browsers).toEqual([]);
    expect(report.warnings).toEqual([]);
  });
});

describe("p29-u001 BrowserSensorCore.discover", () => {
  test("dedupes by port, attaches in order, groups tabs into windows", async () => {
    const { core, calls, resolveCalls } = makeCore({ windowMap: { T9222a: 100, T9222b: 200 } });
    const report = await core.discover();

    // 2 unique endpoints (9222 deduped from 2 procs, 9333) — not 3.
    expect(report.ok).toBe(true);
    expect(report.browserCount).toBe(2);
    expect(report.tabCount).toBe(3);
    expect(report.browsers.map((b) => b.debugPort).sort()).toEqual([9222, 9333]);

    const chrome = report.browsers.find((b) => b.debugPort === 9222);
    expect(chrome.name).toBe("Chrome");
    expect(chrome.pid).toBe(111); // first-seen proc for that port
    expect(chrome.exePath).toContain(".app");
    expect(chrome.browserVersion).toBe("Chrome/141.0.0.0");
    expect(chrome.wsUrl).toContain("ws://127.0.0.1:9222");
    expect(chrome.windowCount).toBe(2); // T9222a -> 100, T9222b -> 200
    expect(chrome.windows.find((w) => w.windowId === 100).tabs[0].targetId).toBe("T9222a");
    expect(chrome.tabs).toHaveLength(2);

    // attach order per browser: version then list, once per unique port
    expect(calls.filter((c) => c === "9222/json/version")).toHaveLength(1);
    expect(calls.filter((c) => c === "9222/json/list")).toHaveLength(1);
    expect(resolveCalls).toHaveLength(2); // grouping ran for both browsers
  });

  test("empty window map: tabs fall back to one 'ungrouped' window", async () => {
    const { core } = makeCore({ windowMap: {} });
    const report = await core.discover();
    const chrome = report.browsers.find((b) => b.debugPort === 9222);
    expect(chrome.windowCount).toBe(1);
    expect(chrome.windows[0].windowId).toBe("ungrouped");
    expect(chrome.windows[0].tabs).toHaveLength(2);
  });

  test("groupWindows:false skips the WS grouping stage entirely", async () => {
    const { core, resolveCalls } = makeCore({ ctor: { groupWindows: false } });
    const report = await core.discover();
    expect(resolveCalls).toHaveLength(0);
    expect(report.browsers[0].windows[0].windowId).toBe("ungrouped");
  });

  test("dead port: warned and skipped, other browsers still reported", async () => {
    const { core } = makeCore({ deadPort: 9222 });
    const report = await core.discover();
    expect(report.browserCount).toBe(1);
    expect(report.browsers[0].debugPort).toBe(9333);
    expect(report.warnings.join(" ")).toContain("no /json/version");
  });

  test("listEndpoints failure: ok=false, empty report, no throw", async () => {
    const core = new BrowserSensorCore({
      listEndpoints: async () => {
        throw new Error("ps boom");
      },
    });
    const report = await core.discover();
    expect(report.ok).toBe(false);
    expect(report.browsers).toEqual([]);
    expect(report.warnings[0]).toContain("process scan failed");
  });

  test("format(): token-cheap text listing", () => {
    const { core } = makeCore();
    const text = core.format({
      browsers: [
        {
          name: "Chrome",
          debugPort: 9222,
          windowCount: 1,
          windows: [{ windowId: 7, tabs: [{ type: "page", title: "Inbox", url: "https://mail.test/inbox" }] }],
          tabs: [{ targetId: "T1" }],
        },
      ],
    });
    expect(text).toContain("Chrome (port 9222)");
    expect(text).toContain("[page] Inbox");
    expect(core.format({ browsers: [] })).toContain("No CDP-reachable browsers");
  });
});

describe("p29-u001 built-in transports", () => {
  test("fetchJson: real HTTP GET parses JSON", async () => {
    const server = http.createServer((req, res) => {
      res.setHeader("content-type", "application/json");
      res.end(JSON.stringify({ Browser: "Chrome/141.0.0.0", path: req.url }));
    });
    await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
    const port = server.address().port;
    try {
      const v = await fetchJson(port, "/json/version", 800);
      expect(v.Browser).toBe("Chrome/141.0.0.0");
      expect(v.path).toBe("/json/version");
    } finally {
      server.close();
    }
  });

  test("fetchJson: non-JSON body rejects with a useful message", async () => {
    const server = http.createServer((req, res) => res.end("<html>not json</html>"));
    await new Promise((resolve) => server.listen(0, "127.0.0.1", resolve));
    const port = server.address().port;
    try {
      await expect(fetchJson(port, "/json/list", 800)).rejects.toThrow("non-JSON");
    } finally {
      server.close();
    }
  });

  test("resolveWindowIds: unreachable WS resolves {} (never throws)", async () => {
    const map = await resolveWindowIds("ws://127.0.0.1:1/devtools/browser/x", ["T1", "T2"], 500);
    expect(map).toEqual({});
  }, 8000);
});
