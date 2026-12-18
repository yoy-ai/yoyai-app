/**
 * Lane B batch 8 — browser-sensor-core window-grouping silent catches.
 *
 * resolveWindowIds() is fail-open BY DESIGN (grouping is enrichment), but every
 * degradation path used to be fully silent: a dead grouping stage was
 * indistinguishable from a healthy one (W50 failure class).
 *
 * Pins (semantics UNCHANGED, visibility added):
 *   1. connect-fail (invalid URL)  -> resolve({}) + counter wsConnectFailed + warn-once
 *   2. send-fail (prototype throw) -> partial map still delivered + wsSendFailed + warn-once
 *   3. msg-parse garbage frame      -> map {} (fail-open) + wsMessageParseFailed
 *   4. happy path                  -> full map, ZERO counters, ZERO warns (no visibility tax)
 *   5. discover() with throwing resolveWindowIds -> "ungrouped" fallback + warnings entry (existing signal, regression pin)
 */
const path = require("path");

const REPO = path.resolve(__dirname, "..", "..", "..");
const SRC = path.join(REPO, "src/tools/browser-sensor-core.js");
const { resolveWindowIds, BrowserSensorCore, wsGroupingIssues, __laneBResetWsGroupingForTest } = require(SRC);

async function withWarnCapture(fn) {
  const lines = [];
  const orig = console.warn;
  console.warn = (...a) => lines.push(a.join(" "));
  try {
    return { result: await fn(), lines };
  } finally {
    console.warn = orig;
  }
}

function startWsServer(onConnection) {
  // createRequire-free: tests run under vitest with repo node_modules on the path
  const { WebSocketServer } = require("ws");
  return new Promise((resolveP) => {
    const wss = new WebSocketServer({ host: "127.0.0.1", port: 0 }, () => {
      const port = wss.address().port;
      resolveP({
        url: `ws://127.0.0.1:${port}`,
        close: () => new Promise((r) => wss.close(() => r())),
      });
    });
    wss.on("connection", onConnection);
  });
}

beforeEach(() => __laneBResetWsGroupingForTest());

test("1. connect-fail (invalid URL): fail-open {} + counter + warn-once", async () => {
  const { result, lines } = await withWarnCapture(() => resolveWindowIds("::::not-a-url::::", ["t1"], 100));
  expect(result).toEqual({});
  expect(wsGroupingIssues.wsConnectFailed).toBe(1);
  expect(lines.length).toBe(1);
  expect(lines[0]).toContain("window-grouping degraded");
});

test("2. warn fires exactly once across multiple failures", async () => {
  const { lines } = await withWarnCapture(async () => {
    await resolveWindowIds("::::not-a-url::::", ["t1"], 100);
    await resolveWindowIds("::::also-bad::::", ["t2"], 100);
  });
  expect(wsGroupingIssues.wsConnectFailed).toBe(2);
  expect(lines.length).toBe(1);
});

test("3. send-fail: map still delivered + wsSendFailed counter", async () => {
  const WS = require("ws");
  const srv = await startWsServer((socket) => {
    socket.on("message", () => socket.send(JSON.stringify({ id: 1, result: { windowId: 42 } })));
  });
  const origSend = WS.prototype.send;
  WS.prototype.send = function () {
    throw new Error("send boom");
  };
  let result;
  try {
    const { lines } = await withWarnCapture(() => resolveWindowIds(srv.url, ["t1"], 300));
    result = { lines };
  } finally {
    WS.prototype.send = origSend;
    await srv.close();
  }
  // send failed -> no responses -> timeout resolves with empty map (fail-open pin)
  expect(wsGroupingIssues.wsSendFailed).toBe(1);
  expect(result.lines.length).toBe(1);
});

test("4. garbage frames: fail-open map + wsMessageParseFailed, no throw", async () => {
  const srv = await startWsServer((socket) => {
    socket.on("message", () => socket.send("###not-json###"));
  });
  let out;
  try {
    out = await withWarnCapture(() => resolveWindowIds(srv.url, ["t1"], 200));
  } finally {
    await srv.close();
  }
  expect(out.result).toEqual({});
  expect(wsGroupingIssues.wsMessageParseFailed).toBeGreaterThanOrEqual(1);
  expect(out.lines.length).toBe(1);
});

test("5. happy path: full map, ZERO counters, ZERO warns (no visibility tax)", async () => {
  const srv = await startWsServer((socket) => {
    socket.on("message", (raw) => {
      const m = JSON.parse(String(raw));
      socket.send(JSON.stringify({ id: m.id, result: { windowId: 77 } }));
    });
  });
  let out;
  try {
    out = await withWarnCapture(() => resolveWindowIds(srv.url, ["t1", "t2"], 1000));
  } finally {
    await srv.close();
  }
  expect(out.result).toEqual({ t1: 77, t2: 77 });
  expect(out.lines).toEqual([]);
  expect(wsGroupingIssues.wsConnectFailed).toBe(0);
  expect(wsGroupingIssues.wsSendFailed).toBe(0);
  expect(wsGroupingIssues.wsMessageParseFailed).toBe(0);
});

test("6. discover(): throwing grouping falls back to 'ungrouped' + warning entry (regression pin)", async () => {
  const core = new BrowserSensorCore({
    listEndpoints: async () => [{ name: "Chrome", exePath: "/x", pid: 1, debugPort: 9222 }],
    fetchJson: async (port, p) =>
      p === "/json/version"
        ? { Browser: "Chrome 999", webSocketDebuggerUrl: "ws://x" }
        : [{ id: "t1", title: "T", url: "http://y", type: "page" }],
    resolveWindowIds: async () => {
      throw new Error("grouping boom");
    },
  });
  const report = await core.discover();
  expect(report.ok).toBe(true);
  expect(report.browsers[0].windows).toEqual([
    { windowId: "ungrouped", tabs: [expect.objectContaining({ targetId: "t1" })] },
  ]);
  expect(report.warnings.join(" ")).toContain("window grouping failed");
});
