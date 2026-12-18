// [AME C595] SET-10 — Settings i18n sync audit guard.
//
// Why this file exists (real defects found by the SET-10 audit, all shipped):
//   1. applyI18n() wrote pack values verbatim when `pack[key] != null`. 1058
//      entries in the 12 second-tier packs ship "" and 192 shipped the raw key
//      echoed back as its own value. Result: a Dutch/Polish/Ukrainian/Italian/
//      Thai Settings window rendered EMPTY labels and raw keys such as
//      "per_this_page_shapes_how_yoy_talks_and_wor" instead of copy.
//   2. window.t() returned the echo as if it were a translation (v !== "").
//   3. Nothing checked that the keys the Settings tabs use actually resolve in
//      all 23 packs — r17 only walks data-i18n hooks in index.html.
//
// The fix (src/renderer/js/i18n-apply.js): blank + key-echo count as MISSING →
// fall back to EN → leave shipped DOM text alone. These tests lock that in:
//   • every Settings key resolves to real copy in ALL 23 languages
//   • applyI18n never writes a blank or a raw key for any hook × any pack
//   • the untranslated-entry ledger can only shrink (pinned counts)
//   • pricing-i18n has no gaps for any locale
import { describe, it, expect } from "vitest";
import { readFileSync, readdirSync, existsSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, join } from "node:path";
import { createContext, runInContext } from "node:vm";

const ROOT = join(dirname(fileURLToPath(import.meta.url)), "..", "..", "..");
const RENDERER = join(ROOT, "src/renderer");
const PACK_DIR = join(RENDERER, "i18n/packs");

function loadTranslations() {
  const ctx = createContext({});
  for (const f of ["en.js"].concat(readdirSync(PACK_DIR).filter((f) => f.endsWith(".js") && f !== "en.js").sort())) {
    runInContext(readFileSync(join(PACK_DIR, f), "utf8"), ctx, { filename: f });
  }
  return runInContext("TRANSLATIONS", ctx);
}

// Files owned by the Settings tabs (SET-01..09) — the audit surface.
const SETTINGS_FILES = [
  "js/settings-loaders.js",
  "js/account.js",
  "js/account-profile.js",
  "js/account-billing.js",
  "js/account-signin-methods.js",
  "js/account-email-link.js",
  "js/social-signin.js",
  "js/api-keys.js",
  "js/api-keys-models.js",
  "js/api-keys-health.js",
  "js/api-key-validator.js",
  "js/security-safety.js",
  "js/personality-settings.js",
  "js/personality-profiles.js",
  "js/connect-tab.js",
  "js/connect-cards.js",
  "js/connect-render.js",
  "js/connect-generic.js",
  "js/connect-details.js",
  "js/connect-tail.js",
  "js/connect-capability.js",
  "js/connect-oauth.js",
  "js/connect-oauth-test.js",
  "js/connect-email-wizard.js",
  "js/connect-email-memory.js",
  "js/channel-functions.js",
  "js/channel-save-functions.js",
  "js/channel-tools-integrations-enhancements.js",
  "js/channel-tools-integrations.js",
  "js/channel-parity-notice.js",
  "js/ai-assistant-tab.js",
  "js/skills-mcp.js",
  "js/capabilities-skills.js",
  "js/advanced-tab.js",
  "js/local-ai-setup.js",
  "js/knowledge-settings.js",
  "js/enhancement-stt-settings.js",
  "js/extensions-tab.js",
  "js/export-import.js",
  "js/backup-restore.js",
  "js/hardware-mlx.js",
  "js/voice-picker.js",
];

