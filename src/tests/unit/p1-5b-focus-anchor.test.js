"use strict";
/**
 * p1-5b-focus-anchor.test.js — P1-5 Phase B: perception-anchored input validity.
 *
 * Covers the module contract (stamp/check/annotate) and the ToolExecutor wiring
 * (perception stamps, input blocked on stale focus, input allowed + annotated
 * after a successful restore). All DI — no real `open`, no real DesktopSense.
 */

// vitest globals (globals:true) — no import needed, matches focus-guard.test.js

function fakeSense(front, extras) {
  const e = extras || {};
  return {
    status() {
      return { ok: true, running: true, state: { focusApp: front.value, focusTitle: null } };
    },
    recentEvents() {
      return { ok: true, events: e.events || [] };
    },
  };
}

function loadModule() {
  const p = require.resolve("../../tools/focus-anchor");
  delete require.cache[p];
  return require("../../tools/focus-anchor");
}

describe("focus-anchor (P1-5 Phase B)", () => {
  let mod;
  let front;

  beforeEach(() => {
    delete process.env.YOY_DISABLE_FOCUS_ANCHOR;
    delete process.env.YOY_FOCUS_ANCHOR_MODE;
    front = { value: "Safari" };
    mod = loadModule();
    mod.setSense(fakeSense(front));
    mod._reset();
  });

  afterEach(() => {
    delete process.env.YOY_DISABLE_FOCUS_ANCHOR;
    delete process.env.YOY_FOCUS_ANCHOR_MODE;
    if (mod) mod.setSense(null);
  });

  it("fail-opens when nothing was ever perceived (no anchor)", async () => {
    const v = await mod.check("s1", {});
    expect(v.ok).toBe(true);
    expect(v.checked).toBe(false);
    expect(v.reason).toBe("no-anchor");
  });

  it("stamps the current frontmost app", () => {
    const r = mod.stamp("s1", { source: "test" });
    expect(r.stamped).toBe(true);
    expect(mod.getAnchor("s1").front).toBe("Safari");
  });

  it("passes when focus is unchanged since the perception", async () => {
    mod.stamp("s1", {});
    const v = await mod.check("s1", {});
    expect(v.ok).toBe(true);
    expect(v.stale).toBe(false);
    expect(v.frontNow).toBe("Safari");
  });

  it("recovers silently when the stolen focus can be restored", async () => {
    mod.stamp("s1", {});
    front.value = "System Settings"; // popup/notification stole focus
    let asked = null;
    const v = await mod.check("s1", {
      refocusFn: async (app) => {
        asked = app;
        front.value = "Safari"; // restore succeeded
        return true;
      },
      settleMs: 0,
    });
    expect(asked).toBe("Safari");
    expect(v.ok).toBe(true);
    expect(v.recovered).toBe(true);
    expect(v.frontNow).toBe("Safari");
  });

  it("BLOCKS with a re-perceive hint when focus cannot be restored", async () => {
    mod.stamp("s1", {});
    front.value = "System Settings";
    const v = await mod.check("s1", {
      refocusFn: async () => false,
      settleMs: 0,
    });
    expect(v.ok).toBe(false);
    expect(v.blocked).toBe(true);
    expect(v.frontAtAnchor).toBe("Safari");
    expect(v.frontNow).toBe("System Settings");
    expect(v.hint).toMatch(/Re-perceive/i);
  });

  it("reports popup risk from recent menu/window/dialog events", async () => {
    mod.setSense(
      fakeSense(front, {
        events: [{ type: "dialog_opened", at: new Date().toISOString() }],
      }),
    );
    mod.stamp("s1", {});
    const v = await mod.check("s1", { popupWindowMs: 5000 });
    expect(v.popupRisk).toBe(true);
  });

  it("fails open when focus telemetry is missing", async () => {
    front.value = null;
    mod.stamp("s2", {}); // stamped nothing
    const v = await mod.check("s2", {});
    expect(v.ok).toBe(true);
    expect(v.checked).toBe(false);
  });

  it("honours the kill switch", async () => {
    process.env.YOY_DISABLE_FOCUS_ANCHOR = "1";
    mod.stamp("s1", {});
    front.value = "Finder";
    const v = await mod.check("s1", { refocusFn: async () => false });
    expect(v.ok).toBe(true);
    expect(v.reason).toBe("kill-switch");
  });

  it("annotate mode warns instead of blocking", async () => {
    process.env.YOY_FOCUS_ANCHOR_MODE = "annotate";
    mod.stamp("s1", {});
    front.value = "Finder";
    const v = await mod.check("s1", { refocusFn: async () => false, settleMs: 0 });
    expect(v.ok).toBe(true);
    expect(v.stale).toBe(true);
    expect(v.wouldBlock).toBe(true);
    expect(v.warning).toMatch(/annotate mode/i);
  });

  it("annotate() returns null for a clean verdict and a compact object for a stale one", () => {
    expect(mod.annotate({ checked: true, stale: false, recovered: false })).toBe(null);
    const a = mod.annotate({
      checked: true,
      stale: true,
      recovered: false,
      frontAtAnchor: "Safari",
      frontNow: "Finder",
      popupRisk: true,
    });
    expect(a.stale).toBe(true);
    expect(a.frontNow).toBe("Finder");
    expect(a.popupRisk).toBe(true);
  });
});

