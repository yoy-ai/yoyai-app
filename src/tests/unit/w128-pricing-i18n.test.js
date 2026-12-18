import { describe, it, expect, afterEach } from "vitest";
import fs from "fs";
import path from "path";

const i18n = require("../../renderer/js/pricing-i18n.js");
const ui = require("../../renderer/js/entitlement-meter.js");

const I18N_SRC = path.join(__dirname, "../../renderer/js/pricing-i18n.js");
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

const NUDGE_SRC = path.join(__dirname, "../../renderer/js/entitlement-nudge.js");
const HTML_SRC = path.join(__dirname, "../../renderer/index.html");

/**
 * W128 — PRICING UI LOCALISATION (Launch Bible §5 "NEVER GO SILENT").
 *
 * W88–W113 shipped the wall, the meter and the nudges with Cantonese copy
 * hardcoded as literals, so a de-DE or ja-JP user hitting the Deep Task limit
 * was shown Chinese: effectively silent in their own language.
 *
 * This suite pins:
 *   1. the table is complete for every locale it claims (no partial rows),
 *   2. the legacy zh-HK default is preserved byte-for-byte (no regression),
 *   3. English users get English, and unknown locales degrade to English,
 *   4. an unknown key returns "" so callers keep their literal (never blank),
 *   5. the UI invents no price, quota or trial length,
 *   6. the wall + nudge are actually wired, and index.html loads the table.
 */

afterEach(() => {
  i18n.clearLocale();
});

describe("W128 — pricing i18n table", () => {
  it("W128-01: every claimed locale has a complete row for every key", () => {
    // W139 took the table from 4 packs to 12; W140 completed it — every locale
    // the app ships now has a pack. Pinned exactly so a pack cannot silently
    // disappear (that would mute a whole language at the wall).
    expect(i18n.LOCALES_WITH_TABLE).toEqual([...i18n.LOCALES].sort());
    expect(i18n.LOCALES_WITH_TABLE.length).toBe(23);
    expect(i18n.KEYS.length).toBeGreaterThan(20);
    for (const key of i18n.KEYS) {
      expect(i18n.missingLocales(key), `${key} is missing a locale`).toEqual([]);
    }
  });

  it("W128-02: defaults to zh-HK so W88–W113 copy is unchanged", () => {
    expect(i18n.getLocale()).toBe("zh-HK");
    expect(i18n.LEGACY_DEFAULT_LOCALE).toBe("zh-HK");
    expect(i18n.t("wall.title")).toBe("今日免費 Deep Task 用完");
    expect(i18n.t("wall.close")).toBe("稍後再算");
    expect(i18n.t("wall.canDo")).toBe("我而家可以：");
  });

  it("W128-03: an English user is spoken to in English", () => {
    i18n.setLocale("en");
    expect(i18n.getLocale()).toBe("en");
    expect(i18n.t("wall.title")).toMatch(/Deep Task/);
    expect(i18n.t("wall.title")).not.toBe("今日免費 Deep Task 用完");
    expect(i18n.t("wall.close")).toBe("Decide later");
  });

  it("W128-04: resolves BCP-47 tags and chains the Chinese variants", () => {
    expect(i18n.resolveLocale("zh-hk")).toBe("zh-HK");
    expect(i18n.resolveLocale("zh_TW")).toBe("zh-TW");
    expect(i18n.resolveLocale("zh-Hans")).toBe("zh-CN");
    expect(i18n.resolveLocale("zh")).toBe("zh-HK");
    expect(i18n.resolveLocale("de-DE")).toBe("de");
    expect(i18n.resolveLocale("ja-JP")).toBe("ja");
    expect(i18n.resolveLocale("")).toBe(null);
    expect(i18n.resolveLocale(null)).toBe(null);

    expect(i18n.chainFor("zh-HK")).toEqual(["zh-HK", "zh-TW", "en"]);
    expect(i18n.chainFor("zh-TW")).toEqual(["zh-TW", "zh-HK", "en"]);
    expect(i18n.chainFor("ja")).toEqual(["ja", "en"]);
  });

  it("W128-05: unreleased locales fall back to English, never to a blank", () => {
    i18n.setLocale("vi");
    expect(i18n.getLocale()).toBe("vi");
    const title = i18n.t("wall.title");
    expect(title).toBeTruthy();
    expect(title).toMatch(/Deep Task/); // chained to en
    expect(title).not.toMatch(/[一-鿿]/);
  });

  it("W128-06: an unknown key returns '' so the caller keeps its literal", () => {
    expect(i18n.t("does.not.exist")).toBe("");
    expect(i18n.t("")).toBe("");
    expect(i18n.t(null)).toBe("");
    expect(i18n.t(undefined)).toBe("");
    expect(i18n.t(42)).toBe("");
  });

  it("W128-07: quota numbers are interpolated, never hardcoded", () => {
    expect(i18n.t("wall.quota.withCount", { used: 5, limit: 5 }, "en")).toContain("5/5");
    expect(i18n.t("wall.quota.withCount", { used: 3, limit: 5 }, "zh-HK")).toBe("你今日 3/5 個免費任務用晒。");
    expect(i18n.t("wall.resetAt", { time: "00:00" }, "en")).toContain("00:00");
    // a missing variable must not print "undefined"
    expect(i18n.t("wall.quota.withCount", {}, "en")).not.toContain("undefined");
  });

  it("W128-08: the table invents no price, tier or trial length", () => {
    const banned = [/\$\s?\d/, /\b29\b/, /\b290\b/, /\b30[-\s]?day/i, /\bmonthly\b/i];
    for (const key of i18n.KEYS) {
      for (const loc of i18n.LOCALES_WITH_TABLE) {
        const value = i18n.STRINGS[key][loc];
        for (const rule of banned) {
          expect(value, `${key} (${loc}) leaked pricing detail: ${value}`).not.toMatch(rule);
        }
      }
    }
  });
});

