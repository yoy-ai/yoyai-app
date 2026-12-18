/**
 * W179 / C9d — Settings panel gets the 5 connect rows + last-success baseline.
 *
 * These tests do not re-implement the logic. They EXTRACT the shipped region out
 * of deploy/chat-web/chat.js and execute it with a fake localStorage, so what is
 * proven here is byte-for-byte what a phone will run.
 *
 * The behaviour that matters (the bug class being prevented): a corrupt or
 * unreadable baseline must NEVER be reported as "never connected". Turning a
 * broken store into a cheerful "first connect ever" story is the same failure
 * mode as a diagnostics panel that says "looks fine".
 *
 * NOTE on the sandbox: the extracted region also declares chat.js' own
 * `_wsDiagState` / `_wsLastClose` / `_connectDiag`, so those must NOT be passed
 * as Function parameters (that would double-declare them). The real object is
 * mutated instead — which is closer to the truth anyway.
 */
const fs = require("fs");
const path = require("path");

const REPO = path.resolve(__dirname, "../../..");
const CHAT = path.join(REPO, "deploy/chat-web/chat.js");
const HTML = path.join(REPO, "deploy/chat-web/index.html");

const chatSrc = () => fs.readFileSync(CHAT, "utf8");
const htmlSrc = () => fs.readFileSync(HTML, "utf8");
const countOf = (hay, needle) => hay.split(needle).length - 1;

const SLICE_START = "const _CONN_BASELINE_KEY";
const SLICE_END = "function _renderConnectDiag(overlay) {";

// ── sandbox loader: run the REAL shipped code ───────────────────────────────
function loadBaseline(seed, wsUrl) {
  const src = chatSrc();
  const start = src.indexOf(SLICE_START);
  const end = src.indexOf(SLICE_END);
  expect(start).toBeGreaterThan(-1);
  expect(end).toBeGreaterThan(start);
  const slice = src.slice(start, end);
  // the region must really contain the code under test, not a stub
  expect(slice).toContain("function _connBaselineSave(");
  expect(slice).toContain("function _noteConnectSuccess(");

  const store = new Map(Object.entries(seed || {}));
  const localStorage = {
    getItem: (k) => (store.has(k) ? store.get(k) : null),
    setItem: (k, v) => store.set(k, String(v)),
  };
  const _pageBuildId = () => "aaaa1111bbbb2222";
  const _swActiveBuild = async () => "sw.js?v=aaaa1111bbbb2222";
  const _serverBuildId = async () => ({ build: "aaaa1111bbbb2222", why: "ok" });

  const factory = new Function(
    "localStorage",
    "_pageBuildId",
    "_swActiveBuild",
    "_serverBuildId",
    "window",
    slice +
      "\nreturn { _connBaselineSave, _connBaselineLoad, _connBaselineLines, _connAgo, _noteConnectSuccess, _wsDiagState, KEY: _CONN_BASELINE_KEY, MAX_AGE: _CONN_BASELINE_MAX_AGE_MS };",
  );
  // `window` stub is required: the extracted region ends with a top-level
  // assignment `window.__yoyCollectConnectDiag = _collectConnectDiag;` — a phone
  // has a window, node does not. Nothing else in the region touches it at eval.
  const api = factory(localStorage, _pageBuildId, _swActiveBuild, _serverBuildId, {});
  api._wsDiagState.url = wsUrl || "wss://chat.yoyai.io/ws?token=SECRET-TOKEN-42";
  api._wsDiagState.attempts = 2;
  api._store = store;
  return api;
}

const baseRecord = (over) =>
  Object.assign(
    {
      at: Date.now() - 60 * 60 * 1000,
      open: true,
      page: "aaaa1111bbbb2222",
      wsUrl: "wss://chat.yoyai.io/ws",
      attempts: 2,
      sw: "sw.js?v=aaaa1111bbbb2222",
      server: "aaaa1111bbbb2222",
    },
    over || {},
  );