describe("executor-focus-guard Phase B wiring", () => {
  let anchorMod;
  let applyFocusGuardMixin;
  let front;

  function makeExec() {
    class FakeExecutor {
      constructor() {
        this.calls = [];
      }
      async _takeScreenshot() {
        this.calls.push("_takeScreenshot");
        return { success: true };
      }
      async _perceive() {
        this.calls.push("_perceive");
        return { success: true };
      }
      async _mouseClick(x, y) {
        this.calls.push("mouse_click:" + x + "," + y);
        return { success: true, clickedAt: [x, y] };
      }
      async _typeText(t) {
        this.calls.push("type:" + t);
        return { success: true };
      }
      async _pressKey(k) {
        this.calls.push("key:" + k);
        return { success: true };
      }
      async _focusWindow(title) {
        this.calls.push("focus:" + title);
        return { success: true };
      }
    }
    applyFocusGuardMixin(FakeExecutor);
    return new FakeExecutor();
  }

  beforeEach(() => {
    delete process.env.YOY_DISABLE_FOCUS_ANCHOR;
    delete process.env.YOY_DISABLE_FOCUS_GUARD;
    delete process.env.YOY_FOCUS_ANCHOR_MODE;
    front = { value: "Safari" };
    anchorMod = require("../../tools/focus-anchor");
    anchorMod.setSense(fakeSense(front));
    anchorMod._reset();
    const wire = require.resolve("../../tool-handlers/executor-focus-guard");
    delete require.cache[wire];
    applyFocusGuardMixin = require("../../tool-handlers/executor-focus-guard").applyFocusGuardMixin;
  });

  afterEach(() => {
    delete process.env.YOY_FOCUS_ANCHOR_MODE;
    if (anchorMod) anchorMod.setSense(null);
  });

  it("a perception tool stamps the anchor", async () => {
    const ex = makeExec();
    await ex._takeScreenshot();
    expect(anchorMod.getAnchor("tool-executor").front).toBe("Safari");
    expect(anchorMod.getAnchor("tool-executor").source).toBe("take_screenshot");
  });

  it("lets the input through when focus is intact", async () => {
    const ex = makeExec();
    await ex._takeScreenshot();
    const r = await ex._mouseClick(100, 200);
    expect(r.success).toBe(true);
    expect(ex.calls).toContain("mouse_click:100,200");
  });

  it("BLOCKS mouse_click when focus was stolen after the perception", async () => {
    const ex = makeExec();
    await ex._takeScreenshot();
    front.value = "System Settings";
    const r = await ex._mouseClick(100, 200);
    expect(r.success).toBe(false);
    expect(r.blocked).toBe(true);
    expect(r.focusStolen).toBe(true);
    expect(r.error).toMatch(/FOCUS_STOLEN/);
    expect(r.hint).toMatch(/Re-perceive/i);
    // the real click MUST NOT have happened
    expect(ex.calls).not.toContain("mouse_click:100,200");
  });

  it("BLOCKS keyboard_type and press_key on stale focus too", async () => {
    const ex = makeExec();
    await ex._perceive();
    front.value = "Mail";
    const r1 = await ex._typeText("hunter2");
    const r2 = await ex._pressKey("Enter");
    expect(r1.blocked).toBe(true);
    expect(r2.blocked).toBe(true);
    expect(ex.calls).not.toContain("type:hunter2");
    expect(ex.calls).not.toContain("key:Enter");
  });

  it("re-anchors after an explicit focus_window so subsequent input is allowed", async () => {
    const ex = makeExec();
    await ex._perceive(); // anchored on Safari
    front.value = "Mail";
    await ex._focusWindow("Mail"); // stamped on Mail after the call
    const r = await ex._mouseClick(10, 10);
    expect(r.success).toBe(true);
    expect(ex.calls).toContain("mouse_click:10,10");
  });

  it("stays fail-open when nothing has been perceived yet", async () => {
    const ex = makeExec();
    const r = await ex._mouseClick(5, 5);
    expect(r.success).toBe(true);
    expect(ex.calls).toContain("mouse_click:5,5");
  });
});
