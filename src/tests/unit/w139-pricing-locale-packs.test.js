import { describe, it, expect, afterEach } from "vitest";
import fs from "fs";
import path from "path";

const i18n = require("../../renderer/js/pricing-i18n.js");
const ui = require("../../renderer/js/entitlement-meter.js");

const I18N_SRC = path.join(__dirname, "../../renderer/js/pricing-i18n.js");

/**
 * W139 — THE WALL SPEAKS 12 LANGUAGES (Launch Bible §5 "NEVER GO SILENT").
 *
 * WHY THIS STAGE: W128 localised the wall, its three option labels and the
 * nudges — but only for en/zh-HK/zh-TW/zh-CN. Every other locale chained to
 * English. English is not silence, but a Japanese or German professional
 * reaching the paywall read a foreign language at the exact moment the product
 * asks for money, in a market the Bible explicitly targets (§11).
 *
 * This suite pins:
 *   1. the table grew from 4 packs to 12, and EVERY pack is complete;
 *   2. each new pack renders its OWN language — not English, not Cantonese;
 *   3. the placeholder contract holds in all 12 (a lost {name} is a lost number);
 *   4. no row repeats a placeholder — the real W139 defect, see below;
 *   5. untranslated locales still chain to English, never to a blank;
 *   6. the base en/zh copy is byte-identical (no regression for today's users).
 *
 * THE DEFECT THIS STAGE ALSO FIXED: `meter.pill.lastOne` for zh-TW shipped as
 * "今日 {used}/{used}/{limit} · 剩最後 1 個" — {used} twice, so a Taiwanese user
 * saw "3/3/5". W129 missed it because it only asserted toContain("{used}").
 * Test W139-04 is the guard that class of bug needed: an exact COUNT.
 */

const BASE_LOCALES = ["en", "zh-CN", "zh-HK", "zh-TW"];
const NEW_LOCALES = ["de", "es", "fr", "it", "ja", "ko", "nl", "pt"];

/** Placeholders each key's sentence cannot work without. */
const REQUIRED_PLACEHOLDERS = {
  "wall.quota.withCount": ["used", "limit"],
  "wall.resetAt": ["time"],
  "meter.pill": ["used", "limit"],
  "meter.pill.exhausted": ["used", "limit"],
  "meter.pill.lastOne": ["used", "limit"],
  "meter.pill.capStopped": [],
  "meter.tooltip.exhausted": ["used", "limit"],
  "meter.tooltip.remaining": ["used", "limit", "remaining"],
};

afterEach(() => {
  i18n.clearLocale();
});

describe("W139 — the table grew, and every pack is complete", () => {
  it("W139-01: the 12 W139 packs still ship, no locale silently dropped", () => {
    // W140 completed the table (all 23 app locales); W140 now owns the exact
    // count. This stays a subset pin so it survives further growth.
    for (const loc of [...BASE_LOCALES, ...NEW_LOCALES]) {
      expect(i18n.LOCALES_WITH_TABLE, `${loc} was dropped`).toContain(loc);
    }
    // Still a subset of the app's real locale list — no invented language.
    for (const loc of i18n.LOCALES_WITH_TABLE) {
      expect(i18n.LOCALES, `${loc} is not an app locale`).toContain(loc);
    }
  });

  it("W139-02: every key has copy in every pack (no half-translated row)", () => {
    for (const key of i18n.KEYS) {
      expect(i18n.missingLocales(key), `${key} has a gap`).toEqual([]);
    }
    expect(i18n.KEYS.length).toBe(34); // [2026-11-09 W351b] 30→34: verify.* email-verification gate keys (Boss-sanctioned, PR #1414 wave)
  });

  it("W139-03: each new pack actually differs from English (it translated)", () => {
    for (const loc of NEW_LOCALES) {
      const native = i18n.t("wall.title", null, loc);
      const english = i18n.t("wall.title", null, "en");
      expect(native, `${loc} wall.title is untranslated`).not.toBe(english);
      expect(native.length, `${loc} wall.title is empty`).toBeGreaterThan(0);
    }
  });
});

describe("W139 — the placeholder contract", () => {
  it("W139-04: no row repeats a placeholder (the zh-TW '3/3/5' defect)", () => {
    for (const key of i18n.KEYS) {
      const row = i18n.STRINGS[key];
      for (const loc of i18n.LOCALES_WITH_TABLE) {
        const value = row[loc];
        const found = value.match(/\{(\w+)\}/g) || [];
        const seen = new Set();
        for (const token of found) {
          const name = token.slice(1, -1);
          expect(seen.has(name), `${key}[${loc}] repeats {${name}}: ${value}`).toBe(false);
          seen.add(name);
        }
      }
    }
  });

  it("W139-05: every required placeholder survives in all 12 packs", () => {
    for (const [key, names] of Object.entries(REQUIRED_PLACEHOLDERS)) {
      const row = i18n.STRINGS[key];
      for (const loc of i18n.LOCALES_WITH_TABLE) {
        for (const name of names) {
          expect(row[loc], `${key}[${loc}] lost {${name}}`).toContain(`{${name}}`);
        }
      }
    }
  });

  it("W139-06: interpolation fills real numbers in every new pack", () => {
    for (const loc of NEW_LOCALES) {
      const pill = i18n.t("meter.pill", { used: 3, limit: 5 }, loc);
      expect(pill, `${loc} pill lost its numbers`).toContain("3/5");
      expect(pill, `${loc} leaked a placeholder`).not.toContain("{");
      const tip = i18n.t("meter.tooltip.remaining", { used: 3, limit: 5, remaining: 2 }, loc);
      expect(tip, `${loc} tooltip lost remaining`).toContain("2");
      expect(tip).not.toContain("{");
    }
  });
});

