// W178 / C9c — behaviour tests for the app-side connect diagnostics.
//
// What this must prove (and what it must NOT allow):
//   * The diagnostic renderer has a hard F20-family guard: a row that fails to
//     appear must be VISIBLE as "incomplete", never a shorter clean list.
//   * Therefore _DIAG_EXPECTED_ROWS must equal the real minimum number of rows
//     the line-builder emits for every base scenario. If someone later deletes a
//     row, this test fails instead of the phone going quiet.
//   * Close codes are translated to real causes (1006 ≠ 1011 ≠ 1000), because the
//     whole point is that "can't connect" stops being one generic sentence.
import { describe, it, expect } from "vitest";
import { readFileSync } from "fs";
import { resolve } from "path";

const SRC = readFileSync(resolve(process.cwd(), "deploy/chat-web/chat.js"), "utf8");

function loadDiag() {
  const start = SRC.indexOf("const _DIAG_EXPECTED_ROWS");
  const end = SRC.indexOf("function _renderConnectDiag(");
  expect(start).toBeGreaterThan(-1);
  expect(end).toBeGreaterThan(start);
  const region = SRC.slice(start, end);
  // eslint-disable-next-line no-new-func
  const factory = new Function(
    "window",
    region + "\n;return { expected: _DIAG_EXPECTED_ROWS, why: _diagWhyClose, lines: _connectDiagLines };",
  );
  return factory({});
}

const healthy = {
  page: "63ca6a3dbc",
  server: "63ca6a3dbc",
  serverWhy: "ok",
  swBuild: "63ca6a3dbc",
  swRegistered: true,
  swCount: 1,
  swScope: "https://x/",
  swActive: "https://x/sw.js?v=63ca6a3dbc",
  swController: true,
  standalone: true,
  manifestLink: "/manifest.json",
  manifestOk: true,
  manifestDisplay: "standalone",
  manifestIcons: 2,
  wsUrl: "wss://chat.yoyai.io/ws",
  wsAttempts: 3,
  wsOpenedOnce: false,
  wsCloseCode: 1000,
  wsCloseReason: "",
  tokenState: "48 chars",
  inviteState: "present",
  online: true,
};

describe("W178 C9c — connect diagnostics can explain a failure", () => {
  it("collector region exists in chat.js and is wired into the error card", () => {
    expect(SRC).toContain("_renderConnectDiag(overlay)");
    expect(SRC).toContain("window.__yoyCopyConnectDiag");
    expect(SRC).toContain('id="_conn-diag"');
  });

  it("survives a real CloseEvent instead of guessing", () => {
    expect(SRC).toContain("wsInst.onclose = (ev) =>");
    expect(SRC).toContain("_wsLastClose = {");
    // never leak the token into the report
    expect(SRC).toContain("tokenState: token ? (String(token).length + ' chars') : 'missing'");
  });

  it("emits exactly _DIAG_EXPECTED_ROWS rows for every base scenario (F20 guard stays honest)", () => {
    const { expected, lines } = loadDiag();
    const scenarios = [
      ["healthy", healthy],
      ["stale shell", { ...healthy, page: "aaaa1111", server: "63ca6a3dbc" }],
      ["no service worker", { ...healthy, swRegistered: false, swActive: null, swCount: 0 }],
      ["no manifest", { ...healthy, manifestLink: null, manifestOk: null }],
      ["socket 1006", { ...healthy, wsCloseCode: 1006 }],
      ["no token", { ...healthy, tokenState: "missing" }],
      ["build unconfirmed", { ...healthy, server: null, serverWhy: "offline" }],
    ];
    for (const [name, d] of scenarios) {
      const out = lines(d);
      expect(out.length, name + " row count").toBe(expected);
      // anti-F20: no row may carry a status the renderer does not know
      for (const row of out) {
        expect(["ok", "warn", "bad"], name + " status").toContain(row[0]);
        expect(String(row[1]).length).toBeGreaterThan(0);
        expect(String(row[2]).length).toBeGreaterThan(0);
      }
    }
  });

  it("healthy phone does not cry wolf", () => {
    const { lines } = loadDiag();
    const out = lines(healthy);
    expect(out.filter((r) => r[0] === "bad")).toEqual([]);
  });

  it("names the real cause in each failure shape", () => {
    const { lines } = loadDiag();
    const label = (out, status) => out.filter((r) => r[0] === status).map((r) => r[1]);

    expect(label(lines({ ...healthy, page: "aaaa1111", server: "63ca6a3dbc" }), "bad")).toContain("Stale build");
    expect(label(lines({ ...healthy, swRegistered: false, swActive: null, swCount: 0 }), "bad")).toContain(
      "Service worker",
    );
    expect(label(lines({ ...healthy, manifestLink: null, manifestOk: null }), "bad")).toContain("Manifest");
    expect(label(lines({ ...healthy, wsCloseCode: 1006 }), "bad")).toContain("Socket");
    expect(label(lines({ ...healthy, tokenState: "missing" }), "bad")).toContain("Pairing");

    // 1006 and 1011 must read differently — one message for all causes is the bug
    const a = lines({ ...healthy, wsCloseCode: 1006 }).find((r) => r[1] === "Socket")[2];
    const b = lines({ ...healthy, wsCloseCode: 1011 }).find((r) => r[1] === "Socket")[2];
    expect(a).toContain("1006");
    expect(b).toContain("1011");
    expect(a).not.toBe(b);
  });

  it('unknown values read as "cannot confirm", never as healthy', () => {
    const { lines } = loadDiag();
    const out = lines({ ...healthy, server: null, serverWhy: "not-plain-text", swRegistered: null, swCount: -1 });
    const build = out.find((r) => r[1] === "Build");
    const sw = out.find((r) => r[1] === "Service worker");
    expect(build[0]).toBe("warn");
    expect(sw[0]).toBe("warn");
  });

  it("offline phone adds a Network row rather than hiding the fact", () => {
    const { lines, expected } = loadDiag();
    const out = lines({ ...healthy, online: false });
    expect(out.length).toBe(expected + 1);
    expect(out[out.length - 1][1]).toBe("Network");
  });
});
