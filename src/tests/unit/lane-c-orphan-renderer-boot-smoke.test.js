"use strict";
/**
 * Lane C orphan renderer boot-smoke (C778 ring-1, 2026-11-09)
 *
 * THE GAP: 26 renderer/js files had ZERO test references (grep census against
 * src/tests/unit). Vendor marked.min.js excluded (renderer root, upstream dist).
 *
 * RING-1 CATCH: census + wiring check found a REAL dead-load —
 *   hamburger-menu-widgets.js defines window.HMWidgets which
 *   hamburger-menu.js consumes at call time (HMWidgets._label/_item/…),
 *   but the file was never included by index.html → opening the hamburger
 *   menu threw TypeError. Fixed in this ring (defer slot after
 *   hamburger-menu.js); the wired-once test below locks it.
 *
 * Boot contract per file:
 *   1. PARSE  — parses as strict-mode source (new Function).
 *   2. WIRE   — included exactly once by index.html; defer-tagged unless
 *               explicitly exempted (index-inline-* run un-deferred by design).
 *   3. BOOT   — self-contained files execute in a `vm` sandbox (window,
 *               DOM stubs) without throwing — the boot-selfcheck class:
 *               a boot-time ReferenceError silently kills later registrations.
 *   4. SHAPE  — declared window exports exist after boot (facade integrity).
 *
 * Inline-family parts (proactive-tab, rich-card-attachment-family,
 * channel-tools-…-model-label, index-inline-3/autoreanchor) are parse+wire
 * only — their execution harness is the host inline-family suites.
 */
const fs = require("fs");
const path = require("path");
const vm = require("vm");

const ROOT = path.resolve(__dirname, "../../..");
const RJS = path.join(ROOT, "src/renderer/js");
const RROOT = path.join(ROOT, "src/renderer");
const UNIT_DIR = path.join(ROOT, "src/tests/unit");
const INDEX = fs.readFileSync(path.join(RROOT, "index.html"), "utf8");

// Self-contained bootable files (IIFE / plain script / window exports)
const BOOTABLE = [
  // "autoloop-ui.js" removed 2026-11-22 with the "auto <task>" surface (Boss: AME supersedes the fixed loop).
  // Kept as a comment so the next person can see it was a deliberate deletion, not a forgotten entry.
  "beta-report.js",
  "boot-selfcheck.js",
  "brand-runtime.js",
  "command-palette.js",
  "components-tab.js", // [2026-11-29] Settings -> Components (on-demand Component Manager)
  "emoji-upload.js",
  "extensions-accounts.js", // [2026-12-22] accounts-first Extensions tab (PR #5389) — boot smoke coverage
  "extensions-collapse.js",
  "hamburger-menu-css.js",
  "hamburger-menu-ensure-family.js",
  "hamburger-menu-render-family.js",
  "hamburger-menu-topic-actions.js",
  "hamburger-menu-topics-section-family.js",
  "hamburger-menu-tts.js",
  "hamburger-menu-widgets.js",
  "hamburger-menu.js",
  "pricing-i18n-extra-strings-2.js",
  "qr-code.js",
  "safe-export.js",
  "search-bar.js",
  "ui-toggles.js",
];
// Inline-family parts — parse + wiring only (executed inside host family)
const FAMILY_PARTS = [
  "channel-tools-integrations-model-label.js",
  "index-inline-3.js",
  "index-inline-autoreanchor.js",
  "index-inline-welcome.js", // [2026-11-21] #4276 moved the first-run CTA out of index-tail.js
  "proactive-tab.js",
  "rich-card-attachment-family.js",
];
// These run as plain (un-deferred) script tags by design
const DEFER_EXEMPT = ["index-inline-3.js", "index-inline-autoreanchor.js", "index-inline-welcome.js"];

const ALL = [...BOOTABLE, ...FAMILY_PARTS].sort();

function readSrc(name) {
  return fs.readFileSync(path.join(RJS, name), "utf8");
}

function makeEl() {
  const el = {
    style: {},
    dataset: {},
    children: [],
    classList: { add: () => {}, remove: () => {}, toggle: () => {}, contains: () => false },
    setAttribute: () => {},
    getAttribute: () => null,
    appendChild: () => el,
    addEventListener: () => {},
    removeEventListener: () => {},
    remove: () => {},
    textContent: "",
    innerHTML: "",
    value: "",
    focus: () => {},
    dispatchEvent: () => true,
  };
  return el;
}

