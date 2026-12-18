/**
 * Pin test — src/renderer/js/ui-utilities.js clipboard/about/typing trail
 * (AME W1110, 05:09 tick)
 *
 * Before: 5 catch sites were empty (bare catch bodies with only a fall-through comment):
 *   - showAbout(): a broken getBuildInfo() fell through with zero trace
 *   - _writeClipboard() tiers 1-2: when ALL clipboard tiers fail, the user's
 *     copy silently does nothing and the log has zero evidence of which tier
 *     died — a real support dead-end (NotAllowedError on unfocused windows).
 *   - showTypingIndicator(): model-label + bornAt stamp failures were silent.
 *
 * Pins:
 *   1. ZERO empty catches left in the file (contract).
 *   2. Each of the 5 sites emits exactly one bounded `[ui-utilities]` warn
 *      carrying `e && e.message` (redacted, no raw error dump).
 *   3. Behaviour unchanged: tier-1 IPC success returns true with NO warn;
 *      tier-1 fail → tier-2 still tried (order preserved); all-tiers-fail
 *      returns false WITH a trail.
 *   4. showAbout() still falls back to the static line when getBuildInfo
 *      is unavailable (same toast, now with one warn line).
 */
import { describe, it, expect, vi } from "vitest";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";

const FILE = path.resolve(process.cwd(), "src/renderer/js/ui-utilities.js");
const SRC = fs.readFileSync(FILE, "utf8");

/** Fresh sandbox per behaviour test => fresh window/document mocks. */
function loadSandbox({ yoy = null, clipboard = null, execOk = true } = {}) {
  const warn = vi.fn();
  const toast = vi.fn();
  const toastEl = { textContent: "", className: "", classList: { remove() {} }, _timer: 0 };
  const sandbox = {
    console: { warn, log: () => {}, debug: () => {}, error: () => {}, info: () => {} },
    window: {},
    document: {
      createElement: () => ({
        style: {},
        dataset: {},
        select() {},
        set value(v) {},
        get value() {
          return "";
        },
      }),
      body: { appendChild() {}, removeChild() {} },
      getElementById: (id) => (id === "toast" ? toastEl : null),
      execCommand: () => execOk,
    },
    navigator: {},
    localStorage: { getItem: () => "1" }, // internal toasts enabled → no suppression
    setTimeout: (fn) => 1,
    clearTimeout: () => {},
    Date,
  };
  sandbox.toastEl = toastEl;
  sandbox.window.YOY = yoy;
  sandbox.window.showToast = toast;
  sandbox.navigator.clipboard = clipboard;
  sandbox.window._yoyChatTarget = null;
  vm.createContext(sandbox);
  vm.runInContext(SRC, sandbox, { filename: FILE });
  return { sandbox, warn, toast };
}

const TRAIL_TAG = "[ui-utilities]";

describe("contract pins (source-level)", () => {
  it("1. zero empty catch bodies remain in the file", () => {
    const empty = SRC.match(/catch\s*(\([^)]*\))?\s*\{\s*(\/\*[^*]*\*\/\s*)?\}/g) || [];
    expect(empty).toEqual([]);
  });

  it("2a. exactly 5 bounded `[ui-utilities]` trail sites exist", () => {
    // C902 re-anchor (2026-11-11): this used to demand catch+warn on ONE line with a
    // SINGLE-quoted tag. That made the guard fail on pure formatting — a multi-line
    // catch body or double-quoted tag red-ed it while the trail itself was intact
    // (5/5 sites still present and still redacted). Allow whitespace/newlines between
    // the two and either quote style; the proof (site COUNT + redaction) is unchanged.
    const hits =
      SRC.match(
        new RegExp(
          `catch\\s*\\(\\w+\\)\\s*\\{[\\s\\S]{0,120}?console\\.warn\\(['"]${TRAIL_TAG.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}`,
          "g",
        ),
      ) || [];
    expect(hits.length).toBe(5);
  });

  it("2b. every trail line is redacted (e && e.message), never a raw dump", () => {
    const sites = SRC.split("console.warn").filter((s) => s.includes(TRAIL_TAG));
    expect(sites.length).toBe(5);
    for (const s of sites) expect(s).toMatch(/\w+\s*&&\s*\w+\.message/);
  });

  it("3. tier order preserved: IPC tier-1 before web tier-2 before execCommand tier-3", () => {
    const i1 = SRC.indexOf("window.YOY?.setClipboard");
    const i2 = SRC.indexOf("navigator.clipboard?.writeText");
    const i3 = SRC.indexOf('document.execCommand("copy")');
    expect(i1).toBeGreaterThan(-1);
    expect(i2).toBeGreaterThan(i1);
    expect(i3).toBeGreaterThan(i2);
  });
});

describe("behaviour pins (vm sandbox)", () => {
  it("A. tier-1 IPC success → true, zero warns", async () => {
    const { sandbox, warn } = loadSandbox({
      yoy: { setClipboard: async () => {} },
      clipboard: {
        writeText: async () => {
          throw new Error("must not reach tier-2");
        },
      },
    });
    const ok = await sandbox.window._writeClipboard("hello");
    expect(ok).toBe(true);
    expect(warn).not.toHaveBeenCalled();
  });

  it("B. tier-1 throws → falls to tier-2, returns true, exactly ONE tier-1 trail", async () => {
    const { sandbox, warn } = loadSandbox({
      yoy: {
        setClipboard: async () => {
          throw new Error("ipc down");
        },
      },
      clipboard: { writeText: async () => {} },
    });
    const ok = await sandbox.window._writeClipboard("hello");
    expect(ok).toBe(true);
    const lines = warn.mock.calls.map((c) => String(c[0]));
    expect(lines.filter((l) => l.includes("tier-1")).length).toBe(1);
    expect(lines[0]).toContain(TRAIL_TAG);
  });

  it("C. all tiers fail → returns false WITH a full trail (no more silent death)", async () => {
    const { sandbox, warn } = loadSandbox({
      yoy: {
        setClipboard: async () => {
          throw new Error("ipc down");
        },
      },
      clipboard: {
        writeText: async () => {
          throw new Error("NotAllowedError: not focused");
        },
      },
      execOk: false,
    });
    const ok = await sandbox.window._writeClipboard("hello");
    expect(ok).toBe(false);
    const lines = warn.mock.calls.map((c) => String(c[0]));
    expect(lines.filter((l) => l.includes("tier-1")).length).toBe(1);
    expect(lines.filter((l) => l.includes("tier-2")).length).toBe(1);
  });

  it("D. showAbout(): broken getBuildInfo → static line toast + one warn, never throws", () => {
    const { sandbox, warn } = loadSandbox({
      yoy: {
        getBuildInfo: () => {
          throw new Error("bridge gone");
        },
      },
    });
    expect(() => sandbox.window.showAbout()).not.toThrow();
    const { toastEl } = sandbox; // showToast writes into #toast element (internal closure)
    expect(toastEl.textContent).toContain("YOY Your Personal AI Agent 2026");
    expect(warn.mock.calls.length).toBe(1);
    expect(String(warn.mock.calls[0][0])).toContain("getBuildInfo");
  });
});
