/**
 * p28-u003 — Chrome/Edge renderer readable by UIA
 *
 * Two contracts locked:
 *  A. YOY-launched browsers carry --force-renderer-accessibility (args.push,
 *     once, with a YOY_NO_RENDERER_A11Y=1 opt-out). Without it the UIA walk of
 *     a Chrome window returns an empty Pane — measured, 0 usable children.
 *  B. When a browser snapshot comes back effectively empty the bridge records
 *     WHY (browserRendererBlind + actionable hint) instead of silently handing
 *     back an empty tree that makes the agent plan clicks blind. An empty tree
 *     has no className/label, so the caller's app context is the browser signal.
 *
 * House pattern: pure CJS, vitest globals injected by the runner (r49 style).
 */
const fs = require("fs");
const path = require("path");

const REPO = path.resolve(__dirname, "..", "..", "..");
const LAUNCH_SRC = path.join(REPO, "src/tools/cdp-launch.js");
const BRIDGE_SRC = path.join(REPO, "src/tools/a11y-bridge-windows.js");

const WindowsA11yBridge = require(BRIDGE_SRC);

describe("p28-u003 snapshot diagnostics", () => {
  const bridge = new WindowsA11yBridge();

  it("G1 empty Chrome tree is flagged as renderer-blind with the flag hint", () => {
    const d = bridge._diagnoseTree([], { app: "chrome" });
    expect(d.nodeCount).toBe(0);
    expect(d.effectivelyEmpty).toBe(true);
    expect(d.browserRendererBlind).toBe(true);
    expect(d.hint).toContain("--force-renderer-accessibility");
    expect(d.hint).toContain("CDP");
  });

  it("G2 empty non-browser tree suggests vision, not a browser flag", () => {
    const d = bridge._diagnoseTree([{ role: "Pane", label: "Some App", className: "Notepad" }], { app: "notepad" });
    expect(d.effectivelyEmpty).toBe(true);
    expect(d.browserRendererBlind).toBe(false);
    expect(d.hint).toContain("vision");
  });

  it("G3 a healthy tree reports no diagnostics noise", () => {
    const tree = Array.from({ length: 40 }, (_, i) => ({
      role: "Button",
      label: "b" + i,
      className: "Chrome_RenderWidgetHostHWND",
    }));
    const d = bridge._diagnoseTree(tree, { app: "chrome" });
    expect(d.nodeCount).toBe(40);
    expect(d.effectivelyEmpty).toBe(false);
    expect(d.browserRendererBlind).toBe(false);
    expect(d.hint).toBeNull();
  });

  it("G4 browser detection also works off the window label", () => {
    const d = bridge._diagnoseTree([{ role: "Window", label: "Edge - New Tab", className: "X" }]);
    expect(d.browserRendererBlind).toBe(true);
  });

  it("G5 snapshot() records diagnostics for the caller", async () => {
    const b = new WindowsA11yBridge();
    // Test-harness stub: snapshot() guards on `process.platform === "win32"`.
    // The production guard is CORRECT (UIA is Windows-only); the test stubs the
    // flag so the snapshot→diagnose→record path is exercisable on macOS dev
    // (same attribution as p28-u002: fix the harness, not the bridge).
    b._isWindows = true;
    b._runPowerShell = async () => "[]";
    await b.snapshot({ depth: 2, app: "chrome" });
    const d = b.lastSnapshotDiagnostics();
    expect(d).not.toBeNull();
    expect(d.effectivelyEmpty).toBe(true);
    expect(d.browserRendererBlind).toBe(true);
  });

  it("G6 diagnostics never throw on a null/garbage payload", () => {
    expect(() => bridge._diagnoseTree(null)).not.toThrow();
    expect(() => bridge._diagnoseTree({ weird: true })).not.toThrow();
    expect(bridge.lastSnapshotDiagnostics).toBeTypeOf("function");
  });
});

describe("p28-u003 launch-arg source guards", () => {
  const launch = fs.readFileSync(LAUNCH_SRC, "utf8");

  it("S1 the flag is actually pushed into the launch args", () => {
    expect(launch).toContain('args.push("--force-renderer-accessibility")');
  });

  it("S2 an opt-out exists so perf-sensitive runs can disable it", () => {
    expect(launch).toContain("YOY_NO_RENDERER_A11Y");
  });

  it("S3 the flag is never retro-applied by killing the user's browser", () => {
    const bridge = fs.readFileSync(BRIDGE_SRC, "utf8");
    expect(bridge).not.toMatch(/taskkill[^\n]*chrome/i);
  });
});
