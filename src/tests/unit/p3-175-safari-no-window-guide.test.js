/**
 * P3-175 — "Safari has no window" was a dead end for an agent.
 *
 * Live rows (1,200-row fleet sample, window 2026-10-27T14:30Z..2026-11-01T20:59Z):
 * 6× `safari_control | browser-not-running`, 2 agents. Every one of them was
 * answered with a menu shortcut:
 *   executor error  : "… no open window — open one (⌘N) and retry."
 *   SAFARI_GUIDE msg: "… Open one first (open -a Safari <url> or Cmd+N), then retry."
 * An agent has no keyboard into the GUI, so ⌘N is not a step it can take; the
 * only runnable half (the shell command) was buried behind it. Measured repeat:
 *   Fay 12:37:51.734Z get_state → 12:37:58.382Z navigate → 12:38:33.068Z get_state
 *   (three identical failures in 41 seconds, all `no-window`)
 * GraceRoy added three more across the day (09:27:05Z, 13:27:53Z, 15:15:05Z).
 *
 * Contract pinned here:
 *  1. the answer contains a command the agent can actually run (`open -a Safari
 *     <url>` via shell_exec) and says repeating the call cannot succeed;
 *  2. Cmd+N appears ONLY as something it cannot press — never as the remedy;
 *  3. `code` stays `no-window` and the executor prefix stays byte-identical
 *     (`safari_control failed (no-window). `) — telemetry, repeat-guard and
 *     failure-log row signatures key off them;
 *  4. the handler `message` and the executor `error` carry the SAME string, so
 *     the two layers cannot drift apart again;
 *  5. the composed error survives the 600-char SDK cap un-truncated;
 *  6. a success result gains no message key (byte-identical).
 */

const safari = require("../../tools/safari-actions");
const { SAFARI_NO_WINDOW_GUIDE } = require("../../tools/safari-window-guide");
const { ToolExecutor, _normalizeGovernanceResult } = require("../../tool-executor");

const orig = {
  getState: safari.getState,
  navigate: safari.navigate,
  doJs: safari.doJs,
  activate: safari.activate,
  isRunning: safari.isRunning,
};
afterEach(() => {
  Object.assign(safari, orig);
});

// Safari is UP but has zero windows — the exact live shape.
function noWindow() {
  const r = () => ({ ok: false, code: "no-window" });
  safari.getState = async () => r();
  safari.navigate = async () => r();
  safari.doJs = async () => r();
}

async function run(action, extra = {}) {
  const ex = new ToolExecutor();
  return ex._browserGovernance("safari_control", { action, ...extra });
}

// A remedy is "runnable" only if it names a shell command the agent can send.
const RUNNABLE = /open -a Safari\s+https?:\/\//;
const FUTILE = /cannot succeed/;

describe("P3-175 — safari_control no-window carries a step the agent can take", () => {
  test("every window-needing action gets the same runnable answer", async () => {
    noWindow();
    for (const action of ["get_state", "navigate", "do_js"]) {
      const extra = action === "navigate" ? { url: "https://example.com" } : {};
      const r = await run(action, extra);
      expect(r.ok).toBe(false);
      expect(r.code).toBe("no-window"); // contract: unchanged
      expect(r.message).toBe(SAFARI_NO_WINDOW_GUIDE);
      expect(r.message).toMatch(RUNNABLE);
      expect(r.message).toMatch(FUTILE);
      expect(r.message).toContain("Chrome lane"); // an escape route, not a wall
    }
  });

  test("Cmd+N is named only as something the agent cannot press", async () => {
    noWindow();
    const r = await run("get_state");
    expect(r.message).toContain("Cmd+N is a menu shortcut you cannot press");
    // the old shape — "open one (⌘N) and retry" — must not come back
    expect(r.message).not.toMatch(/open one \(⌘N\) and retry/i);
    expect(r.message).not.toMatch(/first \(open -a Safari <url> or Cmd\+N\)/i);
  });

  test("executor layer: error prefix byte-identical, same string, under the cap", () => {
    const r = _normalizeGovernanceResult("safari_control", { ok: false, code: "no-window" });
    expect(r.success).toBe(false);
    expect(r.code).toBe("no-window");
    expect(r.error.startsWith("safari_control failed (no-window). ")).toBe(true);
    expect(r.error).toBe(`safari_control failed (no-window). ${SAFARI_NO_WINDOW_GUIDE}`);
    expect(r.error.length).toBeLessThan(600); // SDK cap would elide it otherwise
  });

  test("drift guard: handler message and executor error say the same thing", async () => {
    noWindow();
    const viaHandler = await run("get_state");
    const viaExecutor = _normalizeGovernanceResult("safari_control", {
      ok: false,
      code: "no-window",
    });
    expect(viaHandler.message).toBe(viaExecutor.error.slice("safari_control failed (no-window). ".length));
  });

  test("success is byte-identical — no message invented", async () => {
    const ok = { ok: true, url: "https://example.com", title: "Example" };
    const r = _normalizeGovernanceResult("safari_control", { ...ok });
    expect(r).toEqual({ ...ok, success: true });
    expect(r.message).toBeUndefined();
  });

  test("negative control: the two shipped strings could NOT have passed", () => {
    const oldExecutor = "Safari has no open window — open one (⌘N) and retry.";
    const oldGuide = "Safari has no open window. Open one first (open -a Safari <url> or Cmd+N), then retry.";
    for (const old of [oldExecutor, oldGuide]) {
      expect(old).not.toMatch(RUNNABLE); // no runnable URL command
      expect(old).not.toMatch(FUTILE); // never says a retry is useless
    }
    // …and the live string does pass both, so the matchers are not vacuous.
    expect(SAFARI_NO_WINDOW_GUIDE).toMatch(RUNNABLE);
    expect(SAFARI_NO_WINDOW_GUIDE).toMatch(FUTILE);
  });

  test("other governance codes keep their own guidance (no blanket overwrite)", () => {
    const dead = _normalizeGovernanceResult("safari_control", {
      ok: false,
      code: "safari-not-running",
    });
    expect(dead.error).toContain("Safari isn't running");
    expect(dead.error).not.toContain(SAFARI_NO_WINDOW_GUIDE);
  });
});
