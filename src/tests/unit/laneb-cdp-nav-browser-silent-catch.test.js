/**
 * Lane B batch 10 — cdp-nav escalation-launch + cdp-browser listWindows silent catches.
 *
 * cdp-browser:227 — per-tab Browser.getWindowForTarget failure used to silently
 * set windowId=null for every tab (W2-MULTIWINDOW quietly dead). Now extracted
 * into _resolveWindowMap with counter + warn-once; fail-open semantics UNCHANGED.
 *
 * cdp-nav:228 — W30 escalation launch failure used to silently fall through to
 * the isolated-profile wall report (one-shot escalation vanished without a
 * trace). Now counter + warn-once; fail-open fall-through UNCHANGED. Full
 * hermetic drive of navigate() would require stubbing the whole CDP stack
 * (disproportionate); the catch wiring is pinned statically + the warn-once
 * helper is pinned live.
 *
 * Pins:
 *   1. lookup-fail ×2 tabs      -> null map + windowLookupFailed=2 + warn EXACTLY once
 *   2. warn-once across calls   -> second call silent, counter keeps counting (4)
 *   3. happy path               -> full map, ZERO counters, ZERO warns (no visibility tax)
 *   4. nav catch wiring         -> counter increment + warn-once + _profileModeOverride reset in catch
 *   5. nav warn-once live       -> exactly one warning, first error message carried
 *   6. reset                    -> counters zero, warn re-armed
 */
const path = require("path");
const fs = require("fs");

const REPO = path.resolve(__dirname, "..", "..", "..");
const SRC_TOOLS = path.join(REPO, "src/tools");
const cdpBrowser = require(path.join(SRC_TOOLS, "cdp-browser.js"));
const cdpNav = require(path.join(SRC_TOOLS, "cdp-nav.js"));

const { check, withWarnCapture, settle, summary } = require("./helpers/laneb-harness");

async function main() {
  // 1. fail-open per-tab lookup
  cdpBrowser.__laneBResetForTests();
  const badBrowser = {
    Browser: {
      getWindowForTarget: async () => {
        throw new Error("target gone");
      },
    },
  };
  const pages = [{ targetId: "t1" }, { targetId: "t2" }];
  const r1 = await withWarnCapture(() => cdpBrowser._resolveWindowMap(badBrowser, pages));
  check("fail-open: null windowIds preserved", r1.result.get("t1") === null && r1.result.get("t2") === null);
  check("counter: windowLookupFailed = 2", cdpBrowser.__laneBCounters().windowLookupFailed === 2);
  check("warn exactly once for 2 failures", r1.lines.length === 1 && /ungrouped/.test(r1.lines[0]));

  // 2. warn-once across calls, counter keeps counting
  const r2 = await withWarnCapture(() => cdpBrowser._resolveWindowMap(badBrowser, pages));
  check("warn-once: second call silent", r2.lines.length === 0);
  check("counter keeps counting (4)", cdpBrowser.__laneBCounters().windowLookupFailed === 4);

  // 3. happy path — zero visibility tax
  cdpBrowser.__laneBResetForTests();
  const goodBrowser = { Browser: { getWindowForTarget: async ({ targetId }) => ({ windowId: "W" + targetId }) } };
  const r3 = await withWarnCapture(() => cdpBrowser._resolveWindowMap(goodBrowser, pages));
  check("happy: windowIds resolved", r3.result.get("t1") === "Wt1" && r3.result.get("t2") === "Wt2");
  check(
    "happy: zero counters + zero warns",
    cdpBrowser.__laneBCounters().windowLookupFailed === 0 && r3.lines.length === 0,
  );

  // 4. cdp-nav escalation catch wiring (static pin)
  const navSrc = fs.readFileSync(path.join(SRC_TOOLS, "cdp-nav.js"), "utf8");
  const i = navSrc.indexOf("// Escalation launch failed");
  check("nav: escalation catch site present", i > 0);
  const after = navSrc.slice(i, i + 500);
  check("nav: counter increment wired", after.includes("escalationLaunchFailed += 1"));
  check("nav: warn-once wired", after.includes("_warnLaneBEscalationOnce(e)"));
  check("nav: fail-open preserved (override reset + fall-through)", after.includes('_profileModeOverride", null'));

  // 5. nav warn-once live behavior
  cdpNav.__laneBResetForTests();
  const r4 = await withWarnCapture(async () => {
    cdpNav.__laneBEscalationWarnOnceForTest(new Error("boom"));
    cdpNav.__laneBEscalationWarnOnceForTest(new Error("boom2"));
  });
  check(
    "nav: warn exactly once, first message carried",
    r4.lines.length === 1 &&
      /escalation launch failed/.test(r4.lines[0]) &&
      /boom/.test(r4.lines[0]) &&
      !/boom2/.test(r4.lines[0]),
  );

  // 6. reset restores zero-state
  cdpBrowser.__laneBResetForTests();
  cdpNav.__laneBResetForTests();
  check("reset: browser counters zero", cdpBrowser.__laneBCounters().windowLookupFailed === 0);
  check("reset: nav counters zero", cdpNav.__laneBCounters().escalationLaunchFailed === 0);

  summary("laneb-cdp-nav-browser-silent-catch");
  settle();
}

main().catch((e) => {
  console.error(e);
  settle(true);
});
