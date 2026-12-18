/**
 * w-quiet-internal-toasts — Boss directive 2026-11-02 20:15
 *
 * "each agent keeps popping green/black toasts at the user telling them what
 *  index rebuilt, what got learned, what merged — stop showing that. The user
 *  does not need to know. The machine just has to work."
 *
 * Pins the quiet layer at all four places that can paint machine noise on screen:
 *  1. central showToast (ui-utilities.js)      — informational + internal match → suppressed
 *  2. smart-merge banner (index-inline-1.js)   — never painted into the transcript
 *  3. ai corner toast (ai-assistant-tab.js)    — green success toasts respect the policy
 *  4. tool-running label (index-inline-1.js)   — "working", not "web_search"
 * and pins the escape hatch + the hard rule that errors are NEVER suppressed.
 */
const fs = require("fs");
const path = require("path");
const ROOT = path.join(__dirname, "../../..");

const read = (rel) => fs.readFileSync(path.join(ROOT, rel), "utf8");
const uiUtilities = read("src/renderer/js/ui-utilities.js");
const inline =
  read("src/renderer/js/index-inline-relay-listeners.js") + // [u243 seam-4] _quiet + SmartMerge banner
  read("src/renderer/js/index-inline-1.js");
const aiTab = read("src/renderer/js/ai-assistant-tab.js");

describe("quiet mode: internal-ops toasts", () => {
  it("central showToast suppresses informational internal toasts before painting", () => {
    expect(uiUtilities).toContain("function isInternalToast(msg)");
    expect(uiUtilities).toContain("window._internalToastsEnabled = internalToastsEnabled");
    const gateIdx = uiUtilities.indexOf("if (informational && !internalToastsEnabled() && isInternalToast(msg))");
    const paintIdx = uiUtilities.indexOf("toast.textContent = msg;");
    expect(gateIdx).toBeGreaterThan(0);
    expect(paintIdx).toBeGreaterThan(gateIdx); // suppression must run BEFORE paint
  });

  it("errors, warnings and failover states are never suppressed", () => {
    // the gate only covers "", success and info
    const m = uiUtilities.match(/const informational = ([^;]+);/);
    expect(m).toBeTruthy();
    const expr = m[1];
    expect(expr).not.toMatch(/error/);
    expect(expr).not.toMatch(/warning/);
    expect(expr).not.toMatch(/failover/);
    // failover styling path still intact
    expect(uiUtilities).toContain('toast.className = "toast show failover-toast"');
  });

  it("covers every message the learning-event listener fires", () => {
    // These are the literal strings index-inline-1 emits for learning events.
    const emitted = [
      "📚 Learned a lesson",
      "⚡ Issue captured for learning (x)",
      "🧠 Pattern recognized (seen 3 times)",
      "🔍 Searched memories",
      "💾 Checkpoint saved",
      "🔄 Switched topic",
    ];
    const patterns = [...uiUtilities.matchAll(/^\s*\/(.+?)\/([gimsuy]*),\s*$/gm)].map((m) => new RegExp(m[1], m[2]));
    expect(patterns.length).toBeGreaterThanOrEqual(10);
    for (const msg of emitted) {
      const hit = patterns.some((re) => re.test(msg));
      expect(hit, `quiet layer must match: ${msg}`).toBe(true);
    }
  });

  it("smart-merge banner is logged, not painted", () => {
    const idx = inline.indexOf("window.YOY.onSmartMergeNotify");
    const seg = inline.slice(idx, idx + 700);
    expect(seg).toContain("SmartMerge notify: ");
    expect(seg).toContain("_internalToastsEnabled");
    const gate = seg.indexOf("_internalToastsEnabled");
    const paint = seg.indexOf('document.getElementById("messages")');
    expect(gate).toBeGreaterThan(0);
    expect(paint).toBeGreaterThan(gate);
  });

  it("ai corner toast respects the same policy for non-error types", () => {
    const idx = aiTab.indexOf("function _showToast(message, type)");
    const seg = aiTab.slice(idx, idx + 700);
    expect(seg).toContain('if (type !== "error"');
    expect(seg).toContain("window._isInternalToast");
  });

  it("tool-running indicator says working, not the tool name, in quiet mode", () => {
    expect(inline).toContain("const _quiet =");
    expect(inline).toContain('_quiet ? "working" : data.tool.replace');
    // both surfaces (stream footer + typing bubble) use the quiet label
    const occurrences = inline.split('_quiet ? "working"').length - 1;
    expect(occurrences).toBeGreaterThanOrEqual(2);
  });

  it("escape hatch exists and defaults to quiet", () => {
    expect(uiUtilities).toContain('localStorage.getItem("yoy.ui.internalToasts") === "1"');
    // anything other than the explicit opt-in (including a throw) means quiet
    expect(uiUtilities).toContain("return false; // storage unavailable → stay quiet");
  });
});