describe("W139 — each locale speaks its own language at the wall", () => {
  it("W139-07: the meter pill renders natively, never the Cantonese string", () => {
    i18n.setLocale("zh-HK");
    const cantonese = ui.formatMeterText({ visible: true, used: 3, limit: 5 });
    const expected = {
      ja: "本日 3/5",
      de: "Heute 3/5",
      fr: "Aujourd'hui 3/5",
      es: "Hoy 3/5",
      pt: "Hoje 3/5",
      it: "Oggi 3/5",
      ko: "오늘 3/5",
      nl: "Vandaag 3/5",
    };
    for (const [loc, want] of Object.entries(expected)) {
      i18n.setLocale(loc);
      const pill = ui.formatMeterText({ visible: true, used: 3, limit: 5 });
      expect(pill, `${loc} pill wrong`).toBe(want);
      expect(pill, `${loc} served Cantonese`).not.toBe(cantonese);
    }
  });

  it("W139-08: the wall offers all three choices in every new language", () => {
    for (const loc of NEW_LOCALES) {
      i18n.setLocale(loc);
      const wall = ui.showWall({ used: 5, limit: 5 }, null);
      expect(wall.actions, `${loc} lost a choice`).toEqual(["teach", "trial", "refer"]);
      expect(wall.options, `${loc} lost an option`).toHaveLength(3);
      // Never silent: every option must carry a label AND a hint.
      for (const opt of wall.options) {
        expect(opt.label, `${loc} option without label`).toBeTruthy();
        expect(opt.hint, `${loc} option without hint`).toBeTruthy();
      }
      expect(wall.title, `${loc} wall title blank`).toBeTruthy();
      expect(wall.message, `${loc} wall message blank`).toBeTruthy();
    }
  });

  it("W139-09: nudges are native too (placements 2,3,4)", () => {
    for (const loc of NEW_LOCALES) {
      for (const key of ["nudge.success.message", "nudge.expiry.message", "nudge.award.message"]) {
        const value = i18n.t(key, null, loc);
        expect(value, `${key} blank in ${loc}`).toBeTruthy();
        expect(value, `${key} untranslated in ${loc}`).not.toBe(i18n.t(key, null, "en"));
      }
    }
  });
});

describe("W139 — never silent, never inventing pricing", () => {
  it("W139-10: a locale the table lacks chains to English, never blank", () => {
    // W140 translated ar/vi/th/ru, so the fallback contract is now exercised
    // with tags no pack will ever claim.
    for (const loc of ["sw", "zu", "xx"]) {
      const pill = i18n.t("meter.pill", { used: 3, limit: 5 }, loc);
      expect(pill, `${loc} went blank`).toBe("Today 3/5");
    }
    // The UI itself still speaks when no locale is set at all.
    i18n.clearLocale();
    expect(ui.formatMeterText({ visible: true, used: 3, limit: 5 })).toBeTruthy();
  });

  it("W139-11: no pack invents a price, a tier or a trial length", () => {
    // §2/§5: the UI is display-only. Price lives in the catalogue, never here.
    const banned = [/\$\s?\d/, /\b29\b/, /\b290\b/, /\b30[-\s]?day/i, /\bmonthly\b/i];
    for (const key of i18n.KEYS) {
      for (const loc of i18n.LOCALES_WITH_TABLE) {
        const value = i18n.STRINGS[key][loc];
        for (const rule of banned) {
          expect(value, `${key}[${loc}] leaked pricing: ${value}`).not.toMatch(rule);
        }
      }
    }
  });

  it("W139-12: the base en/zh copy is byte-identical to W128 (no regression)", () => {
    // Boss's own market must not move while we add languages.
    expect(i18n.t("wall.title", null, "zh-HK")).toBe("今日免費 Deep Task 用完");
    expect(i18n.t("wall.close", null, "zh-HK")).toBe("稍後再算");
    expect(i18n.t("wall.canDo", null, "zh-HK")).toBe("我而家可以：");
    expect(i18n.t("wall.title", null, "en")).toBe("You've used today's free Deep Tasks");
    expect(i18n.t("wall.close", null, "en")).toBe("Decide later");
    // And the default locale is still the legacy Cantonese one.
    expect(i18n.getLocale()).toBe("zh-HK");
  });

  it("W139-13: packs are a separate table, so a bad pack cannot blank the wall", () => {
    const src = fs.readFileSync(I18N_SRC, "utf8");
    expect(src).toContain("const BASE_STRINGS");
    expect(src).toContain("const EXTRA_STRINGS");
    // Base copy wins on merge — en/zh can never be overwritten by a pack.
    expect(src).toMatch(/if \(!row\[loc\]\) row\[loc\] = pack\[key\]/);
  });
});
