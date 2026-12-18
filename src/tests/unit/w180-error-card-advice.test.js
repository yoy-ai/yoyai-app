/**
 * W180 / C9e — the connect ERROR CARD gets the last-success baseline, and its
 * headline sentence becomes measured instead of assumed.
 *
 * Bug class being prevented (same family as W179 but on the surface Boss actually
 * sees): every failure printed ONE hardcoded sentence —
 *   "Make sure YOY is running on your computer and rescan the QR code."
 * That sentence is false for the most common real case: a phone that connected on
 * this same build ten minutes ago. Telling that Boss to rescan the QR sends them to
 * the wrong fix, which is exactly the circular "connect 經常失敗" report.
 *
 * These tests EXTRACT the shipped region from deploy/chat-web/chat.js and execute
 * it with a fake localStorage — what is proven here is byte-for-byte what a phone
 * will run. Nothing is re-implemented.
 */
const fs = require("fs");
const path = require("path");

const REPO = path.resolve(__dirname, "../../..");
const CHAT = path.join(REPO, "deploy/chat-web/chat.js");

const chatSrc = () => fs.readFileSync(CHAT, "utf8");

// MUST start before `const _DIAG_EXPECTED_ROWS` — the first harness attempt started at
// `_CONN_BASELINE_KEY` (16 lines later) and the extracted region threw
// "ReferenceError: _DIAG_EXPECTED_ROWS is not defined". That was a TEST bug, not a
// product bug: the constant is simply declared earlier in chat.js. Between the two
// declarations there are only comments and const/let declarations, so nothing unsafe
// is pulled into the sandbox.
const SLICE_START = "const _DIAG_EXPECTED_ROWS = 5;";
const SLICE_END = "function _renderConnectDiag(overlay) {";

function loadRegion(seed) {
  const src = chatSrc();
  const start = src.indexOf(SLICE_START);
  const end = src.indexOf(SLICE_END);
  expect(start).toBeGreaterThan(-1);
  expect(end).toBeGreaterThan(start);
  const slice = src.slice(start, end);
  // the region must really carry the code under test, not a stub
  expect(slice).toContain("function _connAdvice(");
  expect(slice).toContain("function _connBaselineLines(");
  expect(slice).toContain("function _connAgo(");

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
      "\nreturn { _connAdvice, _connBaselineLines, _connBaselineLoad, _connAgo, " +
      "_DIAG_EXPECTED_ROWS, KEY: _CONN_BASELINE_KEY, MAX_AGE: _CONN_BASELINE_MAX_AGE_MS };",
  );
  const api = factory(localStorage, _pageBuildId, _swActiveBuild, _serverBuildId, {});
  api.store = store;
  return api;
}

const rec = (over) =>
  Object.assign(
    {
      at: Date.now() - 10 * 60 * 1000,
      open: true,
      page: "aaaa1111bbbb2222",
      wsUrl: "wss://chat.yoyai.io/ws",
      attempts: 3,
      sw: "sw.js?v=aaaa1111bbbb2222",
      server: "aaaa1111bbbb2222",
    },
    over || {},
  );

const seedWith = (r) => ({ "yoy-conn-baseline": JSON.stringify(r) });
const CUR = { page: "aaaa1111bbbb2222" };

// ── shipped-source shape (the wiring, not just the pure function) ────────────
describe("W180 C9e — card wiring is really in chat.js", () => {
  it("card renders the baseline rows (not only the 5 measured rows)", () => {
    expect(chatSrc()).toContain(
      "const lines = _connectDiagLines(d).concat(_connBaselineLines(d, _connBaselineLoad()));",
    );
  });

  it("card F21 guard covers the baseline row (5+1), so a missing baseline cannot render clean", () => {
    const src = chatSrc();
    const card = src.slice(src.indexOf("function _renderConnectDiag"), src.indexOf("window.__yoyCopyConnectDiag"));
    expect(card).toContain("lines.length < (_DIAG_EXPECTED_ROWS + 1)");
    expect(card).toContain("lines.length + '/' + (_DIAG_EXPECTED_ROWS + 1)");
    // the old card-only threshold must be gone from the card
    expect(card).not.toContain("lines.length < _DIAG_EXPECTED_ROWS)");
  });

  it("the one-sentence-for-every-failure advice is GONE", () => {
    const src = chatSrc();
    expect(src).not.toContain("and rescan the QR code.");
    expect(src).not.toContain("Make sure <b>YOY is running</b> on your computer<br>");
  });

  it("the headline is rendered from the measured advice", () => {
    const src = chatSrc();
    expect(src).toContain("_connAdvice({ page: _pageBuildId() }, _connBaselineLoad())");
    expect(src).toContain('id="_conn-advice"');
    expect(src).toContain("${adviceText}");
    // honest fallback if the pure function ever throws
    expect(src).toContain("The phone could not determine why this failed.");
  });

  it('"Copy details" carries the baseline, so support can tell never-connected from regressed', () => {
    expect(chatSrc()).toContain("--- last success (baseline) ---");
  });
});

