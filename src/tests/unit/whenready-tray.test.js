/**
 * AME C185 — unit tests for src/main/whenready-tray.js (created C184).
 * Hermetic: NO real Electron. Double mock per C181 idiom — vi.mock('electron')
 * for the vite module graph + native require.cache pre-seed for the lazy
 * require('electron') INSIDE initWhenreadyTray() (bypasses vitest registry;
 * belt and braces — both layers point at the ONE hoisted stub).
 * Coverage: icon 3-level fallback chain (template → icon.png resize → createEmpty
 * + data-URL island) / tooltip HQ_CONFIG branches / menu actions incl. destroyed-
 * window + error-swallow guards / ctx.mainWindow live-getter contract (the C184
 * extraction semantics) / whole-try failure containment.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from "vitest";
import fs from "fs";
import { createRequire } from "module";

const h = vi.hoisted(() => {
  const state = {
    trayImg: undefined, // what Tray was constructed with
    tooltip: undefined,
    menuArg: undefined, // what setContextMenu received
    builtTemplate: undefined, // what Menu.buildFromTemplate received
    handlers: {}, // tray.on(evt -> fn)
    fromPath: [],
    fromDataURL: [],
    emptyCalls: 0,
    quitCalls: 0,
    ctorThrows: false,
    fromPathReturn: null,
    emptyReturn: null,
    fromDataURLReturn: null,
  };
  class Tray {
    constructor(img) {
      if (state.ctorThrows) throw new Error("tray ctor boom");
      state.trayImg = img;
    }
    setToolTip(t) {
      state.tooltip = t;
    }
    setContextMenu(m) {
      state.menuArg = m;
    }
    on(evt, fn) {
      state.handlers[evt] = fn;
    }
  }
  const app = {
    quit: () => {
      state.quitCalls += 1;
    },
  };
  const nativeImage = {
    createFromPath: (p) => {
      state.fromPath.push(p);
      return state.fromPathReturn;
    },
    createEmpty: () => {
      state.emptyCalls += 1;
      return state.emptyReturn;
    },
    createFromDataURL: (u) => {
      state.fromDataURL.push(u);
      return state.fromDataURLReturn;
    },
  };
  const Menu = {
    buildFromTemplate: (t) => {
      state.builtTemplate = t;
      return { __builtMenu: true };
    },
  };
  return { state, Tray, Menu, nativeImage, app };
});

vi.mock("electron", () => ({ Tray: h.Tray, Menu: h.Menu, nativeImage: h.nativeImage, app: h.app }));

// Native require cache pre-seed (lazy require('electron') inside the module body)
const nativeReq = createRequire(import.meta.url);
const electronPath = nativeReq.resolve("electron");
nativeReq.cache[electronPath] = {
  id: electronPath,
  filename: electronPath,
  loaded: true,
  exports: { Tray: h.Tray, Menu: h.Menu, nativeImage: h.nativeImage, app: h.app },
};

const createWhenreadyTray = require("../../main/whenready-tray");

const APP_ROOT = "/fake/approot/src"; // appRoot contract = old main.js __dirname (= src/)
const TEMPLATE_PNG = `${APP_ROOT}/renderer/trayIconTemplate.png`;
const ICON_PNG = `${APP_ROOT}/renderer/icon.png`;

const mkImg = (empty = false, overrides = {}) => ({
  isEmpty: vi.fn(() => empty),
  setTemplateImage: vi.fn(),
  resize: vi.fn(() => overrides.resizeReturn ?? null),
  ...overrides,
});

const mkWin = (overrides = {}) => ({
  show: vi.fn(),
  focus: vi.fn(),
  isDestroyed: vi.fn(() => false),
  webContents: { send: vi.fn() },
  ...overrides,
});

/** Builds ctx (live-getter over a mutable slot), installs fs/console spies, returns kit. */
function setup({ exists = () => false, win = null, hq = { displayName: "HugoDay" } } = {}) {
  const live = { win };
  const ctx = {
    appRoot: APP_ROOT,
    get mainWindow() {
      return live.win;
    }, // C184 live-binding idiom (main.js `let` closure)
    HQ_CONFIG: hq,
  };
  const existsSpy = vi.spyOn(fs, "existsSync").mockImplementation((p) => exists(p));
  const logs = [];
  const logSpy = vi.spyOn(console, "log").mockImplementation((...a) => logs.push(a.join(" ")));
  return { ctx, live, init: createWhenreadyTray(ctx), logs, existsSpy, logSpy };
}

