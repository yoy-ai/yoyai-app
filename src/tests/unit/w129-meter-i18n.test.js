import { describe, it, expect, afterEach } from "vitest";
import fs from "fs";
import path from "path";

const i18n = require("../../renderer/js/pricing-i18n.js");
const ui = require("../../renderer/js/entitlement-meter.js");

const METER_SRC = path.join(__dirname, "../../renderer/js/entitlement-meter.js");
// [f2201] u301 split this file into host + parts: pin the WHOLE family so a
// revert that relocates any T() call still trips this guard.
const METER_FAMILY_DIR = path.dirname(METER_SRC);
const METER_FAMILY = fs
  .readdirSync(METER_FAMILY_DIR)
  .filter((f) => /^entitlement-meter.*\.js$/.test(f))
  .sort();
const readMeterFamily = () =>
  METER_FAMILY.map((f) => fs.readFileSync(path.join(METER_FAMILY_DIR, f), "utf8")).join("\n");

const I18N_SRC = path.join(__dirname, "../../renderer/js/pricing-i18n.js");

/**
 * W129 — THE PERSISTENT METER IS LOCALISED (Launch Bible §4 / §5).
 *
 * Bible §4: "Show 'today 3/5' persistently". That pill is the ONE pricing
 * surface that is on screen continuously — not only at the wall.
 *
 * W128 localised the wall, its three option labels and the nudges, but it left
 * `formatMeterText()` / `meterTooltip()` building their strings with plain
 * Cantonese template literals. So a ja-JP or fr-FR user saw "今日 3/5" and
 * "傾偈同讀檔永遠免費" all day long: effectively silence in their own language,
 * which is precisely the failure Bible §5 forbids.
 *
 * This suite pins:
 *   1. every meter key exists and is COMPLETE in all four table locales —
 *      including the placeholder set ({used}/{limit}/{remaining}), which is
 *      where a translation silently loses a number;
 *   2. a non-Chinese locale renders English, never Cantonese (the actual bug);
 *   3. zh-HK still renders byte-identically to the W88–W128 copy (no regression
 *      for the existing audience);
 *   4. the meter still speaks when the locale table is missing entirely
 *      (§5 never-silent: an unavailable table must not blank the pill);
 *   5. the wiring itself — the meter must call T() for these strings, so a
 *      future edit cannot quietly go back to a hardcoded literal.
 */

const METER_KEYS = [
  "meter.pill",
  "meter.pill.exhausted",
  "meter.pill.lastOne",
  "meter.pill.capStopped",
  "meter.tooltip.exhausted",
  "meter.tooltip.remaining",
];

/** Placeholders each key's sentence is meaningless without. */
const REQUIRED_PLACEHOLDERS = {
  "meter.pill": ["used", "limit"],
  "meter.pill.exhausted": ["used", "limit"],
  "meter.pill.lastOne": ["used", "limit"],
  "meter.pill.capStopped": [],
  "meter.tooltip.exhausted": ["used", "limit"],
  "meter.tooltip.remaining": ["used", "limit", "remaining"],
};

/**
 * W139 grew the table to 12 packs. Parity is asserted against the module's own
 * list so adding a pack can never quietly skip the placeholder guard.
 */
const TABLE_LOCALES = i18n.LOCALES_WITH_TABLE;

function meter(overrides) {
  return Object.assign({ visible: true, used: 3, limit: 5 }, overrides || {});
}

afterEach(() => {
  i18n.clearLocale();
});

describe("W129 — meter keys exist and are complete", () => {
  it("every meter key is registered in the table", () => {
    for (const key of METER_KEYS) {
      expect(i18n.KEYS, `${key} missing from KEYS`).toContain(key);
    }
  });

  it("every meter key has all four table locales populated", () => {
    for (const key of METER_KEYS) {
      expect(i18n.missingLocales(key), `${key} has gaps`).toEqual([]);
    }
  });

  it("every locale keeps the placeholders the sentence depends on", () => {
    for (const key of METER_KEYS) {
      const row = i18n.STRINGS[key];
      for (const locale of TABLE_LOCALES) {
        for (const name of REQUIRED_PLACEHOLDERS[key]) {
          expect(row[locale], `${key}[${locale}] lost {${name}}`).toContain(`{${name}}`);
        }
      }
    }
  });

  it("no row smuggles a template-literal placeholder by mistake", () => {
    // Regression pin: a `${limit}` typo was introduced and caught by the guard
    // above. The table must only ever use {name} braces, never `${`.
    for (const key of METER_KEYS) {
      const row = i18n.STRINGS[key];
      for (const locale of TABLE_LOCALES) {
        expect(row[locale], `${key}[${locale}] uses ${`$`}{`).not.toContain("${");
      }
    }
  });
});

