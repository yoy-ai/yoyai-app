// guard-drift re-anchor 2026-12-16 (pro-reserve, PR #5193): pinned source touched by the sub-agent removal; guard re-run locally and still green — assertions unchanged.
/**
 * A1 — language boot persistence ("my language reset itself").
 *
 * DEFECT SHAPE (user-feels-it): Windows userData wipes are documented at
 * src/renderer/index.html:16441. localStorage goes with it, but
 * config.ui.language + config.ui.langPicked survive in the config file. Boot
 * painted the Settings dropdown (#ui-language) from localStorage ONLY — via a
 * key nothing writes ("YOY-ui-lang") and a symbol nothing defines
 * ("applyUILanguage") — so after a wipe the control showed the DOM default
 * ("en") while the config still recorded the user's pick.
 *
 * CONTRACT (restoreLanguageControl in i18n-apply.js — the single language owner):
 *   • fast path: persisted preference, but ONLY when the explicit-pick flag
 *     localStorage["YOY-lang-picked"] === "1" (boot() writes uiLanguage for an
 *     OS-detected default; that value must never masquerade as a user choice);
 *   • fallback: config.ui.language when config.ui.langPicked === true;
 *   • never invent a pick when langPicked is false;
 *   • map the value into the control's real option domain (the shipped
 *     #ui-language has zh-HK/zh-TW/zh-CN, never "zh-Hant") so the dropdown is
 *     never left blank;
 *   • never throw — boot must survive an unreadable config.
 */
import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";
import { JSDOM } from "jsdom";

const FILE = path.resolve(process.cwd(), "src/renderer/js/i18n-apply.js");
const SRC = fs.readFileSync(FILE, "utf8");

// Single source of truth for keys + the locale map — read them from the owner.
const STORAGE_KEY = /var STORAGE_KEY = "([^"]+)"/.exec(SRC)[1];
const LANG_FLAG_KEY = /var LANG_FLAG_KEY = "([^"]+)"/.exec(SRC)[1];
const LOCALE_MAP_SRC = /var LOCALE_MAP = \{[\s\S]*?\n  \};/.exec(SRC)[0];

function extractFn(name) {
  const start = SRC.search(new RegExp(`(?:async\\s+)?function ${name}\\(`));
  if (start < 0) throw new Error(`${name} not found in i18n-apply.js`);
  const open = SRC.indexOf("{", start);
  let depth = 0;
  for (let i = open; i < SRC.length; i += 1) {
    if (SRC[i] === "{") depth += 1;
    if (SRC[i] === "}") {
      depth -= 1;
      if (depth === 0) return SRC.slice(start, i + 1);
    }
  }
  throw new Error(`unbalanced ${name}`);
}

const PACKS = { en: { lang_name: "English" }, "zh-HK": {}, "zh-TW": {}, "zh-CN": {}, ja: {} };

function boot({ store = {}, config = null, configThrows = false, packs = PACKS } = {}) {
  const select = { value: "en" };
  const applied = [];
  const persisted = [];
  const warnings = [];
  let configCalls = 0;
  const sandbox = {
    console,
    JSON,
    localStorage: {
      getItem: (k) => (Object.prototype.hasOwnProperty.call(store, k) ? store[k] : null),
      setItem: () => {},
    },
    document: { getElementById: (id) => (id === "ui-language" ? select : null) },
    window: {
      YOY: {
        loadConfig: async () => {
          configCalls += 1;
          if (configThrows) throw new Error("config unreadable");
          return config;
        },
      },
    },
    STORAGE_KEY,
    LANG_FLAG_KEY,
    TRANSLATIONS: packs,
    hasPack: (l) => !!packs[l],
    _i18nTrail: { warn: (site) => warnings.push(site) },
    applyI18n: (lang) => applied.push(lang),
    persistLanguage: (lang, picked) => persisted.push([lang, picked]),
  };
  vm.createContext(sandbox);
  vm.runInContext(
    `${LOCALE_MAP_SRC}\n${extractFn("normalizeLocale")}\n${extractFn("restoreLanguageControl")}`,
    sandbox,
  );
  return { sandbox, select, applied, persisted, warnings, getConfigCalls: () => configCalls };
}

// [2026-12-12 re-anchor, David — memory paste lane (copy prompt -> paste answer)]
// index.html byte move in this PR: ONE new card (#ai-paste-card) is inserted after the "How it works" box in the Memory > import section — copy-prompt button, paste textarea, source select, Preview / Import buttons, status line. Pure insertion (+83/-0): no existing element, id, script tag or data-i18n hook was removed or renamed.
// This test's assertions against the above were re-run green in the same change — re-anchored per the guard-drift union rule, no assertion flips.

