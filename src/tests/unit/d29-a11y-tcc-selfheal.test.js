/**
 * D29 — Desktop／App 控制全鏈 — A11y TCC self-heal regression guard
 *
 * Card acceptance criterion: "TCC 一 block 即自癒" (the moment the Accessibility
 * grant is restored, the bridge must recognise it and stop reporting BLOCKED).
 *
 * D29-F001 (found by this test, RED before fix):
 *   a11y-bridge.js set `this.tccBlocked = true` on a blocked snapshot and NEVER
 *   cleared it. The flag was a one-way latch, so after a single transient block
 *   the bridge reported "Accessibility permission BLOCKED" for the rest of the
 *   app session even after the user granted the permission — the self-heal the
 *   card requires never happened. The consumer `_a11yClick` checks the flag
 *   UNCONDITIONALLY (a11y-tools.js), so every later click kept re-entering the
 *   permission-doctor path on a machine that was already fixed.
 *
 * These tests are deterministic and hermetic: `_exec` is stubbed, no helper
 * binary, no real macOS TCC state involved.
 */
const { describe, it, expect } = global;
const { A11yBridge } = require("../../tools/a11y-bridge");

/**
 * Build a bridge whose `_exec` follows a scripted "world state".
 * state.blocked === true  -> snapshot returns JSON null, windows list empty
 * state.blocked === false -> snapshot returns a real tree, windows non-empty
 */
function bridgeInWorld(state) {
  const b = new A11yBridge({ helperPath: "/test/a11y-tree" });
  b._exec = async (args) => {
    if (args[0] === "snapshot") {
      return state.blocked ? "null" : JSON.stringify({ role: "AXApplication", label: "Finder", children: [] });
    }
    if (args[0] === "windows") {
      return state.blocked ? "[]" : '[{"app":"Finder","title":"Home"}]';
    }
    return "a11y-tree v1.0.0";
  };
  return b;
}

describe("D29: A11y TCC self-heal", () => {
  it("starts with tccBlocked = false", () => {
    const b = new A11yBridge({ helperPath: "/test/a11y-tree" });
    expect(b.tccBlocked).toBe(false);
  });

  it("marks tccBlocked when a snapshot is null AND no windows are reported", async () => {
    const state = { blocked: true };
    const b = bridgeInWorld(state);
    const tree = await b.snapshot({});
    expect(tree).toBeNull();
    expect(b.tccBlocked).toBe(true);
  });

  // ── D29-F001 (RED before the fix) ──────────────────────────────────────
  it("CLEARS tccBlocked once a real snapshot succeeds again (self-heal on grant)", async () => {
    const state = { blocked: true };
    const b = bridgeInWorld(state);

    await b.snapshot({});
    expect(b.tccBlocked).toBe(true); // transiently blocked

    // User grants Accessibility permission in System Settings.
    state.blocked = false;
    const tree = await b.snapshot({});

    expect(tree).toBeTruthy(); // we really do have AX access now
    expect(b.tccBlocked).toBe(false); // ...so the latch MUST release
  });

  it("does not leave a stale BLOCKED latch that a consumer would re-read", async () => {
    const state = { blocked: true };
    const b = bridgeInWorld(state);
    await b.snapshot({});

    state.blocked = false;
    await b.snapshot({});

    // a11y-tools.js:_a11yClick reads `this._a11yBridge?.tccBlocked` before
    // deciding to launch the permission doctor — a stale true re-fires it.
    const clickWouldTriggerDoctor = b.tccBlocked === true;
    expect(clickWouldTriggerDoctor).toBe(false);
  });
});