/** ONE owner for "template icon present" — was 8 inline copies. */
const hasTemplate = (p) => p.endsWith("trayIconTemplate.png");

/** ONE owner for the happy-path boot (fresh img + template predicate + init()). */
function bootTray({ win = null, hq = { displayName: "HugoDay" } } = {}) {
  h.state.fromPathReturn = mkImg(false);
  const s = setup({ exists: hasTemplate, win, hq });
  s.init();
  return s;
}

const item = (label) => h.state.builtTemplate.find((t) => t.label === label);

beforeEach(() => {
  Object.assign(h.state, {
    trayImg: undefined,
    tooltip: undefined,
    menuArg: undefined,
    builtTemplate: undefined,
    handlers: {},
    fromPath: [],
    fromDataURL: [],
    emptyCalls: 0,
    quitCalls: 0,
    ctorThrows: false,
    fromPathReturn: null,
    emptyReturn: null,
    fromDataURLReturn: null,
  });
});
afterEach(() => {
  vi.restoreAllMocks();
});

// TODO(windows-variant): environment-dependent — needs Windows variant (Ivan/Jason lane)
describe.skipIf(process.platform === "win32")("icon 3-level fallback chain", () => {
  it("L1: trayIconTemplate.png exists → createFromPath(joined path), setTemplateImage(true), Tray gets THAT object (no resize, no empty, no data-URL)", () => {
    const img = mkImg(false);
    h.state.fromPathReturn = img;
    const s = setup({ exists: hasTemplate });
    s.init();
    expect(h.state.fromPath).toEqual([TEMPLATE_PNG]);
    expect(img.setTemplateImage).toHaveBeenCalledWith(true);
    expect(img.resize).not.toHaveBeenCalled();
    expect(h.state.emptyCalls).toBe(0);
    expect(h.state.fromDataURL).toEqual([]);
    expect(h.state.trayImg).toBe(img);
    expect(s.logs.some((l) => l.includes("System tray created"))).toBe(true);
  });

  it("L2: template missing, icon.png exists → createFromPath(icon.png) + resize({width:44,height:44}) + setTemplateImage, Tray gets the RESIZED object", () => {
    const resized = mkImg(false);
    const img = mkImg(false, { resizeReturn: resized });
    h.state.fromPathReturn = img;
    const s = setup({ exists: (p) => p.endsWith("icon.png") });
    s.init();
    expect(h.state.fromPath).toEqual([ICON_PNG]);
    expect(img.resize).toHaveBeenCalledWith({ width: 44, height: 44 });
    expect(resized.setTemplateImage).toHaveBeenCalledWith(true);
    expect(h.state.trayImg).toBe(resized);
    expect(s.logs.some((l) => l.includes("System tray created"))).toBe(true);
  });

  it("L3: both icons missing → createEmpty() island, Tray gets the base64 data-URL icon (NOT the empty object; empty never marked template)", () => {
    const emptyImg = mkImg(true);
    const dataImg = mkImg(false);
    h.state.emptyReturn = emptyImg;
    h.state.fromDataURLReturn = dataImg;
    const s = setup({ exists: () => false });
    s.init();
    expect(h.state.emptyCalls).toBe(1);
    expect(h.state.fromDataURL.length).toBe(1);
    expect(h.state.fromDataURL[0]).toMatch(/^data:image\/png;base64,iVBOR/);
    expect(emptyImg.setTemplateImage).not.toHaveBeenCalled(); // L3 skips template marking
    expect(h.state.trayImg).toBe(dataImg);
    expect(s.logs.some((l) => l.includes("System tray created"))).toBe(true);
  });

  it("isEmpty() island from L1: loaded template file reports empty → data-URL fallback engages for the Tray arg", () => {
    const img = mkImg(true); // existsSync true, but nativeImage says empty (corrupt file)
    const dataImg = mkImg(false);
    h.state.fromPathReturn = img;
    h.state.fromDataURLReturn = dataImg;
    const s = setup({ exists: hasTemplate });
    s.init();
    expect(img.setTemplateImage).toHaveBeenCalledWith(true); // L1 branch still marks it
    expect(h.state.trayImg).toBe(dataImg); // but Tray construction swaps to data-URL
  });
});

