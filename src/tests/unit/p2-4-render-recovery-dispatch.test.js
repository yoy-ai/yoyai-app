"use strict";
/**
 * [P2-4 2026-11-07] Dispatch-level coverage for browser_render_control recover.
 * Uses a fake base class + applyBrowserGovernanceMixin — deliberately does NOT
 * import tool-executor.js (its focus-guard seam has a pre-existing vitest
 * load failure tracked separately in the ledger; not a P2-4 regression).
 * Proves: recover verb routes through the JSON boundary (probe spec objects,
 * never functions), kill switch passthrough, and the updated action enum.
 */
const path = require("path");
const GOV = path.resolve(__dirname, "../../tool-handlers/browser-governance-tools.js");
const RENDER = path.resolve(__dirname, "../../tools/cdp-render.js");
const STATE = path.resolve(__dirname, "../../tools/cdp-state.js");

const { applyBrowserGovernanceMixin } = require(GOV);
const cdpRender = require(RENDER);
const cdpState = require(STATE);

// mixin mutates Klass.prototype IN PLACE (adds _browserGovernance; render_control uses no `this`)
function makeAgent() {
  class Agent {}
  applyBrowserGovernanceMixin(Agent);
  return new Agent();
}

function stubRender(fns) {
  const orig = { w: cdpRender.waitSettled, f: cdpRender.freshNav };
  if (fns.waitSettled) cdpRender.waitSettled = fns.waitSettled;
  if (fns.freshNav) cdpRender.freshNav = fns.freshNav;
  return () => {
    cdpRender.waitSettled = orig.w;
    cdpRender.freshNav = orig.f;
  };
}

test("D1: dispatch routes action=recover with JSON probe spec → recovered", async () => {
  const inst = makeAgent();
  const restore = stubRender({
    waitSettled: async () => ({ ok: true }),
    freshNav: async () => ({ ok: true }),
  });
  const origRt = cdpState.get("_cdpRuntime");
  cdpState.set("_cdpRuntime", {
    evaluate: async () => ({ result: { value: true } }),
  });
  try {
    const r = await inst._browserGovernance("browser_render_control", {
      action: "recover",
      why: "save button missing after SPA route change",
      verify: { selector: "#save-btn" },
    });
    expect(r.ok).toBe(true);
    expect(r.recovered).toBe(true);
    expect(r.rung).toBe(1);
  } finally {
    restore();
    cdpState.set("_cdpRuntime", origRt);
  }
});

test("D2: recover over JSON boundary with NO runtime → exhausted, never claims success", async () => {
  const inst = makeAgent();
  const restore = stubRender({
    waitSettled: async () => ({ ok: true }),
    freshNav: async () => ({ ok: true }),
  });
  const origRt = cdpState.get("_cdpRuntime");
  cdpState.set("_cdpRuntime", null);
  try {
    const r = await inst._browserGovernance("browser_render_control", {
      action: "recover",
      verify: { urlContains: "app.example.com" },
    });
    expect(r.ok).toBe(false);
    expect(r.exhausted).toBe(true);
    expect(r.recovered).toBe(false);
    expect(String(r.hint)).toMatch(/change strategy/i);
  } finally {
    restore();
    cdpState.set("_cdpRuntime", origRt);
  }
});

test("D3: action enum updated — recover accepted, garbage rejected with new hint", async () => {
  const inst = makeAgent();
  const bad = await inst._browserGovernance("browser_render_control", {
    action: "teleport",
  });
  expect(bad.ok).toBe(false);
  expect(bad.error).toContain("recover");
});

test("D4: kill switch passthrough via dispatch (env honored at tool layer)", async () => {
  const inst = makeAgent();
  const restore = stubRender({
    waitSettled: async () => {
      throw new Error("must not run");
    },
    freshNav: async () => {
      throw new Error("must not run");
    },
  });
  const prev = process.env.YOY_DISABLE_RENDER_RECOVERY;
  process.env.YOY_DISABLE_RENDER_RECOVERY = "1";
  try {
    const r = await inst._browserGovernance("browser_render_control", {
      action: "recover",
      verify: { selector: "#x" },
    });
    expect(r.killSwitch).toBe(true);
    expect(r.ok).toBe(false);
  } finally {
    restore();
    if (prev === undefined) delete process.env.YOY_DISABLE_RENDER_RECOVERY;
    else process.env.YOY_DISABLE_RENDER_RECOVERY = prev;
  }
});
