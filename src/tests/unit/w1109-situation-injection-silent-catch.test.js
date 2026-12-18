"use strict";
/**
 * W1109 silent-catch pin test — situation-injection (Bible §5)
 *
 * Pins the observability added to getSituationInjection's census-flagged
 * silent catches. Contract under test (fail-open control flow UNCHANGED):
 *  1. seams-require failure → block OFF, logger.warn fires EXACTLY ONCE
 *     per process (persistent outage must be visible, repetition is noise)
 *  2. whole-builder throw → '' returned (IRON RULE held), warn once
 *  3. per-section throw (identity/desktop-event/frontmost/tab-lane) →
 *     section skipped, rest of block still rendered, debug trail left
 *  4. healthy seam still renders the exact pre-fix [SITUATION] output —
 *     zero regression on the happy path
 *  5. warn-once resets via exported test hook (no cross-test bleed)
 *
 * Lane: fix/situation-injection-silent-catch (base 798f40dd0)
 */
// vitest globals:true -- describe/test/expect are injected (repo convention)
const logger = require("../../runtime/logger");

const inj = require("../../runtime/sdk/situation-injection");
const { getSituationInjection, _resetWarnFlagsForTests } = inj;

// -- logger spy: capture warn/debug calls without touching global state -------
function spyLogger() {
  const warns = [];
  const debugs = [];
  const origWarn = logger.warn;
  const origDebug = logger.debug;
  logger.warn = (msg) => warns.push(String(msg));
  logger.debug = (msg) => debugs.push(String(msg));
  return {
    warns,
    debugs,
    restore() {
      logger.warn = origWarn;
      logger.debug = origDebug;
    },
  };
}

// -- seam fixtures -------------------------------------------------------------
function healthyAx() {
  return {
    watcher: { lastTabs: () => [{ title: "YOY Dashboard", url: "https://app.yoy.local/home" }] },
    safariWatcher: { lastTabs: () => [] },
    firefoxWatcher: { lastTabs: () => [] },
    sense: {
      recentEvents: () => ({ ok: true, events: [] }),
      status: () => ({ state: { focusApp: "Safari", apps: [{ name: "Safari" }] } }),
    },
    identityCard: { cardsFor: () => [{ account: "boss@yoy.local", loginOk: true }] },
  };
}

describe("W1109 situation-injection silent-catch pins", () => {
  let spy;
  beforeEach(() => {
    _resetWarnFlagsForTests();
    spy = spyLogger();
  });
  afterEach(() => spy.restore());

  test("1. seams-require failure → block OFF + warn EXACTLY ONCE (not per turn)", () => {
    const boom = new Error("Cannot find module '../../tools/browser-tab-watcher'");
    // ax present but every property lookup explodes → falls into the seams catch
    const evilAx = new Proxy(
      {},
      {
        get: () => {
          throw boom;
        },
      },
    );
    const out1 = getSituationInjection({ ax: evilAx });
    const out2 = getSituationInjection({ ax: evilAx });
    expect(out1).toBe("");
    expect(out2).toBe("");
    const seamWarns = spy.warns.filter((w) => w.includes("[situation]"));
    expect(seamWarns.length).toBe(1); // once per process, not per turn
    expect(seamWarns[0]).toContain("seams unavailable");
    expect(seamWarns[0]).toContain(boom.message);
  });

  test("2. whole-builder throw → '' returned, IRON RULE held, warn once", () => {
    // Real outer-catch path, no production test hook: a throwing title getter
    // explodes inside tabs.map (outside every inner try) → outer catch.
    const ax = healthyAx();
    ax.watcher = {
      lastTabs: () => [
        {
          get title() {
            throw new Error("tab title getter poisoned");
          },
          url: "https://x.local",
        },
      ],
    };
    const out = getSituationInjection({ ax });
    expect(out).toBe("");
    const blockWarns = spy.warns.filter((w) => w.includes("block builder failed"));
    expect(blockWarns.length).toBe(1);
    expect(blockWarns[0]).toContain("IRON RULE held");
    expect(blockWarns[0]).toContain("tab title getter poisoned");
  });

  test("3a. identity section throw → section skipped, rest of block survives", () => {
    const ax = healthyAx();
    ax.identityCard = {
      cardsFor: () => {
        throw new Error("idcard rw lock poisoned");
      },
    };
    const out = getSituationInjection({ ax });
    expect(out).toContain("[SITUATION]");
    expect(out).toContain("browsers chrome(1tab)");
    expect(out).toContain("front=Safari"); // frontmost still rendered
    expect(out).not.toContain("accounts:"); // broken section gone
    expect(
      spy.debugs.some((d) => d.includes("identity section skipped") && d.includes("idcard rw lock poisoned")),
    ).toBe(true);
    expect(spy.warns.filter((w) => w.includes("[situation]")).length).toBe(0); // per-item = debug, not warn
  });

  test("3b. desktop-event section throw → skipped silently-with-trail, block survives", () => {
    const ax = healthyAx();
    ax.sense = {
      recentEvents: () => {
        throw new Error("ring buffer corrupted");
      },
      status: () => ({ state: { focusApp: "Finder" } }),
    };
    const out = getSituationInjection({ ax });
    expect(out).toContain("browsers chrome(1tab)");
    expect(out).toContain("front=Finder");
    expect(out).not.toContain("desktop-event:");
    expect(
      spy.debugs.some((d) => d.includes("desktop-event section skipped") && d.includes("ring buffer corrupted")),
    ).toBe(true);
  });

  test("3c. tab-lane throw → lane skipped with trail, other lanes + sections survive", () => {
    const ax = healthyAx();
    ax.safariWatcher = {
      lastTabs: () => {
        throw new Error("AX watcher dead");
      },
    };
    const out = getSituationInjection({ ax });
    expect(out).toContain("browsers chrome(1tab)");
    expect(out).not.toContain("browsers safari");
    expect(spy.debugs.some((d) => d.includes("tab lane 'safari' skipped") && d.includes("AX watcher dead"))).toBe(true);
  });

  test("4. healthy seam → identical pre-fix happy-path output, zero warns/debugs", () => {
    const out = getSituationInjection({ ax: healthyAx() });
    expect(out).toContain("[SITUATION]");
    expect(out).toContain("browsers chrome(1tab): YOY Dashboard");
    expect(out).toContain("accounts: app.yoy.local=boss@yoy.local");
    expect(out).toContain("front=Safari apps:Safari");
    expect(spy.warns.length).toBe(0);
    expect(spy.debugs.length).toBe(0);
  });

  test("5. warn-once flags are per-process and resettable (test hook works)", () => {
    expect(typeof _resetWarnFlagsForTests).toBe("function");
    const evilAx = new Proxy(
      {},
      {
        get: () => {
          throw new Error("seams gone again");
        },
      },
    );
    getSituationInjection({ ax: evilAx });
    expect(spy.warns.filter((w) => w.includes("[situation]")).length).toBe(1);
    _resetWarnFlagsForTests();
    getSituationInjection({ ax: evilAx });
    expect(spy.warns.filter((w) => w.includes("[situation]")).length).toBe(2); // reset → warns again
  });
});