describe("W179 C9d — Settings connect diagnostics + last-success baseline", () => {
  // ── structural: the wiring must exist exactly once ────────────────────────
  it("Settings sheet has the two new containers, each exactly once", () => {
    const h = htmlSrc();
    expect(countOf(h, 'id="diag-conn"')).toBe(1);
    expect(countOf(h, 'id="diag-conn-baseline"')).toBe(1);
    expect(countOf(h, 'data-expect="6"')).toBe(1);
  });

  it("ws.onopen records the baseline: openedOnce, then _noteConnectSuccess", () => {
    const s = chatSrc();
    const openIdx = s.indexOf("wsInst.onopen = () => {");
    expect(openIdx).toBeGreaterThan(-1);
    const block = s.slice(openIdx, s.indexOf("wsInst.onmessage", openIdx));
    const a = block.indexOf("_wsDiagState.openedOnce = true");
    const b = block.indexOf("_noteConnectSuccess()");
    expect(a).toBeGreaterThan(-1);
    expect(b).toBeGreaterThan(a); // inside onopen, after the flag
    expect(block.indexOf("_noteConnectSuccess()")).toBe(block.lastIndexOf("_noteConnectSuccess()"));
  });

  it("F21 guard: a short row list renders as incomplete, not as clean", () => {
    const s = chatSrc();
    expect(countOf(s, "connection diagnostics incomplete")).toBe(1);
    expect(s).toContain("(_DIAG_EXPECTED_ROWS + 1)");
    expect(countOf(s, "_DIAG_EXPECTED_ROWS = 5")).toBe(1); // W178 contract untouched
  });

  it("collector failure is stated as unexplainable, never rendered as fine", () => {
    const s = chatSrc();
    expect(s).toContain("connection diagnostics failed to run — this failure cannot be explained");
    expect(s.indexOf("document.getElementById('diag-conn')")).toBeGreaterThan(-1);
  });

  it("baseline is written from exactly one place (no second source of truth)", () => {
    const s = chatSrc();
    expect(countOf(s, "localStorage.setItem(_CONN_BASELINE_KEY")).toBe(1);
    expect(countOf(s, "function _connBaselineSave(")).toBe(1);
    expect(countOf(s, "function _connBaselineLoad(")).toBe(1);
    expect(countOf(s, "function _connBaselineLines(")).toBe(1);
  });

  // ── behaviour: the shipped code, executed ─────────────────────────────────
  it("save() refuses anything that is not a real socket open", () => {
    const api = loadBaseline();
    expect(api._connBaselineSave({ at: Date.now() })).toBe(false); // no open:true
    expect(api._connBaselineSave(null)).toBe(false);
    expect(api._store.has(api.KEY)).toBe(false);
    expect(api._connBaselineSave(baseRecord())).toBe(true);
    expect(api._store.has(api.KEY)).toBe(true);
  });

  it('load() distinguishes none from unreadable — corrupt store is NOT "first run"', () => {
    expect(loadBaseline()._connBaselineLoad().state).toBe("none");
    expect(loadBaseline({ "yoy-conn-baseline": "{not json" })._connBaselineLoad().state).toBe("unreadable");
    expect(loadBaseline({ "yoy-conn-baseline": '{"at":"not-a-number","open":true}' })._connBaselineLoad().state).toBe(
      "unreadable",
    );
    expect(loadBaseline({ "yoy-conn-baseline": JSON.stringify(baseRecord()) })._connBaselineLoad().state).toBe("ok");
  });

  it('an unreadable record warns and says so — it must NOT claim "NEVER connected"', () => {
    const api = loadBaseline({ "yoy-conn-baseline": "{oops" });
    const lines = api._connBaselineLines({ page: "aaaa1111bbbb2222" }, api._connBaselineLoad());
    expect(lines).toHaveLength(1);
    expect(lines[0][0]).toBe("warn");
    expect(lines[0][2]).toContain("cannot read");
    expect(lines[0][2]).not.toContain("NEVER");
  });

  it("a genuinely empty store reports NEVER as a hard failure (the actionable case)", () => {
    const api = loadBaseline();
    const lines = api._connBaselineLines({ page: "aaaa1111bbbb2222" }, api._connBaselineLoad());
    expect(lines[0][0]).toBe("bad");
    expect(lines[0][1]).toBe("Last success");
    expect(lines[0][2]).toContain("NEVER");
  });

  it("a recent success on the same build reads ok, with age and attempts", () => {
    const api = loadBaseline({ "yoy-conn-baseline": JSON.stringify(baseRecord()) });
    const lines = api._connBaselineLines({ page: "aaaa1111bbbb2222", swRegistered: true }, api._connBaselineLoad());
    expect(lines[0][0]).toBe("ok");
    expect(lines[0][2]).toContain("1 h ago");
    expect(lines[0][2]).toContain("2 attempt(s)");
    expect(lines.some((l) => l[1] === "Since then")).toBe(false); // nothing changed => no accusation
  });

  it("a build change since the last success is named as a build problem", () => {
    const api = loadBaseline({ "yoy-conn-baseline": JSON.stringify(baseRecord()) });
    const lines = api._connBaselineLines({ page: "ffff9999eeee8888", swRegistered: true }, api._connBaselineLoad());
    const since = lines.find((l) => l[1] === "Since then");
    expect(since).toBeTruthy();
    expect(since[0]).toBe("bad");
    expect(since[2]).toContain("aaaa1111");
    expect(since[2]).toContain("ffff9999");
    expect(since[2]).toContain("build problem");
  });

  it('a lost service worker registration is reported as "since then"', () => {
    const api = loadBaseline({ "yoy-conn-baseline": JSON.stringify(baseRecord()) });
    const lines = api._connBaselineLines({ page: "aaaa1111bbbb2222", swRegistered: false }, api._connBaselineLoad());
    const since = lines.find((l) => l[1] === "Since then");
    expect(since).toBeTruthy();
    expect(since[0]).toBe("bad");
    expect(since[2]).toContain("no longer registered");
  });

  it('a stale record (>30d) warns instead of pretending it was "just now"', () => {
    const api = loadBaseline({
      "yoy-conn-baseline": JSON.stringify(baseRecord({ at: Date.now() - 1000 * 60 * 60 * 24 * 45 })),
    });
    const lines = api._connBaselineLines({ page: "aaaa1111bbbb2222", swRegistered: true }, api._connBaselineLoad());
    const age = lines.find((l) => l[1] === "Record age");
    expect(age).toBeTruthy();
    expect(age[0]).toBe("warn");
    expect(age[2]).toContain("30 days");
  });

  it("the record never stores the token or the query string", () => {
    const api = loadBaseline(); // ws url carries ?token=SECRET-TOKEN-42
    api._noteConnectSuccess();
    const raw = api._store.get(api.KEY);
    expect(raw).toBeTruthy();
    const rec = JSON.parse(raw);
    expect(rec.open).toBe(true);
    expect(rec.wsUrl).toBe("wss://chat.yoyai.io/ws"); // query stripped
    expect(raw).not.toContain("SECRET-TOKEN-42");
    expect(raw).not.toMatch(/token/i);
    expect(raw).not.toMatch(/invite/i);
  });

  it("_noteConnectSuccess writes a baseline even before the async enrichment lands", () => {
    const api = loadBaseline();
    api._noteConnectSuccess();
    const rec = JSON.parse(api._store.get(api.KEY));
    expect(rec.page).toBe("aaaa1111bbbb2222");
    expect(rec.attempts).toBe(2);
    // enrichment is fire-and-forget: a socket open must never wait on diagnostics
    expect(rec).toHaveProperty("sw");
  });
});