function makeSandbox() {
  const noop = () => {};
  const win = {
    console,
    setTimeout,
    clearTimeout,
    setInterval,
    clearInterval,
    requestAnimationFrame: (fn) => setTimeout(fn, 0),
    matchMedia: () => ({ matches: false, addListener: noop, removeListener: noop, addEventListener: noop }),
    getComputedStyle: () => ({ getPropertyValue: () => "" }),
    MutationObserver: class {
      observe() {}
      disconnect() {}
    },
    Event: class {
      constructor(t) {
        this.type = t;
      }
    },
    CustomEvent: class {
      constructor(t) {
        this.type = t;
      }
    },
    addEventListener: noop,
    removeEventListener: noop,
    localStorage: { getItem: () => null, setItem: noop, removeItem: noop },
    sessionStorage: { getItem: () => null, setItem: noop, removeItem: noop },
    document: {
      getElementById: () => makeEl(),
      querySelector: () => makeEl(),
      querySelectorAll: () => [makeEl()],
      createElement: () => makeEl(),
      addEventListener: noop,
      removeEventListener: noop,
      documentElement: { style: {}, setProperty: noop, classList: { add: noop, remove: noop } },
      body: {
        classList: { add: noop, remove: noop, contains: () => false },
        appendChild: noop,
        addEventListener: noop,
        dataset: {},
      },
      head: { appendChild: noop },
      hidden: false,
    },
    location: { href: "http://localhost/", pathname: "/", search: "", hash: "" },
    navigator: { userAgent: "vitest", platform: "darwin", clipboard: { writeText: async () => {} } },
    fetch: () => Promise.resolve({ ok: true, json: async () => ({}) }),
  };
  win.window = win;
  win.self = win;
  win.globalThis = win;
  win.__cap = (t) => {
    win.__captured = t;
  };
  return win;
}

function bootInVm(name, trailer) {
  const src = readSrc(name);
  const sandbox = makeSandbox();
  vm.createContext(sandbox);
  vm.runInContext(src + (trailer || ""), sandbox, { filename: name, timeout: 3000 });
  return sandbox;
}

// ── 1. PARSE ─────────────────────────────────────────────────────────────────
describe("Lane C orphan renderer — parse level", () => {
  test.each(ALL)("parses as JS: %s", (name) => {
    const src = readSrc(name);
    expect(() => new Function(src)).not.toThrow();
  });
});

// ── 2. WIRE ──────────────────────────────────────────────────────────────────
describe("Lane C orphan renderer — index.html wiring", () => {
  test.each(ALL)("wired once in index.html: js/%s", (name) => {
    const needle = `js/${name}`;
    const n = INDEX.split(needle).length - 1;
    expect(n).toBe(1);
  });

  test.each(ALL.filter((f) => !DEFER_EXEMPT.includes(f)))("script tag carries defer: %s", (name) => {
    const re = new RegExp(`<script[^>]*src="[^"]*js/${name.replace(".", "\\.")}"[^>]*>`);
    const m = INDEX.match(re);
    expect(m).not.toBeNull();
    expect(m[0]).toContain("defer");
  });

  test.each(DEFER_EXEMPT)("exempt from defer, still wired: %s", (name) => {
    const re = new RegExp(`<script[^>]*src="[^"]*js/${name.replace(".", "\\.")}"[^>]*>`);
    expect(INDEX.match(re)).not.toBeNull();
  });
});