// ── behaviour of the pure function ──────────────────────────────────────────
describe("W180 C9e — _connAdvice says the measured thing", () => {
  it("never connected => names the QR/pairing step", () => {
    const a = loadRegion({})._connAdvice(CUR, { state: "none", value: null });
    expect(a.key).toBe("never");
    expect(a.tone).toBe("warn");
    expect(a.text).toContain("never completed a connection");
    expect(a.text).toContain("rescan the QR code");
  });

  it('unreadable store => refuses to claim "never connected"', () => {
    const api = loadRegion({ "yoy-conn-baseline": "{not json" });
    const loaded = api._connBaselineLoad();
    expect(loaded.state).toBe("unreadable");
    const a = api._connAdvice(CUR, loaded);
    expect(a.key).toBe("unreadable");
    expect(a.text).toContain("cannot read its own saved connection record");
    expect(a.text).not.toMatch(/^This phone has never/);
    // and it must never degrade to a cheerful verdict
    expect(a.tone).not.toBe("ok");
  });

  it('same-build success 10 min ago => "retry first", NOT "rescan the QR"', () => {
    const api = loadRegion(seedWith(rec()));
    const a = api._connAdvice(CUR, api._connBaselineLoad());
    expect(a.key).toBe("recent");
    expect(a.tone).toBe("ok");
    expect(a.text).toContain("10 min ago");
    expect(a.text).toContain("Retry first");
    expect(a.text).toContain("should not be needed");
    expect(a.text).not.toContain("rescan the QR code");
  });

  it("build changed since the success => blames the build, and says a rescan will not help", () => {
    const api = loadRegion(seedWith(rec({ page: "ffff9999eeee8888", at: Date.now() - 60 * 60 * 1000 })));
    const a = api._connAdvice(CUR, api._connBaselineLoad());
    expect(a.key).toBe("build-changed");
    expect(a.tone).toBe("bad");
    expect(a.text).toContain("ffff9999");
    expect(a.text).toContain("aaaa1111");
    expect(a.text).toContain("Suspect the new build");
    expect(a.text).toContain("will not fix it");
  });

  it("either side unstamped => declares the comparison impossible instead of assuming", () => {
    const api = loadRegion(seedWith(rec({ page: null })));
    const a = api._connAdvice(CUR, api._connBaselineLoad());
    expect(a.key).toBe("uncomparable");
    expect(a.tone).toBe("warn");
    expect(a.text).toContain("cannot be compared");

    const api2 = loadRegion(seedWith(rec()));
    const a2 = api2._connAdvice({ page: "" }, api2._connBaselineLoad());
    expect(a2.key).toBe("uncomparable");
    expect(a2.text).toContain("this page");
  });

  it("success older than 30 days => warns that it is too long ago to compare", () => {
    const api = loadRegion(seedWith(rec({ at: Date.now() - 45 * 24 * 60 * 60 * 1000 })));
    const a = api._connAdvice(CUR, api._connBaselineLoad());
    expect(a.key).toBe("stale");
    expect(a.tone).toBe("warn");
    expect(a.text).toContain("too long ago");
  });

  it("future timestamp (clock skew) never renders a negative age", () => {
    const api = loadRegion(seedWith(rec({ at: Date.now() + 5 * 60 * 1000 })));
    const a = api._connAdvice(CUR, api._connBaselineLoad());
    expect(a.text).not.toContain("-");
    expect(a.key).toBe("recent"); // floored to 0s, still a real success
    expect(a.text).toContain("0s ago");
  });

  it('no state ever produces an "ok" verdict without a real same-build success', () => {
    const cases = [
      [{}, { state: "none", value: null }],
      [{ "yoy-conn-baseline": "garbage" }, null],
      [seedWith(rec({ open: false })), null],
      [seedWith(rec({ page: "ffff9999eeee8888" })), null],
      [seedWith(rec({ at: Date.now() - 45 * 24 * 60 * 60 * 1000 })), null],
    ];
    for (const [seed, forced] of cases) {
      const api = loadRegion(seed);
      const a = api._connAdvice(CUR, forced || api._connBaselineLoad());
      expect(a.tone).not.toBe("ok");
      expect(typeof a.text).toBe("string");
      expect(a.text.length).toBeGreaterThan(20);
    }
  });

  it("the advice never leaks the pairing token into the visible sentence", () => {
    const api = loadRegion(seedWith(rec({ wsUrl: "wss://chat.yoyai.io/ws?token=SECRET-TOKEN-42" })));
    const a = api._connAdvice(CUR, api._connBaselineLoad());
    expect(a.text).not.toContain("SECRET-TOKEN-42");
    expect(a.text).not.toContain("token=");
  });
});

// ── the card now has 5 measured + >=1 baseline rows ─────────────────────────
describe("W180 C9e — row budget", () => {
  it("baseline contributes at least one row in every state, so the 6-row guard is meaningful", () => {
    for (const seed of [{}, { "yoy-conn-baseline": "garbage" }, seedWith(rec())]) {
      const api = loadRegion(seed);
      const rows = api._connBaselineLines(CUR, api._connBaselineLoad());
      expect(Array.isArray(rows)).toBe(true);
      expect(rows.length).toBeGreaterThanOrEqual(1);
      for (const r of rows) expect(["ok", "warn", "bad"]).toContain(r[0]);
    }
  });

  it("5 measured + 1 baseline = the guard threshold the card enforces", () => {
    const api = loadRegion(seedWith(rec()));
    expect(api._DIAG_EXPECTED_ROWS).toBe(5);
    const rows = api._connBaselineLines(CUR, api._connBaselineLoad());
    expect(api._DIAG_EXPECTED_ROWS + rows.length).toBeGreaterThanOrEqual(6);
  });
});