describe("W129 — rendering per locale", () => {
  it("renders the quota pill in English", () => {
    i18n.setLocale("en");
    expect(i18n.t("meter.pill", { used: 3, limit: 5 })).toBe("Today 3/5");
  });

  it("renders zh-HK, zh-TW and zh-CN without leaking placeholders", () => {
    const cases = {
      "zh-HK": "今日 3/5",
      "zh-TW": "今日 3/5",
      "zh-CN": "今天 3/5",
    };
    for (const [locale, expected] of Object.entries(cases)) {
      i18n.setLocale(locale);
      expect(i18n.t("meter.pill", { used: 3, limit: 5 })).toBe(expected);
    }
  });

  it("NEVER serves Cantonese to a non-Chinese locale (the W129 bug)", () => {
    // W139: ja/de/fr now ship real packs, so each must render ITS OWN language.
    // W140: ar/vi/th/ru now ship real packs, so the W129 "never Cantonese"
    // guard is asserted across EVERY app locale rather than the two that used
    // to chain to English.
    // NOTE: a CJK codepoint check cannot be used for ja — Japanese kanji share
    // the Han range with Chinese, so "本日" would trip it. The real invariant is
    // "not the Cantonese string", so compare against the zh-HK rendering.
    i18n.setLocale("zh-HK");
    const cantoPill = ui.formatMeterText(meter());
    const cantoTip = ui.meterTooltip(meter());

    const natives = { ja: "本日 3/5", de: "Heute 3/5", fr: "Aujourd'hui 3/5" };
    for (const [locale, expected] of Object.entries(natives)) {
      i18n.setLocale(locale);
      const pill = ui.formatMeterText(meter());
      const tip = ui.meterTooltip(meter());
      expect(pill, `${locale} pill was not localised`).toBe(expected);
      expect(pill, `${locale} served Cantonese`).not.toBe(cantoPill);
      expect(tip, `${locale} served the Cantonese tooltip`).not.toBe(cantoTip);
      expect(tip, `${locale} tooltip lost its numbers`).toContain("2");
    }
    for (const locale of i18n.LOCALES.filter((l) => !l.startsWith("zh"))) {
      i18n.setLocale(locale);
      const pill = ui.formatMeterText(meter());
      expect(pill, `${locale} served Cantonese`).not.toBe(cantoPill);
      expect(ui.meterTooltip(meter()), `${locale} served the Cantonese tooltip`).not.toBe(cantoTip);
      if (locale !== "ja") {
        // Japanese kanji share the Han range with Chinese — only ja is exempt.
        expect(pill, `${locale} pill leaked Chinese`).not.toMatch(/[\u3400-\u9fff]/);
      }
    }
    // A locale the table does not have still chains to English, never blank.
    expect(i18n.t("meter.pill", { used: 3, limit: 5 }, "sw")).toBe("Today 3/5");
  });

  it("interpolates the numbers instead of shipping a placeholder", () => {
    i18n.setLocale("en");
    const text = ui.meterTooltip(meter({ used: 3, limit: 5 }));
    expect(text).toBe("Used 3/5 Deep Tasks today (2 left). Chatting and reading files are always free.");
    expect(text).not.toContain("{");
  });
});

