/**
 * A1 language boot — a localStorage wipe must NOT destroy the user's explicit
 * language choice.
 *
 * Symptom measured on a live build (v1.6.0 @d78da16bf, Fay):
 *   save-ui-language -> config.ui.language = "zh-HK" ✅, config getter zh-HK ✅,
 *   but after location.reload(): documentElement.lang = "fr", #ui-language = "fr".
 *
 * Root cause: boot() applied the OS/detected locale and called persistLanguage()
 * SYNCHRONOUSLY, before restoreLanguageControl() (the config backstop) had read
 * config.ui.langPicked. persistLanguage() mirrors into config, so the OS locale
 * overwrote config.ui.language while langPicked stayed true — the choice was not
 * ignored, it was destroyed, and the next boot replayed the wrong language.
 *
 * Contract pinned here (app-level, no model in the loop):
 *   1. wiped localStorage + config {language:"zh-HK", langPicked:true} =>
 *      the detected OS locale is NEVER mirrored into config
 *   2. the restored choice is applied to the DOM (documentElement lang)
 *   3. a config language the user never picked (langPicked !== true) is NOT
 *      replayed — the OS locale still wins, no invented pick
 */
import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";

const FILE = path.resolve(process.cwd(), "src/renderer/js/i18n-apply.js");
const SRC = fs.readFileSync(FILE, "utf8");

const TRANSLATIONS = {
  en: { lang_name: "English" },
  fr: { lang_name: "Français" },
  de: { lang_name: "Deutsch" },
  "zh-HK": { lang_name: "繁體中文" },
};

/** Fresh sandbox per scenario; `writes` records every config mirror. */
function load(configData) {
  const writes = [];
  const store = {};
  const langAttrs = [];
  const sandbox = {
    console: { warn() {}, log() {}, error() {}, info() {}, debug() {} },
    window: { addEventListener() {}, dispatchEvent: () => true },
    document: {
      readyState: "complete",
      querySelectorAll: () => [],
      getElementById: () => null,
      documentElement: { setAttribute: (k, v) => langAttrs.push([k, v]) },
      addEventListener() {},
    },
    localStorage: {
      getItem: (k) => (Object.prototype.hasOwnProperty.call(store, k) ? store[k] : null),
      setItem: (k, v) => {
        store[k] = String(v);
      },
    },
    navigator: { language: "fr-FR", languages: ["fr-FR"] },
    TRANSLATIONS,
    CustomEvent: class {
      constructor(t, i) {
        this.type = t;
        Object.assign(this, i || {});
      }
    },
    setTimeout: () => 0,
    clearTimeout() {},
    Date,
  };
  sandbox.window.YOY = {
    loadConfig: () => Promise.resolve(configData),
    saveUiLanguage: (lang, picked) => {
      writes.push([lang, picked === true]);
      return Promise.resolve(true);
    },
  };
  vm.createContext(sandbox);
  vm.runInContext(SRC, sandbox, { filename: FILE });
  return { sandbox, writes, store, langAttrs };
}

const flush = () => new Promise((r) => setTimeout(r, 0));

describe("A1 language boot — config choice survives a localStorage wipe", () => {
  it("never mirrors the OS locale over an explicitly picked language", async () => {
    const { sandbox, writes, langAttrs } = load({ ui: { language: "zh-HK", langPicked: true } });
    await flush();

    // 1. THE DEFECT: the detected locale must never reach config.ui.language.
    expect(writes.filter(([l]) => l === "fr")).toEqual([]);
    // 2. the restored choice is what gets persisted and applied
    expect(writes[0]).toEqual(["zh-HK", true]);
    expect(sandbox.window.getUiLanguage()).toBe("zh-HK");
    expect(langAttrs.some(([k, v]) => k === "lang" && v === "zh-HK")).toBe(true);
  });

  it("does not replay a language the user never picked (no invented choice)", async () => {
    const { sandbox, writes } = load({ ui: { language: "de" } });
    await flush();

    // OS locale (fr) wins; config is never treated as a human choice.
    expect(sandbox.window.getUiLanguage()).toBe("fr");
    expect(writes.some(([l, picked]) => l === "de" && picked === true)).toBe(false);
    expect(writes.some(([l]) => l === "fr")).toBe(true);
  });
});