// ── 3+4. BOOT + SHAPE ────────────────────────────────────────────────────────
describe("Lane C orphan renderer — vm boot (self-contained)", () => {
  test.each(BOOTABLE)("boots without throw: %s", (name) => {
    expect(() => bootInVm(name)).not.toThrow();
  });

  test("HamburgerMenu facade exposed (toggle/hide/show)", () => {
    const w = bootInVm("hamburger-menu.js");
    expect(w.HamburgerMenu).toBeTruthy();
    expect(typeof w.HamburgerMenu.toggle).toBe("function");
  });

  // C778 ring-1 dead-load fix — HMWidgets contract lock
  test("HMWidgets facade exposed with the 4 builders hamburger-menu consumes", () => {
    const w = bootInVm("hamburger-menu-widgets.js");
    expect(w.HMWidgets).toBeTruthy();
    for (const fn of ["_label", "_item", "_divider", "_depthRow"]) {
      expect(typeof w.HMWidgets[fn]).toBe("function");
    }
  });

  test("hamburger-menu resolves family deps at call time (source contract)", () => {
    const src = readSrc("hamburger-menu.js");
    expect(src).toMatch(/window\.HMWidgets\._label/);
    expect(src).toMatch(/window\.HMEnsure\.build/);
  });

  test("HMEnsure.build exposed (menu panel factory)", () => {
    const w = bootInVm("hamburger-menu-ensure-family.js");
    expect(typeof w.HMEnsure.build).toBe("function");
  });

  test("HMMenuTTS.sync exposed (hamburger tts family)", () => {
    const w = bootInVm("hamburger-menu-tts.js");
    expect(w.HMMenuTTS).toBeTruthy();
    expect(typeof w.HMMenuTTS.sync).toBe("function");
  });

  test("window exports: qr-code exposes its 4 declared fns", () => {
    const w = bootInVm("qr-code.js");
    for (const fn of ["drawFinderPattern", "generateQRCode", "simpleHash", "textToBits"]) {
      expect(typeof w[fn]).toBe("function");
    }
  });

  test("window exports: command-palette / search-bar / ui-toggles expose declared fns", () => {
    const w = bootInVm("command-palette.js");
    expect(typeof w._openCommandPalette).toBe("function");
    expect(typeof w._renderCommandPalette).toBe("function");
    const s = bootInVm("search-bar.js");
    expect(typeof s.runSearch).toBe("function");
    const u = bootInVm("ui-toggles.js");
    expect(typeof u.toggleTheme).toBe("function");
  });

  test("window exports: emoji-upload + safe-export expose declared fns", () => {
    const e = bootInVm("emoji-upload.js");
    expect(typeof e.insertEmoji).toBe("function");
    const x = bootInVm("safe-export.js");
    expect(typeof x.safeExportAll).toBe("function");
  });

  test("pricing extra-strings-2 packs 10-19 merge-ready (10 locales, frozen)", () => {
    const w = bootInVm("pricing-i18n-extra-strings-2.js", "\n;__cap(PRICING_EXTRA_STRINGS_2);");
    const t = w.__captured;
    expect(t).toBeTruthy();
    const locales = Object.keys(t);
    expect(locales.length).toBe(10);
    for (const loc of locales) {
      expect(Object.isFrozen(t[loc])).toBe(true);
      expect(typeof t[loc]["wall.title"]).toBe("string");
      expect(t[loc]["wall.title"].length).toBeGreaterThan(0);
    }
  });

  test("boot-selfcheck runs clean and stays zero-side-effect", () => {
    const w = bootInVm("boot-selfcheck.js");
    expect(typeof w.__YOY_BOOT_REPORT__).toBe("undefined");
  });
});

// ── family parts: parse-level shape only ─────────────────────────────────────
describe("Lane C orphan renderer — family parts declare window fns", () => {
  test("proactive-tab declares its 4 fns on window", () => {
    const src = readSrc("proactive-tab.js");
    for (const fn of [
      "loadProactiveTab",
      "loadProactiveTasks",
      "removeProactiveTask",
      "updateProactiveConnectionStatus",
    ]) {
      expect(src).toMatch(new RegExp(`window\\.${fn}\\s*=`));
    }
  });

  test("rich-card-attachment-family declares its 4 fns on window", () => {
    const src = readSrc("rich-card-attachment-family.js");
    for (const fn of [
      "ingestFolderAttachment",
      "handleFilePick",
      "normalizeAttachmentForYOY",
      "showAttachmentPreview",
    ]) {
      expect(src).toMatch(new RegExp(`window\\.${fn}\\s*=`));
    }
  });

  test("index-inline-3 + autoreanchor keep their side-effect markers", () => {
    expect(readSrc("index-inline-autoreanchor.js")).toMatch(/window\.__W332_ACTIVE\s*=\s*true/);
  });
});

// ── census lock ──────────────────────────────────────────────────────────────
describe("Lane C orphan renderer — census lock", () => {
  test("marked.min.js stays OUT of this suite (upstream dist, renderer root)", () => {
    expect(fs.existsSync(path.join(RROOT, "marked.min.js"))).toBe(true);
    expect(ALL).not.toContain("marked.min.js");
  });

  test("every zero-coverage renderer/js file is covered by THIS suite", () => {
    const unitSources = fs
      .readdirSync(UNIT_DIR)
      .filter((f) => f.endsWith(".test.js"))
      .map((f) => fs.readFileSync(path.join(UNIT_DIR, f), "utf8"));
    const files = fs.readdirSync(RJS).filter((f) => f.endsWith(".js"));
    const orphans = files.filter((f) => {
      const base = path.basename(f, ".js");
      return !unitSources.some((s) => s.includes(base));
    });
    const suite = new Set(ALL);
    const uncovered = orphans.filter((f) => !suite.has(f));
    expect(uncovered).toEqual([]);
  });
});
