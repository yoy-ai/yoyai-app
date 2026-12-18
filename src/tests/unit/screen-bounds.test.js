// ══ [2026-11-13] Screen-bounds preflight guard ══════════════════════════════
// Regression born from the 2026-11-12/13 Azure-portal session (Brian):
//   The "Add a platform" custom dropdown rendered its options OFF-SCREEN at
//   (-9700,-9952). a11y find returned those coords, the agent clicked, and the
//   click silently no-op'd — no error, no feedback, many turns burned.
//   This guard refuses out-of-bounds coordinates BEFORE the mouse ever moves,
//   with a hint naming the cause and the correct recovery path.
//
// NOTE: vi.doMock cannot intercept this CJS module's internal require("electron")
// under vitest v4 (native require bypasses the mock registry), so we use the
// module's dependency-injection hook __setProbeForTest instead — deterministic.
const { describe, it, expect, beforeEach } = global;
const guard = require("../../tools/screen-bounds.js");

function injectDisplays(displays) {
  guard.__setProbeForTest(() => ({
    displays: displays.map((d, i) => ({
      x: d.x,
      y: d.y,
      width: d.width,
      height: d.height,
      label: `display#${i}`,
    })),
    primary: displays[0] || null,
  }));
}

describe("screen-bounds guard", () => {
  beforeEach(() => {
    guard.__setProbeForTest(null); // restore real electron probe
  });

  it("allows a point inside the primary display", () => {
    injectDisplays([{ x: 0, y: 0, width: 2560, height: 1440 }]);
    const r = guard.checkPoint(640, 512);
    expect(r.ok).toBe(true);
    expect(r.screenInventory.displayCount).toBe(1);
    expect(r.screenInventory.unavailable).toBe(false);
  });

  it("REFUSES the Azure-portal offscreen point (-9700,-9952) with actionable hint", () => {
    injectDisplays([{ x: 0, y: 0, width: 2560, height: 1440 }]);
    const r = guard.checkPoint(-9700, -9952);
    expect(r.ok).toBe(false);
    expect(r.reason).toContain("outside every connected display");
    expect(r.hint).toContain("Do NOT retry the same coordinates");
    expect(r.hint).toContain("keyboard");
    expect(r.screenInventory.displayCount).toBe(1);
  });

  it("allows a point on a SECONDARY display (multi-monitor union)", () => {
    injectDisplays([
      { x: 0, y: 0, width: 2560, height: 1440 },
      { x: 2560, y: 0, width: 1920, height: 1080 },
    ]);
    const r = guard.checkPoint(3000, 500);
    expect(r.ok).toBe(true);
    expect(r.screenInventory.displayCount).toBe(2);
  });

  it("refuses a point past the right edge of the last display", () => {
    injectDisplays([
      { x: 0, y: 0, width: 2560, height: 1440 },
      { x: 2560, y: 0, width: 1920, height: 1080 },
    ]);
    const r = guard.checkPoint(4600, 100); // 2560+1920=4480 → outside
    expect(r.ok).toBe(false);
    expect(r.hint).toContain("display#1");
  });

  it("degrades OPEN when probe throws (headless/QA hosts)", () => {
    guard.__setProbeForTest(() => {
      throw new Error("no electron in this process");
    });
    const r = guard.checkPoint(-9700, -9952);
    expect(r.ok).toBe(true); // cannot judge → allow, never dead-end
    expect(r.screenInventory.unavailable).toBe(true);
  });

  it("checkSegment flags which edge is out of bounds", () => {
    injectDisplays([{ x: 0, y: 0, width: 2560, height: 1440 }]);
    const to = guard.checkSegment(100, 100, -9700, -9952);
    expect(to.ok).toBe(false);
    expect(to.edge).toBe("to");
    const from = guard.checkSegment(-1, -1, 100, 100);
    expect(from.ok).toBe(false);
    expect(from.edge).toBe("from");
  });

  it("refusalResult carries tool name + inventory for the AI", () => {
    injectDisplays([{ x: 0, y: 0, width: 2560, height: 1440 }]);
    const check = guard.checkPoint(-9700, -9952);
    const out = guard.refusalResult(check, "mouse_click");
    expect(out.success).toBe(false);
    expect(out.blocked).toBe("screen-bounds");
    expect(out.tool).toBe("mouse_click");
    expect(out.hint).toBeTruthy();
    expect(out.screenInventory.displayCount).toBe(1);
  });

  it("cache: valid hits reuse inventory; invalidateCache changes verdicts", () => {
    injectDisplays([{ x: 0, y: 0, width: 100, height: 100 }]);
    expect(guard.checkPoint(50, 50).ok).toBe(true);
    expect(guard.checkPoint(50, 50).ok).toBe(true);
    guard.invalidateCache();
    expect(guard.checkPoint(150, 150).ok).toBe(false);
  });
});
