/**
 * W1109 — index-inline-stream-watchdog.js clock heartbeat timer release.
 *
 * ROOT CAUSE (census [discarded-handle] at L69, pre-fix):
 *   setInterval(updateClock, 1000);   // handle dropped on the floor
 * Two real defects, not just a lint mark:
 *   1. Nothing could ever clear it — pagehide leaks a live 1s timer that keeps
 *      writing textContent into a torn-down DOM.
 *   2. Every re-register of the part stacked ANOTHER 1s timer forever.
 *
 * CONTRACT (this file pins it):
 *   - handle is bound (`const _clockTimer = setInterval(...)`),
 *   - shim `unref` is applied behind a typeof guard (renderer numeric handles skip it),
 *   - pagehide settles it ONCE and detaches before clearing,
 *   - a re-register clears the stale handle first instead of stacking,
 *   - pagehide listener is bound at most once in the file's lifetime.
 *
 * Cadence (1000ms) and rendered text are unchanged — TTS/stream paths untouched.
 */
import { describe, it, expect, vi } from "vitest";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { fileURLToPath } from "node:url";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PART = path.resolve(__dirname, "../../renderer/js/index-inline-stream-watchdog.js");
const part = fs.readFileSync(PART, "utf8");

const SANCTION_RE = / {2}\/\/ \[W1109-CLOCK-BEGIN\][\s\S]*?\/\/ \[W1109-CLOCK-END\]\n/;

/** Extract the sanctioned clock block and run it against a controllable sandbox. */
function runBlock(state) {
  const m = part.match(SANCTION_RE);
  if (!m) throw new Error("clock sanction block missing");
  // ONE context per state: re-register must see the SAME window (that is the real
  // contract — a second register hits an already-armed window, not a blank one).
  if (!state.ctx) {
    const sandbox = {
      updateClock: () => {},
      setInterval: (fn, ms) => {
        state.intervals.push(ms);
        state.live.add(state.nextHandle);
        return state.nextHandle;
      },
      clearInterval: (h) => {
        state.cleared.push(h);
        state.live.delete(h);
      },
      window: {
        addEventListener: (ev, fn) => state.listeners.push({ ev, fn }),
      },
    };
    sandbox.window.window = sandbox.window;
    state.window = sandbox.window;
    state.ctx = vm.createContext(sandbox);
  }
  // vm script scope: const -> var so a re-register can redeclare in the same context
  const script = m[0]
    .replace("const _clockHost =", "var _clockHost =")
    .replace("const _clockTimer =", "var _clockTimer =");
  vm.runInContext(script, state.ctx);
  return state.window;
}

function newState() {
  const handle = { unref: vi.fn() };
  return {
    intervals: [],
    live: new Set(),
    cleared: [],
    listeners: [],
    nextHandle: handle,
    ctx: null,
    window: null,
  };
}

describe("W1109 watchdog clock heartbeat — bound, settle-once, no stacking", () => {
  it("binds the handle instead of discarding it, keeping the 1000ms cadence", () => {
    const st = newState();
    runBlock(st);
    expect(st.intervals).toEqual([1000]);
    expect(st.live.has(st.nextHandle)).toBe(true);
  });

  it("applies shim unref behind a typeof guard", () => {
    const st = newState();
    const win = runBlock(st);
    expect(st.nextHandle.unref).toHaveBeenCalledTimes(1);
    expect(win.__yoyW1109ClockTimer).toBe(st.nextHandle);
  });

  it("numeric (renderer) handle without unref does not throw", () => {
    const st = newState();
    st.nextHandle = 42;
    expect(() => runBlock(st)).not.toThrow();
    expect(st.live.has(42)).toBe(true);
  });

  it("pagehide clears the live timer exactly once and detaches it (settle-once)", () => {
    const st = newState();
    const win = runBlock(st);
    const ph = st.listeners.filter((l) => l.ev === "pagehide");
    expect(ph.length).toBe(1);
    ph[0].fn();
    expect(st.cleared).toEqual([st.nextHandle]);
    expect(win.__yoyW1109ClockTimer).toBeNull();
    // second settle is a no-op — handle already detached, nothing double-cleared
    ph[0].fn();
    expect(st.cleared).toEqual([st.nextHandle]);
  });

  it("re-register clears the stale handle instead of stacking a second timer", () => {
    const st = newState();
    runBlock(st);
    const first = st.nextHandle;
    const second = { unref: vi.fn() };
    st.nextHandle = second;
    runBlock(st);
    expect(st.cleared).toEqual([first]);
    expect(st.live.has(first)).toBe(false);
    expect(st.live.has(second)).toBe(true);
    expect(st.intervals.length).toBe(2);
  });

  it("pagehide is bound at most once across re-registers", () => {
    const st = newState();
    runBlock(st);
    st.nextHandle = { unref: vi.fn() };
    runBlock(st);
    expect(st.listeners.filter((l) => l.ev === "pagehide").length).toBe(1);
  });

  it("source guards: no discarded setInterval, markers once, unref guarded", () => {
    const block = part.match(SANCTION_RE)[0];
    expect(part.split("// [W1109-CLOCK-BEGIN]").length - 1).toBe(1);
    expect(part.split("// [W1109-CLOCK-END]").length - 1).toBe(1);
    expect(block).toContain("const _clockTimer = setInterval(updateClock, 1000);");
    expect(block).toContain('typeof _clockTimer.unref === "function"');
    expect(block).not.toMatch(/^\s*setInterval\(updateClock, 1000\);\s*$/m);
    // detach before clear, inside the pagehide handler
    const detach = block.indexOf("__yoyW1109ClockTimer = null; // settle-once");
    const clear = block.indexOf("clearInterval(_t);");
    expect(detach).toBeGreaterThan(-1);
    expect(clear).toBeGreaterThan(detach);
  });

  it("clock rendering contract unchanged (same textContent target, same locale opts)", () => {
    // the UC band's updateClock body is untouched by this lane — guard it
    expect(part).toContain('const time = now.toLocaleTimeString("en-AU", {');
    expect(part).toContain('document.getElementById("clock").textContent = time;');
    expect(part).toContain("  updateClock();");
  });
});
