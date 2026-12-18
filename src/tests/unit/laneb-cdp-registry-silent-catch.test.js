// [LaneB b29 §5] pin test — cdp-registry quickCapture emulation-override silent catches.
// Fail-open semantics pinned: set-failure -> capture still proceeds at device scale;
// clear-failure -> skipped, no throw. Counters climb every failure; warn fires once.
// Zero real I/O: a fake _client is injected via cdp-state (getCDPClient reuses it).
// [C946 2026-11-12] converted from node-style runner to vitest suite (same proven
// pattern as #1811 g13-wiring/scroll-primitive and #1812 ui-gaps): assertion bodies
// are identical to the node version; the trailing process.exit tally is now a strict
// assert (fails === 0) plus a pinned total (8) so the suite cannot silently lose
// coverage. Node version ran green (8/8). console.warn spy + cdpState save/reset
// order preserved; cleanup moved into finally so a throw cannot leak the spy.
import { describe, it } from "vitest";
const assert = require("assert");
const cdpState = require("../../tools/cdp-state");
const registry = require("../../tools/cdp-registry.js");
// try/catch harness owned by helpers/try-tally (sole owner; was a byte-identical copy)
const tally = require("./helpers/try-tally")();

describe("cdp-registry quickCapture — emulation-override silent catches (LaneB b29 §5)", () => {
  it("fail-open contract suite (8 checks, verbatim from node-style runner)", async () => {
    const warns = [];
    const origWarn = console.warn;
    console.warn = (...a) => warns.push(a.join(" "));

    const t = tally.t; // call sites stay byte-identical

    const SENTINEL_PNG = "cXVpY2s=";
    const saved = {};
    for (const k of ["_client", "_cdpPage", "_cdpRuntime", "_activeTargetId"]) {
      saved[k] = cdpState.get(k);
    }
    const reset = () => {
      for (const k of Object.keys(saved)) cdpState.set(k, saved[k]);
    };

    try {
      const mkClient = (sendImpl) => ({ send: sendImpl });
      const page = { captureScreenshot: async () => ({ data: SENTINEL_PNG }) };
      cdpState.set("_cdpPage", page);

      // T1 set-override failure: capture still proceeds, counter climbs, warn-once
      cdpState.set(
        "_client",
        mkClient(async (m) => {
          if (m === "Emulation.setDeviceMetricsOverride") throw new Error("emulation rejected");
          if (m === "Emulation.clearDeviceMetricsOverride") return {};
          throw new Error("unexpected " + m);
        }),
      );
      const r1 = await registry.quickCapture({});
      t("set-override failure: fail-open capture proceeds at device scale", () => {
        assert.strictEqual(r1.ok, true);
        assert.strictEqual(r1.screenshot, SENTINEL_PNG);
        assert.strictEqual(r1.method, "cdp-quick");
      });
      t("set-override failure: no sticky reset flag (clear skipped)", () => {
        assert.strictEqual(r1._resetScale, undefined);
      });
      t("set-override failure: counted", () => {
        assert.strictEqual(registry.__laneBCounters().emulationSetFailures >= 1, true);
      });

      // T2 repeat failure: counter climbs, warn single-flight
      await registry.quickCapture({});
      await registry.quickCapture({});
      t("set-override warn-once (single-flight) after 3 failures", () => {
        assert.strictEqual(registry.__laneBCounters().emulationSetFailures >= 3, true);
        assert.strictEqual(
          warns.filter((w) => w.includes("[cdp-registry] Emulation.setDeviceMetricsOverride failed")).length,
          1,
        );
      });

      // T3 clear-override failure: no throw, counted, warned once
      cdpState.set(
        "_client",
        mkClient(async (m) => {
          if (m === "Emulation.clearDeviceMetricsOverride") throw new Error("clear rejected");
          return {};
        }),
      );
      const r3 = await registry.quickCapture({});
      t("clear-override failure: capture ok, no throw (fail-open pinned)", () => {
        assert.strictEqual(r3.ok, true);
        assert.strictEqual(r3.screenshot, SENTINEL_PNG);
      });
      t("clear-override failure: counted + warn-once", () => {
        assert.strictEqual(registry.__laneBCounters().emulationClearFailures >= 1, true);
        assert.strictEqual(
          warns.filter((w) => w.includes("[cdp-registry] Emulation.clearDeviceMetricsOverride failed")).length,
          1,
        );
      });

      // T4 happy path: zero visibility tax (no warns beyond the two single-flights, no counters beyond failures)
      const before = warns.length;
      const setF = registry.__laneBCounters().emulationSetFailures;
      const clrF = registry.__laneBCounters().emulationClearFailures;
      cdpState.set(
        "_client",
        mkClient(async () => ({})),
      );
      const r4 = await registry.quickCapture({});
      t("happy path: no warn, no counter bump (zero visibility tax)", () => {
        assert.strictEqual(r4.ok, true);
        assert.strictEqual(warns.length, before);
        assert.strictEqual(registry.__laneBCounters().emulationSetFailures, setF);
        assert.strictEqual(registry.__laneBCounters().emulationClearFailures, clrF);
      });

      // T5 test seam shape
      t("test seam: __laneBCounters returns a plain copy", () => {
        const c = registry.__laneBCounters();
        assert.strictEqual(typeof c.emulationSetFailures, "number");
        assert.strictEqual(Object.isFrozen(c), false);
      });
    } finally {
      reset();
      console.warn = origWarn;
    }

    // pinned: exactly 8 checks; any drift in coverage count is a failure
    assert.strictEqual(tally.pass, 8, `expected 8 checks, got ${tally.pass}`);
    assert.strictEqual(tally.fail, 0, `failed checks: ${tally.failures.join(" | ")}`);
  });
});
