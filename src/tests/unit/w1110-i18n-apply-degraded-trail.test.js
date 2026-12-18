/**
 * Pin test — src/renderer/js/i18n-apply.js bounded degraded trail (AME W1110, A126).
 *
 * Each catch site must fail open with exactly one bounded `[i18n] degraded <site>`
 * warn carrying the error IDENTITY only (err.name / err.code) — never err.message,
 * which can carry user paths or raw storage payloads. SITES declares the five sites
 * once; the composer owns "one line, right shape, behaviour unchanged" for all of
 * them, so a new site is one table row, not another twelve-line copy.
 *
 * Pins: zero empty catch bodies · one identity line per site · dedupe per site|code ·
 * 6-line session cap · healthy boot silent · failed hooks never break the apply pass.
 */
import { describe, it, expect } from "vitest";
import fs from "node:fs";
import path from "node:path";
import vm from "node:vm";

const FILE = path.resolve(process.cwd(), "src/renderer/js/i18n-apply.js");
const SRC = fs.readFileSync(FILE, "utf8");

const TRANSLATIONS = {
  en: { hello: "Hello", lang_name: "English" },
  "zh-HK": { hello: "你好", lang_name: "繁體中文" },
};

/** Fresh sandbox per scenario => fresh module-scope trail state (seen/count). */
function loadSandbox(opts = {}) {
  const warns = [];
  const langAttrs = [];
  const sandbox = {
    console: { warn: (m) => warns.push(String(m)), log() {}, debug() {}, error() {}, info() {} },
    window: { addEventListener() {}, dispatchEvent: opts.dispatchEvent || (() => true) },
    document: {
      readyState: "complete",
      querySelectorAll: () => [],
      getElementById: () => null,
      documentElement: { setAttribute: (k, v) => langAttrs.push([k, v]) },
      addEventListener() {},
    },
    localStorage: { getItem: opts.getItem || (() => null), setItem: opts.setItem || (() => {}) },
    navigator: { language: "en-US", languages: ["en-US"] },
    TRANSLATIONS,
    CustomEvent: class CustomEvent {
      constructor(type, init) {
        this.type = type;
        Object.assign(this, init || {});
      }
    },
    setTimeout: () => 0,
    clearTimeout: () => {},
    Date,
  };
  if (opts.YOY !== undefined) sandbox.window.YOY = opts.YOY;
  if (opts.brand) sandbox.window.__reapplyBrand = opts.brand;
  vm.createContext(sandbox);
  vm.runInContext(SRC, sandbox, { filename: FILE });
  return { sandbox, warns, langAttrs };
}

const siteWarns = (warns, site) => warns.filter((w) => w.includes("degraded " + site + ":"));

/** Stub that throws exactly the error the module must report by identity. */
const thrower = (err) => () => {
  throw err;
};
const named = (name, message = name) => thrower(Object.assign(new Error(message), { name }));

/**
 * SINGLE OWNER of the per-site scenarios.
 *   setup  -> option bag that makes exactly this site throw during boot
 *   code   -> the identity the warn must carry (err.name or err.code)
 *   forbid -> substring that must NEVER reach the log (leak guard)
 *   after  -> site-specific behaviour assertions after the one-line contract
 */
const SITES = [
  {
    site: "saved-lang-read",
    code: "SecurityError",
    setup: { getItem: named("SecurityError", "denied /Users/boss/secret") },
    forbid: "/Users/boss",
    after: (sandbox, warns, langAttrs) => {
      expect(sandbox.window.getUiLanguage()).toBe("en");
      expect(langAttrs.some(([k, v]) => k === "lang" && v === "en")).toBe(true);
    },
  },
  {
    site: "lang-persist",
    code: "QuotaExceededError",
    setup: { setItem: named("QuotaExceededError", "QuotaExceededError: 5MB") },
  },
  {
    site: "lang-config-mirror",
    code: "E_IPC_CLOSED",
    setup: { YOY: { saveUiLanguage: thrower(Object.assign(new Error("ipc closed"), { code: "E_IPC_CLOSED" })) } },
  },
  {
    site: "brand-reapply",
    code: "ReferenceError",
    setup: { brand: named("ReferenceError", "brand table missing") },
    after: (sandbox, warns) => {
      // dedupe per site|code: two further failing passes => still one line
      sandbox.window.__i18nApply("zh-HK");
      sandbox.window.__i18nApply("zh-HK");
      expect(siteWarns(warns, "brand-reapply").length).toBe(1);
      expect(sandbox.window.getUiLanguage()).toBe("zh-HK"); // the pass completed
    },
  },
  {
    site: "lang-event-dispatch",
    code: "TypeError",
    setup: { dispatchEvent: named("TypeError", "listener blew up") },
    after: (sandbox) => {
      let ret;
      expect(() => {
        ret = sandbox.window.__i18nApply("zh-HK");
      }).not.toThrow();
      expect(ret).toBe(0); // no [data-i18n] nodes in the mock DOM
    },
  },
];

describe("i18n-apply — no invisible degradation (A126)", () => {
  it("A126-0 hard contract: zero empty catch bodies remain", () => {
    // Catch bodies holding nothing but an optional line comment swallow the error
    // with no trail at all.
    const empty = SRC.match(/catch\s*(\([^)]*\))?\s*\{\s*(?:\/\/[^\n]*\s*)?\}/g) || [];
    expect(empty).toEqual([]);
  });

  for (const { site, code, setup, forbid, after } of SITES) {
    it(`A126 ${site}: one bounded identity line, behaviour unchanged`, () => {
      const { sandbox, warns, langAttrs } = loadSandbox(setup);
      const hits = siteWarns(warns, site);
      expect(hits.length).toBe(1);
      expect(hits[0]).toBe(`[i18n] degraded ${site}: ${code}`);
      if (forbid) expect(hits[0]).not.toContain(forbid); // identity only, never the message
      if (after) after(sandbox, warns, langAttrs);
      else expect(sandbox.window.getUiLanguage()).toBe("en");
    });
  }

  it("A126-6 global cap: at most 6 degraded lines per session, even for 8 distinct failures", () => {
    let i = 0;
    const { sandbox, warns } = loadSandbox({
      brand: () => {
        i += 1;
        throw Object.assign(new Error("boom"), { name: "Err" + i });
      },
    });
    for (let n = 0; n < 8; n++) sandbox.window.__i18nApply("en");
    expect(warns.filter((w) => w.includes("[i18n] degraded ")).length).toBe(6);
  });

  it("A126-7 healthy boot stays silent (zero warnings)", () => {
    const { sandbox, warns, langAttrs } = loadSandbox({
      getItem: () => JSON.stringify({ uiLanguage: "zh-HK" }),
      YOY: { saveUiLanguage: () => {} },
      brand: () => {},
    });
    expect(warns).toEqual([]);
    expect(sandbox.window.getUiLanguage()).toBe("zh-HK");
    expect(langAttrs.some(([k, v]) => k === "lang" && v === "zh-HK")).toBe(true);
    expect(langAttrs.some(([k, v]) => k === "dir" && v === "ltr")).toBe(true);
  });
});