describe("tooltip + menu wiring", () => {
  it("HQ_CONFIG present → tooltip `YOY AI - <displayName>`", () => {
    bootTray({ hq: { displayName: "HugoDay" } });
    expect(h.state.tooltip).toBe("YOY AI - HugoDay");
  });

  it("HQ_CONFIG null → tooltip `YOY - AI Agent`", () => {
    bootTray({ hq: null });
    expect(h.state.tooltip).toBe("YOY - AI Agent");
  });

  it("menu template = Show YOY / Settings / separator / Quit; setContextMenu receives exactly what buildFromTemplate returned", () => {
    bootTray();
    expect(h.state.builtTemplate.map((t) => t.label ?? t.type)).toEqual(["Show YOY", "Settings", "separator", "Quit"]);
    expect(h.state.menuArg).toEqual({ __builtMenu: true });
  });
});

describe("menu actions + guards", () => {
  it("Show YOY click → mainWindow.show() + focus()", () => {
    const win = mkWin();
    bootTray({ win });
    item("Show YOY").click();
    expect(win.show).toHaveBeenCalledTimes(1);
    expect(win.focus).toHaveBeenCalledTimes(1);
  });

  it("Show YOY click with mainWindow null → silently no-op (guard, no throw)", () => {
    const s = bootTray();
    expect(() => item("Show YOY").click()).not.toThrow();
    expect(s.logs.filter((l) => l.includes("error")).length).toBe(0);
  });

  it('Settings click (intact window) → show + webContents.send("open-settings")', () => {
    const win = mkWin();
    bootTray({ win });
    item("Settings").click();
    expect(win.show).toHaveBeenCalledTimes(1);
    expect(win.webContents.send).toHaveBeenCalledWith("open-settings");
  });

  it("Settings click on destroyed window → guard skips both show and send", () => {
    const win = mkWin({ isDestroyed: vi.fn(() => true) });
    bootTray({ win });
    expect(() => item("Settings").click()).not.toThrow();
    expect(win.show).not.toHaveBeenCalled();
    expect(win.webContents.send).not.toHaveBeenCalled();
  });

  it('Settings click when show() throws → error swallowed with "[P0] Menu settings error:" log', () => {
    const win = mkWin({
      show: vi.fn(() => {
        throw new Error("boom-show");
      }),
    });
    const s = bootTray({ win });
    expect(() => item("Settings").click()).not.toThrow();
    expect(s.logs.some((l) => l.includes("[P0] Menu settings error:") && l.includes("boom-show"))).toBe(true);
  });

  it("Quit click → app.quit() exactly once", () => {
    bootTray({ win: mkWin() });
    item("Quit").click();
    expect(h.state.quitCalls).toBe(1);
  });

  it("tray double-click → mainWindow.show() + focus()", () => {
    const win = mkWin();
    bootTray({ win });
    expect(typeof h.state.handlers["double-click"]).toBe("function");
    h.state.handlers["double-click"]();
    expect(win.show).toHaveBeenCalledTimes(1);
    expect(win.focus).toHaveBeenCalledTimes(1);
  });
});

describe("live-getter contract (C184 extraction semantics)", () => {
  it("ctx.mainWindow is read AT CLICK TIME: window swapped after init → click drives the NEW window only", () => {
    const win1 = mkWin();
    const s = bootTray({ win: win1 });
    const win2 = mkWin();
    s.live.win = win2; // main.js `let mainWindow` rebinding — the whole point of getters
    item("Show YOY").click();
    expect(win1.show).not.toHaveBeenCalled();
    expect(win2.show).toHaveBeenCalledTimes(1);
    expect(win2.focus).toHaveBeenCalledTimes(1);
  });
});

describe("failure containment", () => {
  it('Tray constructor throws → whole init swallowed, "System tray not available:" logged, no rethrow', () => {
    h.state.ctorThrows = true;
    h.state.fromPathReturn = mkImg(false);
    const s = setup({ exists: hasTemplate });
    expect(() => s.init()).not.toThrow();
    expect(s.logs.some((l) => l.includes("System tray not available:") && l.includes("tray ctor boom"))).toBe(true);
    expect(s.logs.some((l) => l.includes("System tray created"))).toBe(false);
  });
});