describe("W128 — the wall speaks the user's language", () => {
  it("W128-09: en user gets English copy AND all three choices", () => {
    i18n.setLocale("en");
    const wall = ui.showWall({ used: 5, limit: 5 }, null);

    expect(wall.actions).toEqual(["teach", "trial", "refer"]);
    expect(wall.options).toHaveLength(3);
    expect(wall.title).not.toMatch(/[一-鿿]/);
    expect(wall.message).not.toMatch(/[一-鿿]/);
    expect(wall.message).toMatch(/Pro/);
    expect(wall.message).toContain("(a)");
    expect(wall.message).toContain("(b)");
    expect(wall.message).toContain("(c)");
  });

  it("W128-10: zh-HK default is byte-identical to the pre-W128 wall", () => {
    i18n.clearLocale();
    const wall = ui.showWall({ used: 5, limit: 5 }, null);

    expect(wall.title).toBe("今日免費 Deep Task 用完");
    expect(wall.options[0].label).toBe("免費教我手動做");
    expect(wall.options[1].label).toBe("開 Pro 免費試用");
    expect(wall.options[2].label).toBe("推薦朋友，即刻 +14 日");
    expect(wall.message).toContain("我而家可以：");
    expect(wall.message).toContain("我唔會靜靜停低 — 揀邊個都得。");
    expect(wall.message).toContain("你今日 5/5 個免費任務用晒。");
  });

  it("W128-11: a partial payload still speaks and still offers three choices", () => {
    i18n.setLocale("en");
    const wall = ui.showWall({}, null);
    expect(wall.message.length).toBeGreaterThan(10);
    expect(wall.actions).toEqual(["teach", "trial", "refer"]);
    expect(wall.options.every((o) => typeof o.label === "string" && o.label.length > 0)).toBe(true);
  });

  it("W128-12: the wall never goes mute in any shipped locale", () => {
    for (const loc of i18n.LOCALES) {
      i18n.setLocale(loc);
      const wall = ui.showWall({ used: 5, limit: 5 }, null);
      expect(wall.title.length, `${loc} produced an empty title`).toBeGreaterThan(0);
      expect(wall.message.length, `${loc} produced an empty message`).toBeGreaterThan(0);
      expect(wall.options).toHaveLength(3);
      for (const option of wall.options) {
        expect(option.label.length, `${loc} blank option`).toBeGreaterThan(0);
      }
    }
  });
});

describe("W128 — wiring", () => {
  it("W128-13: the wall and nudge resolve copy through the table", () => {
    const meterSrc = readMeterFamily();
    expect(meterSrc).toMatch(/function T\(key, fallback, vars\)/);
    expect(meterSrc).toContain('T("wall.title"');
    expect(meterSrc).toContain("wall.option.${canon.id}.label");
    expect(meterSrc).toContain('T("wall.close"');
    expect(meterSrc).toContain('T("wall.notSilent"');

    const nudgeSrc = fs.readFileSync(NUDGE_SRC, "utf8");
    expect(nudgeSrc).toMatch(/function T\(key, fallback, vars\)/);
    expect(nudgeSrc).toContain("nudge.${placement}.message");
    expect(nudgeSrc).toContain("nudge.${placement}.label");
    expect(nudgeSrc).toContain('T("nudge.dismiss"');
  });

  it("W128-14: index.html loads the table before its consumers", () => {
    const html = fs.readFileSync(HTML_SRC, "utf8");
    const tableAt = html.indexOf('src="js/pricing-i18n.js"');
    const meterAt = html.indexOf('src="js/entitlement-meter.js"');
    const nudgeAt = html.indexOf('src="js/entitlement-nudge.js"');

    expect(tableAt).toBeGreaterThan(-1);
    expect(meterAt).toBeGreaterThan(-1);
    expect(nudgeAt).toBeGreaterThan(-1);
    expect(tableAt).toBeLessThan(meterAt);
    expect(tableAt).toBeLessThan(nudgeAt);
  });

  it("W128-15: the module registers itself on the global for the renderer", () => {
    const src = fs.readFileSync(I18N_SRC, "utf8");
    expect(src).toContain("global.YOY_PRICING_I18N");
    expect(globalThis.YOY_PRICING_I18N).toBeTruthy();
    expect(typeof globalThis.YOY_PRICING_I18N.t).toBe("function");
  });
});
