/**
 * W3 regression tests — open-only executor upgraded to a11y hand-off.
 * Uses the exported _buildOpenOnlyExecutor factory directly (DI seam) with
 * an injected fake bridge + fake exec — fully hermetic, no engine boot.
 */
const { describe, test, expect } = global;

const MOD = require("path").resolve(__dirname, "../../app-control/index.js");

function fakeBridge(overrides = {}) {
  const calls = [];
  return {
    calls,
    available: overrides.available !== false,
    isAvailable: async () => overrides.available !== false,
    getPermissionHint: () => "grant Accessibility in System Settings",
    smartClick: async (desc, o) => {
      calls.push(["click", desc, o]);
      return overrides.clickResult ?? "clicked";
    },
    findElement: async (desc, o) => {
      calls.push(["find", desc, o]);
      return overrides.findElement ?? { role: "button", label: "Save", ref: "e12" };
    },
    type: async (ref, text, o) => {
      calls.push(["type", ref, text, o]);
      return "typed";
    },
    snapshot: async (o) => {
      calls.push(["snapshot", o]);
      return (
        overrides.snapshot ?? [
          { role: "button", label: "OK", ref: "e1" },
          { role: "textField", label: "Name", ref: "e2" },
        ]
      );
    },
  };
}

function makeExec(bridge, execImpl) {
  const { _buildOpenOnlyExecutor } = require(MOD);
  return _buildOpenOnlyExecutor("Preview", { bridge, exec: execImpl ?? (async () => {}) });
}

describe("W3: open-only → a11y hand-off (G1 dead end)", () => {
  test("module exports the factory as a DI seam", () => {
    const mod = require(MOD);
    expect(typeof mod._buildOpenOnlyExecutor).toBe("function");
  });

  test("open stays OS-level — no bridge calls", async () => {
    const b = fakeBridge();
    const exec = makeExec(b);
    const r = await exec({ action: "open" });
    expect(String(r)).toContain("opened");
    expect(b.calls.length).toBe(0);
  });

  test("quit stays OS-level and reports closed", async () => {
    const b = fakeBridge();
    const exec = makeExec(b);
    const r = await exec({ action: "quit" });
    expect(String(r)).toContain("closed");
    expect(b.calls.length).toBe(0);
  });

  test("null bridge degrades with a clear a11y error", async () => {
    const exec = makeExec(null);
    const r = await exec({ action: "click", description: "Save button" });
    expect(String(r)).toContain("❌");
    expect(String(r)).toContain("a11y");
  });

  test("unavailable bridge surfaces the permission hint", async () => {
    const b = fakeBridge({ available: false });
    const exec = makeExec(b);
    const r = await exec({ action: "click", description: "Save" });
    expect(String(r)).toContain("❌");
    expect(String(r)).toContain("Accessibility");
  });

  test("click delegates to bridge.smartClick with app context", async () => {
    const b = fakeBridge();
    const exec = makeExec(b);
    const r = await exec({ action: "click", description: "Save button" });
    expect(String(r)).toContain("✅");
    expect(b.calls.some((c) => c[0] === "click" && c[1] === "Save button" && c[2] && c[2].app === "Preview")).toBe(
      true,
    );
  });

  test("click without a description fails fast with guidance", async () => {
    const b = fakeBridge();
    const exec = makeExec(b);
    const r = await exec({ action: "click" });
    expect(String(r)).toContain("❌");
    expect(String(r)).toContain("description");
  });

  test("type by description resolves ref then types", async () => {
    const b = fakeBridge();
    const exec = makeExec(b);
    const r = await exec({ action: "type", description: "Name field", text: "YOY" });
    expect(String(r)).toContain("✅");
    expect(b.calls.some((c) => c[0] === "type" && c[1] === "e12" && c[2] === "YOY")).toBe(true);
  });

  test("type by ref types directly without findElement", async () => {
    const b = fakeBridge();
    const exec = makeExec(b);
    const r = await exec({ action: "type", ref: "e7", text: "hello" });
    expect(String(r)).toContain("@e7");
    expect(b.calls.some((c) => c[0] === "type" && c[1] === "e7")).toBe(true);
    expect(b.calls.some((c) => c[0] === "find")).toBe(false);
  });

  test("find reports the located element with its ref", async () => {
    const b = fakeBridge();
    const exec = makeExec(b);
    const r = await exec({ action: "find", description: "Save" });
    expect(String(r)).toContain("@e12");
    expect(String(r)).toContain("Save");
  });

  test("read/snapshot returns interactive element list with refs", async () => {
    const b = fakeBridge();
    const exec = makeExec(b);
    const r = await exec({ action: "read" });
    expect(String(r)).toContain("interactive");
    expect(String(r)).toContain("@e1");
    expect(String(r)).toContain("@e2");
  });

  test("bridge throw degrades to ❌ with message, never crashes", async () => {
    const b = fakeBridge({ methods: {} });
    b.smartClick = async () => {
      throw new Error("timeout talking to helper");
    };
    const exec = makeExec(b);
    const r = await exec({ action: "click", description: "Save" });
    expect(String(r)).toContain("❌");
    expect(String(r)).toContain("timeout");
  });
});
