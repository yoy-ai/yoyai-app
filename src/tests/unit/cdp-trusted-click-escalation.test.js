// [FIX-TRUSTED-CLICK 2026-11-05] Regression tests — cdp-interact click() trusted-input escalation.
// Contract: when the synthetic el.click() path returns ok:true but verified:false
// (no URL/text change), click() MUST escalate once to Input.dispatchMouseEvent
// at the element's viewport center and merge the outcome into the result.
// Hardened widgets (WP login, OAuth walls) ignore isTrusted=false clicks — this
// was Boss's "fields filled but the blue Log In button never engages" failure.
// Test strategy: REAL modules (no module mocks), fake CDP domain objects injected
// via the real cdp-state accessor seam — same proven pattern as r137.
import { describe, it, expect } from "vitest";
const path = require("path");

const TOOLS = path.join(__dirname, "..", "..", "tools");
const cdpState = require(path.join(TOOLS, "cdp-state.js"));
const { click } = require(path.join(TOOLS, "cdp-interact.js"));

function makeRuntime(mainResult, ptValue, beforeVal, afterVal) {
  let evalSeq = 0;
  return {
    evaluate: async (opts) => {
      if (opts.awaitPromise === true) {
        return { result: { value: JSON.stringify(mainResult) } };
      }
      if (opts.expression.includes("getBoundingClientRect")) {
        return { result: { value: ptValue } };
      }
      // before/after snapshot pair — alternate by call order
      evalSeq += 1;
      return {
        result: { value: evalSeq % 2 === 1 ? beforeVal : afterVal },
      };
    },
  };
}

describe("cdp-interact click trusted escalation", () => {
  it("T1: escalates to Input.dispatchMouseEvent when synthetic click makes no change", async () => {
    cdpState.reset();
    const dispatchCalls = [];
    cdpState.set("_client", {});
    cdpState.set(
      "_cdpRuntime",
      makeRuntime(
        { ok: true, verified: false, urlChanged: false, contentChanged: false, elementGone: false, verifyStage: 2 },
        JSON.stringify({ cx: 120, cy: 340 }),
        JSON.stringify({ url: "https://site/wp-login.php", t: "login form" }),
        JSON.stringify({ url: "https://site/wp-admin/", t: "Dashboard" }),
      ),
    );
    cdpState.set("_cdpInput", {
      dispatchMouseEvent: async (ev) => {
        dispatchCalls.push(ev.type);
      },
    });

    const res = await click("#wp-submit");

    expect(dispatchCalls).toEqual(["mouseMoved", "mousePressed", "mouseReleased"]);
    expect(res.trustedEscalation).toBe(true);
    expect(res.verified).toBe(true);
    expect(res.urlChanged).toBe(true);
    expect(res.contentChanged).toBe(true);
  });

  it("T2: does NOT escalate when the synthetic click already verified", async () => {
    cdpState.reset();
    const dispatchCalls = [];
    cdpState.set("_client", {});
    cdpState.set(
      "_cdpRuntime",
      makeRuntime(
        { ok: true, verified: true, urlChanged: true, contentChanged: true, elementGone: false, verifyStage: 1 },
        JSON.stringify({ cx: 120, cy: 340 }),
        "{}",
        "{}",
      ),
    );
    cdpState.set("_cdpInput", {
      dispatchMouseEvent: async (ev) => {
        dispatchCalls.push(ev.type);
      },
    });

    const res = await click("a.nav-link");

    expect(dispatchCalls).toEqual([]);
    expect(res.trustedEscalation).toBeUndefined();
    expect(res.verified).toBe(true);
    expect(res.ok).toBe(true);
  });

  it("T3: keeps the original result when Input domain is unavailable (no crash, no hang)", async () => {
    cdpState.reset();
    cdpState.set("_client", {});
    cdpState.set(
      "_cdpRuntime",
      makeRuntime(
        { ok: true, verified: false, urlChanged: false, contentChanged: false, elementGone: false, verifyStage: 2 },
        JSON.stringify({ cx: 10, cy: 10 }),
        "{}",
        "{}",
      ),
    );
    // _cdpInput intentionally absent — escalation must be a no-op

    const res = await click("#btn");

    expect(res.ok).toBe(true);
    expect(res.trustedEscalation).toBeUndefined();
    expect(res.verified).toBe(false);
  });
});
