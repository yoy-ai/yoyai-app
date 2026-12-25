/**
 * [W1109] rich-card-add-family.js — Listen-button 90s reset timer release contract
 *
 * Census finding (audit-interval-leaks.js, before this tick):
 *   renderer/js/rich-card-add-family.js:175 [discarded-handle]
 *   setTimeout(() => { ...reset UI... }, 90000)   ← return value dropped
 *
 * Real impact beyond the audit marker:
 *   1. The pending reset could never be cancelled. Clicking Stop left a live
 *      90s timer that later ran against a NEW Listen session and flipped the
 *      button back to "Listen" while TTS was still speaking.
 *   2. Every click of Listen stacked another uncancellable 90s timer.
 *
 * Fix under test (pattern shared with the W1109 eyevue / drag-drop lanes):
 *   - handle bound (const _handle = setTimeout(...))
 *   - settle-once: _listenResetTimer detached BEFORE clearTimeout
 *   - stale-arm guard: a timer whose handle is no longer current is a no-op
 *   - optional unref() when the runtime returns an object handle
 *   - module registry + a single pagehide settle (no per-card window listener)
 *
 * Strategy: source pins on the REAL file + behavioural vm harness that runs the
 * REAL helper source and the REAL Listen block with fake timers and a fake button.
 */
import { describe, it, expect, beforeEach } from "vitest";
import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import path from "node:path";
import vm from "node:vm";

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const PART = path.resolve(__dirname, "../../renderer/js/rich-card-add-family.js");
const src = readFileSync(PART, "utf8");

// ── Extract the real production source slices ──────────────────────────────
const helperStart = src.indexOf("const _w1109ListenTimers = new Set();");
// [re-anchor 2026-12-24] the card-tap branch moved addRichCard to top level
// (0-space indent) — the old 6-space pin no longer exists in production source.
const helperEnd = src.indexOf("function addRichCard(data) {");
expect(helperStart, "W1109 registry present in production source").toBeGreaterThan(-1);
expect(helperEnd).toBeGreaterThan(helperStart);
const helperSrc = src.slice(helperStart, helperEnd);

const blockStart = src.indexOf("if (_listenBtn) {");
const blockEnd = src.indexOf("// R2: auto-convert");
expect(blockStart, "Listen block present").toBeGreaterThan(-1);
expect(blockEnd).toBeGreaterThan(blockStart);
const blockSrc = src.slice(blockStart, blockEnd);

function loadHarness(opts = {}) {
  const timers = [];
  const clears = [];
  const unrefs = [];
  let seq = 0;
  const sharedWindow = opts.window || {
    __listeners: {},
    addEventListener(ev, fn) {
      this.__listeners[ev] = this.__listeners[ev] || [];
      this.__listeners[ev].push(fn);
    },
    speechSynthesis: { cancel() {}, speak() {} },
  };
  const button = {
    innerHTML: "LISTEN",
    classList: {
      _s: new Set(),
      add(c) {
        this._s.add(c);
      },
      remove(c) {
        this._s.delete(c);
      },
      contains(c) {
        return this._s.has(c);
      },
    },
    handlers: {},
    addEventListener(ev, fn) {
      this.handlers[ev] = fn;
    },
  };
  const sandbox = {
    window: sharedWindow,
    document: {},
    console: { warn() {}, error() {}, log() {} },
    setTimeout(fn, ms) {
      const id = ++seq;
      if (opts.unrefHandles) {
        const handle = {
          id,
          unref() {
            unrefs.push(id);
          },
        };
        timers.push({ handle, fn, ms });
        return handle;
      }
      timers.push({ handle: id, fn, ms });
      return id;
    },
    clearTimeout(h) {
      clears.push(h && typeof h === "object" ? h.id : h);
    },
    SpeechSynthesisUtterance: function (t) {
      this.text = t;
    },
  };
  sandbox.__btn = button;
  const context = vm.createContext(sandbox);
  const code =
    helperSrc +
    "\n(function(){\n const _listenBtn = __btn;\n const card = {};\n const text = 'card body text';\n" +
    blockSrc +
    "\n})();";
  vm.runInContext(code, context, { filename: "rich-card-add-family.js" });
  return {
    button,
    timers,
    clears,
    unrefs,
    window: sharedWindow,
    registrySize: () => vm.runInContext("_w1109ListenTimers.size", context),
  };
}

const click = (h) => h.button.handlers.click({ stopPropagation() {} });