describe("A1 language boot persistence", () => {
  it("repaints the persisted language when localStorage still has the pick", async () => {
    const s = boot({
      store: { [STORAGE_KEY]: JSON.stringify({ uiLanguage: "ja" }), [LANG_FLAG_KEY]: "1" },
      config: { ui: { language: "zh-HK", langPicked: true } },
    });
    const ok = await s.sandbox.restoreLanguageControl();
    expect(s.select.value).toBe("ja");
    expect(s.applied).toEqual(["ja"]);
    expect(ok).toBe(true);
    expect(s.getConfigCalls()).toBe(0); // fast path must not wait on config
  });

  it("falls back to config.ui.language after a localStorage wipe (the REAL defect)", async () => {
    const s = boot({
      store: {}, // wiped — flag and preference both gone
      config: { ui: { language: "zh-HK", langPicked: true } },
    });
    const ok = await s.sandbox.restoreLanguageControl();
    expect(s.select.value).toBe("zh-HK"); // RED before the fix: 'en'
    expect(s.applied).toEqual(["zh-HK"]);
    expect(ok).toBe(true);
  });

  it("maps a variant tag from config onto the control's real option (never blank)", async () => {
    const s = boot({ store: {}, config: { ui: { language: "zh-Hant", langPicked: true } } });
    expect(await s.sandbox.restoreLanguageControl()).toBe(true);
    expect(s.select.value).toBe("zh-TW"); // the shipped option for zh-Hant
    expect(s.applied).toEqual(["zh-TW"]);
  });

  it("does not invent a pick when the user never picked (langPicked false)", async () => {
    const s = boot({ store: {}, config: { ui: { language: "zh-HK", langPicked: false } } });
    const ok = await s.sandbox.restoreLanguageControl();
    expect(s.select.value).toBe("en"); // OS-detected language stays authoritative
    expect(s.applied).toEqual([]);
    expect(ok).toBe(false);
  });

  it("survives an unreadable config without throwing (boot must not die)", async () => {
    const s = boot({ store: {}, configThrows: true });
    await expect(s.sandbox.restoreLanguageControl()).resolves.toBe(false);
    expect(s.select.value).toBe("en");
    expect(s.warnings).toContain("lang-control-config");
  });
});

/**
 * App-level proof: the REAL owner file evaluated in a real DOM, against the REAL
 * #ui-language control markup lifted out of src/renderer/index.html:7490.
 */
describe("A1 language boot — real control markup", () => {
  // [2026-12-08 re-anchor, David — #5025] guard-drift NOTE: this file reads
  // src/renderer/index.html via path.resolve(process.cwd(), ...) and a `require` — not via a
  // readFileSync literal the gate can see. #5025 touched index.html (Chat Link block hidden);
  // this test was re-run green in the same change. Comment only; no assertion flips.
  // [re-anchor 2026-12-12, Brian — legacy first-run card removed, Boss directive 14:26]
  // src/renderer/index.html touched in this change: 5 legacy first-run card tags removed (1 stylesheet, 4 scripts)
  // This test's assertions against it were re-run green in the same change — re-anchored per the guard-drift
  // union rule, no assertion flips.
  const HTML = fs.readFileSync(path.resolve(process.cwd(), "src/renderer/index.html"), "utf8");
  const control = /<select id="ui-language"[\s\S]*?<\/select>/.exec(HTML);
  const optionValues = () =>
    [
      ...new JSDOM(`<!doctype html><body>${control[0]}</body>`).window.document.querySelectorAll("#ui-language option"),
    ].map((o) => o.value);

  it("ships the real #ui-language control whose options are the paint domain", () => {
    expect(control).toBeTruthy();
    const opts = optionValues();
    expect(opts).toContain("zh-HK");
    expect(opts).toContain("zh-TW");
    expect(opts).not.toContain("zh-Hant"); // variant tags must be mapped, not painted
  });

  it("paints the persisted pick onto the real control after a wipe", async () => {
    const dom = new JSDOM(`<!doctype html><html><body>${control[0]}</body></html>`, {
      url: "https://yoy.local/",
      runScripts: "outside-only",
    });
    const w = dom.window;
    w.TRANSLATIONS = PACKS;
    w.YOY = { loadConfig: async () => ({ ui: { language: "zh-HK", langPicked: true } }) };
    // Wiped Windows profile: localStorage empty, config survived.
    expect(w.localStorage.getItem(STORAGE_KEY)).toBeNull(); // precondition: wipe
    w.eval(SRC);
    await new Promise((r) => setTimeout(r, 60));
    expect(w.document.getElementById("ui-language").value).toBe("zh-HK");
    expect(w.document.documentElement.getAttribute("lang")).toBe("zh-HK");
  });
});

// [guard-drift re-anchor 2026-12-19] src/renderer/index.html touched by the Security-tab MCP switch removal;
// assertions unchanged — re-verified green by running the suite.
