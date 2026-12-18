// [LaneB b28 §5] pin test — cdp-session-store / cdp-session silent-catch signals
// Fail-open semantics pinned: corrupt store -> fresh store; write failure -> no throw;
// teardown failure -> swallowed after one warn (counter keeps counting).
// [C947 2026-11-12] converted from node-style runner to vitest suite (same proven
// pattern as #1811 g13-wiring/scroll-primitive, #1812 ui-gaps, #1813 g15/laneb-cdp-registry):
// assertion bodies are identical to the node version; the trailing process.exit tally
// is now a strict assert (fails === 0) plus a pinned total (8) so the suite cannot
// silently lose coverage. Node version ran green (8/8). console.warn spy and the
// _setStorePathForTests redirection are restored in finally; T4 source pins keep
// reading the real file (no require.cache mutation — modules loaded normally).
import { describe, it } from "vitest";
const assert = require("assert");
const fs = require("fs");
const os = require("os");
const path = require("path");

const store = require("../../tools/cdp-session-store.js");
const session = require("../../tools/cdp-session.js");
// try/catch harness owned by helpers/try-tally (sole owner; was a byte-identical copy)
const tally = require("./helpers/try-tally")();

describe("cdp-session-store / cdp-session — silent-catch signals (LaneB b28 §5)", () => {
  it("fail-open contract suite (8 checks, verbatim from node-style runner)", () => {
    const warns = [];
    const origWarn = console.warn;
    console.warn = (...a) => warns.push(a.join(" "));

    const t = tally.t; // call sites stay byte-identical

    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "laneb-cdp-store-"));
    const p = path.join(tmp, "store.json");

    try {
      store._setStorePathForTests(p);

      // T1+T6 corrupt-load: fresh-store fallback + counter + warn-once single-flight
      fs.writeFileSync(p, "{not-json");
      const j1 = store._load();
      t("corrupt load returns fresh store (fail-open pinned)", () => {
        assert.deepStrictEqual(j1, { version: 1, origins: {}, lastSession: null });
      });
      store._load(); // second failure — counter climbs, warn stays once
      t("corrupt loads counted (2) but warn fires once (single-flight)", () => {
        assert.strictEqual(store.__laneBCounters().corruptLoad >= 2, true);
        assert.strictEqual(warns.filter((w) => w.includes("[cdp-session-store] store read/parse failed")).length, 1);
      });

      // T2 atomic-write failure: unreachable dir -> no throw, counted, warned once
      store._setStorePathForTests(path.join(tmp, "no", "such", "dir", "s.json"));
      t("atomic write failure does not throw (fail-open pinned)", () => {
        assert.doesNotThrow(() => {
          // recordAttach triggers _load + _atomicWrite; load path ok (fresh), write fails
          store.recordAttach({ ok: true }, { profileMode: "test" });
        });
      });
      t("atomic write failure counted + warned once", () => {
        assert.strictEqual(store.__laneBCounters().atomicWrite >= 1, true);
        assert.strictEqual(warns.filter((w) => w.includes("atomic write failed")).length, 1);
      });

      // T3 store counters hook shape
      t("store __laneBCounters exposes pathFallback/corruptLoad/atomicWrite", () => {
        const c = store.__laneBCounters();
        assert.deepStrictEqual(Object.keys(c).sort(), ["atomicWrite", "corruptLoad", "pathFallback"]);
      });

      // T4 session source pin — counters + warn-once present, no rethrow (fail-open intact)
      const src = fs.readFileSync(path.join(__dirname, "../../tools/cdp-session.js"), "utf8");
      t("session source pins: disconnect close counter + warn-once + no rethrow", () => {
        assert.ok(src.includes("_disconnectCloseErrors += 1;"), "disconnect counter increment");
        assert.ok(src.includes("if (!_disconnectCloseWarned)"), "warn-once guard");
        assert.ok(
          !/disconnect[\s\S]{0,400}throw err/.test(src.split("_disconnectCloseErrors")[1].slice(0, 400)),
          "no rethrow",
        );
      });
      t("session source pins: kill-group fallback counter + warn-once", () => {
        assert.ok(src.includes("_killGroupFallbackErrors += 1;"), "kill fallback counter");
        assert.ok(src.includes("if (!_killGroupFallbackWarned)"), "warn-once guard");
      });

      // T5 session counters hook shape (module loads clean on fresh import, no CDP needed)
      t("session __laneBCounters exposes disconnectClose/killGroupFallback at 0", () => {
        const c = session.__laneBCounters();
        assert.strictEqual(c.disconnectClose, 0);
        assert.strictEqual(c.killGroupFallback, 0);
      });
    } finally {
      // restore the real store path so sibling suites see the default location
      store._setStorePathForTests(null);
      console.warn = origWarn;
    }

    // pinned: exactly 8 checks; any drift in coverage count is a failure
    assert.strictEqual(tally.pass, 8, `expected 8 checks, got ${tally.pass}`);
    assert.strictEqual(tally.fail, 0, `failed checks: ${tally.failures.join(" | ")}`);
  });
});