describe("W1109 rich-card Listen reset timer — source pins (production file)", () => {
  it("no discarded setTimeout remains in the Listen block", () => {
    expect(blockSrc).not.toMatch(/^\s*setTimeout\(/m);
    expect(blockSrc).toContain("const _handle = setTimeout(");
  });

  it("settle-once: handle detached BEFORE clearTimeout", () => {
    const detach = blockSrc.indexOf("_listenResetTimer = null;");
    const clear = blockSrc.indexOf("_w1109ReleaseListenTimer(_h)");
    expect(detach).toBeGreaterThan(-1);
    expect(clear).toBeGreaterThan(-1);
    expect(detach).toBeLessThan(clear);
    expect(src).toContain("_w1109ListenTimers.delete(handle);");
  });

  it("stale arm can never reset a newer session", () => {
    expect(blockSrc).toContain("if (_listenResetTimer !== _handle) return;");
  });

  it("optional unref is guarded (renderer returns numeric handles)", () => {
    expect(src).toContain('if (typeof handle.unref === "function") handle.unref();');
    expect(blockSrc).toContain('if (typeof _handle.unref === "function") _handle.unref();');
  });

  it("pagehide settle is single-bind (no per-card window listener)", () => {
    expect(src.split('window.addEventListener("pagehide"').length - 1).toBe(1);
    expect(src).toContain("!window.__yoyW1109ListenSettle");
  });
});

describe("W1109 rich-card Listen reset timer — behaviour (real block, fake timers)", () => {
  let h;
  beforeEach(() => {
    h = loadHarness();
  });

  it("arming binds exactly one 90s timer and shows Stop", async () => {
    await click(h);
    expect(h.timers.length).toBe(1);
    expect(h.timers[0].ms).toBe(90000);
    expect(h.button.innerHTML).toContain("Stop");
    expect(h.button.classList.contains("listening")).toBe(true);
    expect(h.registrySize()).toBe(1);
  });

  it("Stop cancels the pending reset — no stale timer survives", async () => {
    await click(h);
    const first = h.timers[0];
    await click(h); // stop
    expect(h.clears).toContain(first.handle);
    expect(h.registrySize()).toBe(0);
    expect(h.button.innerHTML).toContain("Listen");
    // even if the old timer somehow fires, it must be a no-op
    first.fn();
    expect(h.button.innerHTML).toContain("Listen");
  });

  it("stop → start: the previous session's timer cannot reset the new one", async () => {
    await click(h); // start #1
    const t1 = h.timers[0];
    await click(h); // stop
    await click(h); // start #2
    expect(h.timers.length).toBe(2);
    t1.fn(); // stale timer fires late
    expect(h.button.innerHTML).toContain("Stop"); // new session untouched
    expect(h.registrySize()).toBe(1);
  });

  it("natural 90s expiry resets to Listen and empties the registry", async () => {
    await click(h);
    h.timers[0].fn();
    expect(h.button.innerHTML).toContain("Listen");
    expect(h.button.classList.contains("listening")).toBe(false);
    expect(h.registrySize()).toBe(0);
  });

  it("object handles are unref'd when the runtime supports it", async () => {
    const hu = loadHarness({ unrefHandles: true });
    await click(hu);
    expect(hu.unrefs).toEqual([1]);
    hu.timers[0].fn();
    expect(hu.registrySize()).toBe(0);
  });

  it("pagehide settles every pending timer exactly once", async () => {
    await click(h);
    expect(h.window.__listeners.pagehide.length).toBe(1);
    h.window.__listeners.pagehide[0]();
    expect(h.clears.length).toBe(1);
    expect(h.registrySize()).toBe(0);
    // pagehide is the last-resort release at unload: the guarantee is that no
    // timer remains registered / armed in the event loop. The per-card closure
    // may still hold the dead handle, which is harmless once the page is gone —
    // deliberately not asserted as a UI no-op to avoid over-specifying unload.
  });

  it("re-evaluating the file on the same window does not stack pagehide listeners", async () => {
    await click(h);
    const h2 = loadHarness({ window: h.window });
    await click(h2);
    expect(h.window.__listeners.pagehide.length).toBe(1);
  });

  it("rapid start/stop cycles leave zero live registry entries", async () => {
    for (let i = 0; i < 5; i++) {
      await click(h); // start
      await click(h); // stop
    }
    expect(h.registrySize()).toBe(0);
    expect(h.timers.length).toBe(5);
    expect(h.clears.length).toBe(5);
  });
});