function settingsKeys() {
  const keys = new Set();
  for (const rel of [...SETTINGS_FILES, "index.html"]) {
    const abs = join(RENDERER, rel);
    if (!existsSync(abs)) continue;
    const src = readFileSync(abs, "utf8");
    for (const m of src.matchAll(/data-i18n(?:-[a-z-]+)?="([^"]+)"/g)) keys.add(m[1]);
    for (const m of src.matchAll(/\b(?:t|tr|i18n|__t|translate)\(\s*['"]([a-zA-Z][\w.-]*)['"]/g)) keys.add(m[1]);
  }
  return keys;
}

const isRealCopy = (v, key) => typeof v === "string" && v.trim() !== "" && v !== key;

// ── A. Settings copy resolves everywhere ─────────────────────────────────────
describe("A. SET-10 — settings keys resolve in all 23 packs", () => {
  const T = loadTranslations();
  const LANGS = Object.keys(T).sort();
  const enKeys = new Set(Object.keys(T.en));

  it("A1. exactly 23 language packs, EN is the reference pack", () => {
    expect(LANGS.length).toBe(23);
    expect(enKeys.size).toBeGreaterThan(1900); // 1990 at C595 — never silently truncated
  });

  it("A2. every global key used by the Settings surface exists in EN", () => {
    // Keys absent from EN are file-local COPY micro-dictionaries (e.g.
    // account-signin-methods.js) with their OWN 4-language table + EN fallback;
    // those are asserted in A4 instead.
    const used = settingsKeys();
    expect(used.size).toBeGreaterThan(1400); // extraction actually found the surface
    const missing = [...used].filter((k) => !enKeys.has(k) && !/[A-Z]/.test(k));
    // audit trail: these are the 26 local-dict keys (noBridge, switchConfirm, …)
    const knownLocal = new Set([
      "noBridge",
      "unknownReason",
      "failed",
      "noSignOut",
      "signOutFailed",
      "title",
      "sub",
      "current",
      "localMode",
      "switchConfirm",
      "switchWarn",
      "signOut",
      "badEmail",
      "sending",
      "sendFailed",
      "sent",
      "badCode",
      "verifying",
      "verifyFailed",
      "linked",
      "pickProvider",
      "providers",
      "email",
      "code",
      "cancel",
      "send",
      "verify",
    ]);
    expect(missing.filter((k) => !knownLocal.has(k))).toEqual([]);
  });

  it("A3. every Settings key resolves to real copy in ALL 23 languages (blank/echo → EN)", () => {
    const used = [...settingsKeys()].filter((k) => enKeys.has(k));
    const dead = [];
    for (const k of used) {
      for (const L of LANGS) {
        const pack = T[L] && T[L][k];
        const resolved = isRealCopy(pack, k) ? pack : T.en[k];
        if (!isRealCopy(resolved, k)) dead.push(`${L}.${k}`);
      }
    }
    expect(dead).toEqual([]);
  });

  it("A4. file-local COPY tables keep an EN fallback (no silent blank)", () => {
    for (const rel of ["js/account-signin-methods.js", "js/account-email-link.js"]) {
      const src = readFileSync(join(RENDERER, rel), "utf8");
      expect(src, `${rel} must fall back to COPY.en`).toMatch(/COPY\.en/);
    }
  });
});

// ── B. Real applyI18n / t() behaviour over a stub DOM ────────────────────────
function bootRenderer(T, hooks) {
  const nodes = hooks.map(({ key, attr }) => {
    const node = {
      _attrs: { [attr]: key },
      textContent: "SHIPPED COPY",
      placeholder: "SHIPPED",
      title: "SHIPPED",
      getAttribute(a) {
        return this._attrs[a] ?? null;
      },
      setAttribute(a, v) {
        this[a] = v;
        this._attrs[a] = v;
      },
    };
    return node;
  });
  const byAttr = (attr) => nodes.filter((n) => n._attrs[attr] !== undefined);
  const document = {
    readyState: "complete",
    documentElement: {
      attrs: {},
      setAttribute(k, v) {
        this.attrs[k] = v;
      },
    },
    querySelectorAll(sel) {
      if (sel === "[data-i18n]") return byAttr("data-i18n");
      if (sel === "[data-i18n-placeholder]") return byAttr("data-i18n-placeholder");
      if (sel === "[data-i18n-title]") return byAttr("data-i18n-title");
      return [];
    },
    getElementById() {
      return null;
    },
    addEventListener() {},
  };
  const sandbox = {
    console: { log() {}, warn() {}, error() {} },
    document,
    navigator: { language: "en", languages: ["en"] },
    localStorage: {
      getItem() {
        return null;
      },
      setItem() {},
    },
    TRANSLATIONS: T,
    CustomEvent: class {
      constructor(t, o) {
        this.type = t;
        this.detail = o && o.detail;
      }
    },
    setTimeout() {
      return 0;
    },
    JSON,
  };
  sandbox.window = sandbox;
  sandbox.globalThis = sandbox;
  sandbox.window.addEventListener = () => {};
  sandbox.window.dispatchEvent = () => {};
  const ctx = createContext(sandbox);
  runInContext(readFileSync(join(RENDERER, "js/i18n-apply.js"), "utf8"), ctx, { filename: "i18n-apply.js" });
  return { sandbox, nodes };
}

const HOOKS = (() => {
  const html = readFileSync(join(RENDERER, "index.html"), "utf8");
  const hooks = [];
  const push = (attr, re) => {
    for (const m of html.matchAll(re)) hooks.push({ attr, key: m[1] });
  };
  push("data-i18n", /data-i18n="([^"]+)"/g);
  push("data-i18n-placeholder", /data-i18n-placeholder="([^"]+)"/g);
  push("data-i18n-title", /data-i18n-title="([^"]+)"/g);
  return hooks;
})();

describe("B. SET-10 — applyI18n never renders blank or a raw key", () => {
  const T = loadTranslations();

  it("B1. all 23 packs × every index.html hook resolve to real copy", () => {
    expect(HOOKS.length).toBeGreaterThan(500);
    const { sandbox, nodes } = bootRenderer(T, HOOKS);
    const bad = [];
    for (const L of Object.keys(T).sort()) {
      sandbox.window.__i18nApply(L);
      nodes.forEach((n, i) => {
        const { attr, key } = HOOKS[i];
        const prop = { "data-i18n": "textContent", "data-i18n-placeholder": "placeholder", "data-i18n-title": "title" }[
          attr
        ];
        const rendered = n[prop];
        if (rendered == null || String(rendered).trim() === "") bad.push(`${L}.${key} → BLANK (${attr})`);
        else if (String(rendered) === key) bad.push(`${L}.${key} → RAW KEY (${attr})`);
      });
    }
    expect(bad.slice(0, 20)).toEqual([]);
  });

  it('B2. a pack string that is blank falls back to the EN sentence, not to ""', () => {
    const hookKey = "per_this_page_shapes_how_yoy_talks_and_wor";
    const blanked = { ...T, nl: { ...T.nl, [hookKey]: "" } };
    const { sandbox, nodes } = bootRenderer(blanked, [{ attr: "data-i18n", key: hookKey }]);
    sandbox.window.__i18nApply("nl");
    expect(nodes[0].textContent).toBe(T.en[hookKey]);
    expect(nodes[0].textContent).not.toBe("");
  });

  it("B3. a key echoed as its own value falls back to EN copy in the DOM", () => {
    const hookKey = "acc_any_device";
    const echoed = { ...T, it: { ...T.it, [hookKey]: hookKey } };
    const { sandbox, nodes } = bootRenderer(echoed, [{ attr: "data-i18n", key: hookKey }]);
    sandbox.window.__i18nApply("it");
    expect(nodes[0].textContent).toBe(T.en[hookKey]);
  });

  it("B4. unknown key leaves the shipped DOM text alone (never blanks a label)", () => {
    const { sandbox, nodes } = bootRenderer(T, [{ attr: "data-i18n", key: "no_such_key_anywhere" }]);
    sandbox.window.__i18nApply("de");
    expect(nodes[0].textContent).toBe("SHIPPED COPY");
  });

  it("B5. placeholders and titles get the same defence", () => {
    const key = "any_ph_bottoken";
    const broken = { ...T, th: { ...T.th, [key]: "" } };
    const { sandbox, nodes } = bootRenderer(broken, [
      { attr: "data-i18n-placeholder", key },
      { attr: "data-i18n-title", key },
    ]);
    sandbox.window.__i18nApply("th");
    expect(nodes[0].placeholder).toBe(T.en[key]);
    expect(nodes[1].title).toBe(T.en[key]);
  });

  it("B6. t() ignores blank AND key-echo values, then tries EN, then the fallback", () => {
    const T2 = {
      ...T,
      nl: { ...T.nl, _t_blank: "", _t_echo: "_t_echo" },
      en: { ...T.en, _t_blank: "EN blank fallback", _t_echo: "EN echo fallback" },
    };
    const { sandbox } = bootRenderer(T2, []);
    sandbox.window.__i18nApply("nl");
    const t = sandbox.window.t;
    expect(t("_t_blank")).toBe("EN blank fallback");
    expect(t("_t_echo")).toBe("EN echo fallback");
    expect(t("_t_missing", "CALLER FALLBACK")).toBe("CALLER FALLBACK");
  });
});

// ── C. Pack integrity ledger ────────────────────────────────────────────────
describe("C. SET-10 — pack integrity ledger", () => {
  const T = loadTranslations();

  it("C1. no pack value is the raw key echoed back (was 192, fixed at C595)", () => {
    const echo = [];
    for (const L of Object.keys(T)) {
      for (const [k, v] of Object.entries(T[L])) if (typeof v === "string" && v === k) echo.push(`${L}.${k}`);
    }
    expect(echo).toEqual([]);
  });

  it('C2. untranslated ("") entries never grow — pinned per pack at C595', () => {
    // These strings are not translated yet. They now RENDER as EN via the
    // resolver, so they are a copy-quality debt, not a blank UI. The pin keeps
    // the debt from growing while translation work continues: lower the numbers
    // as packs get filled — never raise them.
    const PINNED = {
      hi: 83,
      id: 74,
      it: 97,
      ms: 104,
      nl: 143,
      pl: 107,
      ru: 73,
      th: 74,
      tr: 74,
      uk: 111,
      vi: 103,
      ar: 14,
      es: 1,
    };
    const actual = {};
    for (const L of Object.keys(T)) {
      const n = Object.values(T[L]).filter((v) => typeof v === "string" && v.trim() === "").length;
      if (n) actual[L] = n;
    }
    for (const [L, n] of Object.entries(actual)) {
      expect(PINNED[L], `${L} is not in the ledger — new pack or new debt`).toBeDefined();
      expect(n, `${L} untranslated entries grew (${n} > ${PINNED[L]})`).toBeLessThanOrEqual(PINNED[L]);
    }
  });

  it("C3. EN has no blank placeholder copy of its own", () => {
    const blanks = Object.entries(T.en)
      .filter(([, v]) => typeof v === "string" && v.trim() === "")
      .map(([k]) => k);
    expect(blanks).toEqual([]);
  });
});

// ── D. pricing-i18n table (the wall / meter / nudges) ───────────────────────
describe("D. SET-10 — pricing-i18n covers all 23 locales", () => {
  it("D1. every pricing key resolves non-empty in every shipped locale", async () => {
    const api = (await import(join(RENDERER, "js/pricing-i18n.js"))).default;
    expect(api.KEYS.length).toBeGreaterThanOrEqual(30);
    const dead = [];
    for (const [k, row] of Object.entries(api.STRINGS)) {
      for (const L of api.LOCALES) {
        const v = row[L];
        if (typeof v !== "string" || !v.trim() || v === k) dead.push(`${L}.${k}`);
      }
    }
    expect(dead).toEqual([]);
    expect(api.LOCALES.length).toBe(23);
  });
});

// ── E. syntax ───────────────────────────────────────────────────────────────
describe("E. SET-10 — syntax", () => {
  it("E1. i18n-apply.js parses", async () => {
    const { execFileSync } = await import("node:child_process");
    execFileSync(process.execPath, ["--check", join(RENDERER, "js/i18n-apply.js")], { timeout: 120000 });
  });
});