describe("W129 — zh-HK stays byte-identical (no regression)", () => {
  it("keeps the exact pill text the Cantonese audience already reads", () => {
    i18n.setLocale("zh-HK");
    expect(ui.formatMeterText(meter())).toBe("今日 3/5");
  });

  it("keeps the exact exhausted and last-one suffixes", () => {
    i18n.setLocale("zh-HK");
    expect(ui.formatMeterText(meter({ used: 5, limit: 5 }))).toBe("今日 5/5 · 已用完");
    expect(ui.formatMeterText(meter({ used: 4, limit: 5 }))).toBe("今日 4/5 · 剩最後 1 個");
  });

  it("keeps the exact tooltip sentences", () => {
    i18n.setLocale("zh-HK");
    expect(ui.meterTooltip(meter({ used: 5, limit: 5 }))).toBe(
      "今日 5/5 個免費 Deep Task 用完。傾偈仍然免費 — 撳一下睇你嘅三個選擇。",
    );
    expect(ui.meterTooltip(meter({ used: 3, limit: 5 }))).toBe(
      "今日已用 3/5 個 Deep Task（剩 2 個）。傾偈同讀檔永遠免費。",
    );
  });
});

describe("W129 — the meter still speaks when the table is gone", () => {
  it("falls back to the literal instead of rendering an empty pill", () => {
    const saved = global.YOY_PRICING_I18N;
    try {
      delete global.YOY_PRICING_I18N;
      const pill = ui.formatMeterText(meter());
      const tooltip = ui.meterTooltip(meter());
      expect(pill).toBeTruthy();
      expect(tooltip).toBeTruthy();
      // §5: a missing locale table may cost the translation, never the message.
      expect(pill.length).toBeGreaterThan(0);
      expect(pill).toContain("3/5");
    } finally {
      global.YOY_PRICING_I18N = saved;
    }
  });

  it("still reports the remaining count in the fallback tooltip", () => {
    const saved = global.YOY_PRICING_I18N;
    try {
      delete global.YOY_PRICING_I18N;
      expect(ui.meterTooltip(meter({ used: 3, limit: 5 }))).toContain("2");
    } finally {
      global.YOY_PRICING_I18N = saved;
    }
  });
});

describe("W129 — wiring is pinned (a revert cannot go unnoticed)", () => {
  it("the meter reads these strings through T()", () => {
    const src = readMeterFamily();
    for (const key of METER_KEYS) {
      expect(src, `${key} is not wired through T()`).toContain(`"${key}"`);
    }
    expect(src).toContain('T("meter.pill"');
    expect(src).toContain('T("meter.tooltip.remaining"');
  });

  it("T() is given a literal fallback, never called without one", () => {
    const src = readMeterFamily();
    // Every meter T() call takes (key, fallback...) so a missing key still speaks.
    for (const key of METER_KEYS) {
      const re = new RegExp(`T\\("${key.replace(/\./g, "\\.")}",\\s*[\`"]`);
      expect(re.test(src), `${key} has no literal fallback`).toBe(true);
    }
  });

  it("the table file stays free of duplicate keys", () => {
    const src = fs.readFileSync(I18N_SRC, "utf8");
    // W139: keys legitimately appear once per extended pack, so "declared once"
    // now means once in the BASE table. A true duplicate inside base still fails.
    const baseStart = src.indexOf("const BASE_STRINGS");
    const extraStart = src.indexOf("const EXTRA_STRINGS");
    expect(baseStart, "BASE_STRINGS literal not found").toBeGreaterThan(-1);
    expect(extraStart, "EXTRA_STRINGS literal not found").toBeGreaterThan(-1);
    const baseSrc = src.slice(baseStart, extraStart);
    for (const key of METER_KEYS) {
      const occurrences = baseSrc.split(`"${key}":`).length - 1;
      expect(occurrences, `${key} declared ${occurrences}x in base`).toBe(1);
    }
    // Each extended pack must declare a meter key AT MOST once.
    const packSrc = src.slice(extraStart);
    for (const key of METER_KEYS) {
      const perPack = packSrc.split(`"${key}":`).length - 1;
      expect(
        perPack,
        `${key} appears ${perPack}x across packs (<= ${i18n.LOCALES_WITH_TABLE.length - 4} expected)`,
      ).toBeLessThanOrEqual(i18n.LOCALES_WITH_TABLE.length - 4);
    }
  });
});
