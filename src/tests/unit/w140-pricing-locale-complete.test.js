import { describe, it, expect, afterEach } from "vitest";
import fs from "fs";
import path from "path";

const i18n = require("../../renderer/js/pricing-i18n.js");
const ui = require("../../renderer/js/entitlement-meter.js");

const I18N_SRC = path.join(__dirname, "../../renderer/js/pricing-i18n.js");
const METER_SRC = path.join(__dirname, "../../renderer/js/entitlement-meter.js");
// [f2201] u301 split entitlement-meter.js into host + parts: pin the WHOLE family.
const METER_FAMILY_DIR = path.dirname(METER_SRC);
const METER_FAMILY = fs
  .readdirSync(METER_FAMILY_DIR)
  .filter((f) => /^entitlement-meter.*\.js$/.test(f))
  .sort();
const readMeterFamily = () =>
  METER_FAMILY.map((f) => fs.readFileSync(path.join(METER_FAMILY_DIR, f), "utf8")).join("\n");

/**
 * W140 — THE WALL NOW SPEAKS EVERY LANGUAGE THE APP SHIPS (Bible §5).
 *
 * WHY THIS STAGE: W139 gave the wall 12 packs. The app ships 23 locales, so a
 * Ukrainian, Hindi, Vietnamese or Thai user still reached the paywall — the one
 * moment the product asks for money — reading English while the rest of YOY
 * spoke their language. This closes the table.
 *
 * It also fixes what translating Arabic alone would have shipped: Arabic is
 * RTL, and the meter pill / wall were built as a plain LTR flex column. Copy in
 * Arabic inside an LTR container renders its mixed Arabic+digit runs ("3/5",
 * "+14") in the wrong visual order — correct to someone who cannot read Arabic,
 * broken to the reader it was written for. W140-11/12 pin the direction wiring.
 *
 * Display-only invariants (Bible §2/§5/§6) are re-asserted over ALL 23 packs:
 * no price, no tier beyond Pro, no invented trial length, and referral copy
 * never loses its 14 days.
 */

const W140_LOCALES = ["ar", "fil", "hi", "id", "ms", "pl", "ru", "th", "tr", "uk", "vi"];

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

const ALLOWED_PLACEHOLDERS = ["used", "limit", "remaining", "time"];

// A minimal element/document so the meter and wall can render headlessly.
function mkEl(tag) {
  const attrs = {};
  const el = {
    tagName: String(tag).toUpperCase(),
    id: "",
    type: "",
    className: "",
    textContent: "",
    title: "",
    dataset: {},
    style: {},
    children: [],
    parentNode: null,
    setAttribute(k, v) {
      attrs[k] = String(v);
    },
    getAttribute(k) {
      return Object.prototype.hasOwnProperty.call(attrs, k) ? attrs[k] : null;
    },
    hasAttribute(k) {
      return Object.prototype.hasOwnProperty.call(attrs, k);
    },
    removeAttribute(k) {
      delete attrs[k];
    },
    appendChild(c) {
      this.children.push(c);
      if (c) c.parentNode = this;
      return c;
    },
    removeChild(c) {
      this.children = this.children.filter((x) => x !== c);
      return c;
    },
    addEventListener() {},
    removeEventListener() {},
    dispatchEvent() {
      return true;
    },
    focus() {},
    click() {},
    querySelector() {
      return null;
    },
    querySelectorAll() {
      return [];
    },
    get attributes() {
      return attrs;
    },
  };
  return el;
}

function fakeDoc() {
  const nodes = [];
  const body = mkEl("body");
  return {
    body,
    _nodes: nodes,
    getElementById(id) {
      return nodes.find((n) => n.id === id) || (body.id === id ? body : null);
    },
    createElement(tag) {
      const el = mkEl(tag);
      nodes.push(el);
      return el;
    },
    querySelector() {
      return null;
    },
    querySelectorAll() {
      return [];
    },
    addEventListener() {},
    dispatchEvent() {
      return true;
    },
  };
}

afterEach(() => {
  i18n.clearLocale();
});

describe("W140 — the table is complete, no language left behind", () => {
  it("W140-01: every locale the app ships has a pack — 23 of 23", () => {
    expect(i18n.LOCALES_WITH_TABLE).toEqual([...i18n.LOCALES].sort());
    expect(i18n.LOCALES_WITH_TABLE.length).toBe(i18n.LOCALES.length);
    // Nothing invented: every shipped pack is a real app locale.
    for (const loc of i18n.LOCALES_WITH_TABLE) {
      expect(i18n.LOCALES, `${loc} is not an app locale`).toContain(loc);
    }
    for (const loc of W140_LOCALES) {
      expect(i18n.LOCALES_WITH_TABLE, `${loc} did not ship`).toContain(loc);
    }
  });

  it("W140-02: no key has a single locale gap (no half-translated row)", () => {
    expect(i18n.KEYS.length).toBe(34); // [2026-11-09 W351b] 30→34: verify.* email-verification gate keys (Boss-sanctioned, PR #1414 wave)
    for (const key of i18n.KEYS) {
      expect(i18n.missingLocales(key), `${key} has a gap`).toEqual([]);
      for (const loc of i18n.LOCALES_WITH_TABLE) {
        expect(typeof i18n.STRINGS[key][loc], `${key}/${loc}`).toBe("string");
      }
    }
  });

  it("W140-03: each new pack translated — not English, not Cantonese, not blank", () => {
    for (const loc of W140_LOCALES) {
      for (const key of i18n.KEYS) {
        const native = i18n.t(key, null, loc);
        expect(native, `${loc}/${key} is empty`).toBeTruthy();
        expect(native, `${loc}/${key} is untranslated`).not.toBe(i18n.t(key, null, "en"));
        expect(native, `${loc}/${key} is Cantonese`).not.toBe(i18n.t(key, null, "zh-HK"));
      }
    }
  });

  it("W140-04: the placeholder contract holds in all 23 packs", () => {
    for (const [key, phs] of Object.entries(REQUIRED_PLACEHOLDERS)) {
      for (const loc of i18n.LOCALES_WITH_TABLE) {
        const raw = i18n.STRINGS[key][loc];
        for (const ph of phs) {
          expect(raw, `${key}/${loc} lost {${ph}}`).toContain(`{${ph}}`);
        }
      }
    }
  });

  it("W140-05: no row repeats a placeholder, and none invents one", () => {
    // The W139 defect class: zh-TW shipped "{used}/{used}/{limit}" -> "3/3/5".
    for (const key of i18n.KEYS) {
      for (const loc of i18n.LOCALES_WITH_TABLE) {
        const raw = i18n.STRINGS[key][loc];
        for (const ph of ALLOWED_PLACEHOLDERS) {
          const n = (raw.match(new RegExp(`\\{${ph}\\}`, "g")) || []).length;
          expect(n, `${key}/${loc} repeats {${ph}}`).toBeLessThanOrEqual(1);
        }
        const found = raw.match(/\{(\w+)\}/g) || [];
        for (const token of found) {
          const name = token.slice(1, -1);
          expect(ALLOWED_PLACEHOLDERS, `${key}/${loc} invents ${token}`).toContain(name);
        }
      }
    }
  });

  it("W140-06: no pack invents a price, a tier or a trial length", () => {
    // Bible §2: price lives in the catalogue. §5: this surface is display-only.
    const banned = [
      /\$\s?\d/,
      /\b29\b/,
      /\b290\b/,
      /\b30[-\s]?day/i,
      /30\s*(日|天|dias|días|jours|tage|giorni|dagen|dni|дней|днів|วัน|gün|ngày|dina|hari|दिन)/i,
      /\bteam\b/i,
      /\bmonthly\b/i,
    ];
    for (const key of i18n.KEYS) {
      for (const loc of i18n.LOCALES_WITH_TABLE) {
        const raw = i18n.STRINGS[key][loc];
        for (const re of banned) {
          expect(re.test(raw), `${loc}/${key} smuggles pricing: ${raw}`).toBe(false);
        }
      }
    }
  });

  it("W140-07: referral copy never loses its 14 days (Bible §6)", () => {
    for (const loc of i18n.LOCALES_WITH_TABLE) {
      expect(i18n.STRINGS["wall.option.refer.label"][loc], loc).toContain("14");
    }
  });

  it("W140-08: every locale renders its own pill, with numbers interpolated", () => {
    for (const loc of i18n.LOCALES_WITH_TABLE) {
      i18n.setLocale(loc);
      const pill = ui.formatMeterText({ visible: true, used: 3, limit: 5 });
      expect(pill, `${loc} went blank`).toBeTruthy();
      expect(pill, `${loc} shows a 3`).toContain("3");
      expect(pill, `${loc} shows a 5`).toContain("5");
      expect(pill, `${loc} leaked a placeholder`).not.toMatch(/\{\w+\}/);
      const tip = ui.meterTooltip({ visible: true, used: 3, limit: 5 });
      expect(tip, `${loc} tooltip leaked a placeholder`).not.toMatch(/\{\w+\}/);
    }
  });

  it("W140-09: text direction is never guessed — only ar is RTL", () => {
    expect(i18n.isRTL("ar")).toBe(true);
    expect(i18n.isRTL("ar-EG")).toBe(true);
    expect(i18n.isRTL("AR")).toBe(true);
    for (const loc of i18n.LOCALES_WITH_TABLE) {
      if (loc === "ar") continue;
      expect(i18n.isRTL(loc), `${loc} wrongly RTL`).toBe(false);
    }
    // Garbage in: LTR is the safe default, never a throw.
    expect(i18n.isRTL("")).toBe(false);
    expect(i18n.isRTL(null)).toBe(false);
    expect(i18n.isRTL("xx-yy")).toBe(false);
    expect(i18n.RTL_LOCALES).toEqual(["ar"]);
  });

  it("W140-10: isRTL() with no argument answers for the active locale", () => {
    i18n.setLocale("ar");
    expect(i18n.isRTL()).toBe(true);
    i18n.setLocale("hi");
    expect(i18n.isRTL()).toBe(false);
  });
});

describe("W140 — the surface actually mirrors for Arabic", () => {
  it("W140-11: the meter pill renders dir=rtl for ar and dir=ltr otherwise", () => {
    for (const [loc, expected] of [
      ["ar", "rtl"],
      ["hi", "ltr"],
      ["vi", "ltr"],
      ["en", "ltr"],
    ]) {
      i18n.setLocale(loc);
      const d = fakeDoc();
      const m = ui.applyMeter({ visible: true, used: 3, limit: 5 }, d);
      expect(m.visible, `${loc} pill hidden`).toBe(true);
      const pill = d.getElementById(ui.METER_ID);
      expect(pill, `${loc} pill not rendered`).toBeTruthy();
      expect(pill.getAttribute("dir"), `${loc} pill direction`).toBe(expected);
      // Text still comes from the table, untouched by the direction work.
      expect(pill.textContent, `${loc} pill text`).toBe(i18n.t("meter.pill", { used: 3, limit: 5 }, loc));
    }
  });

  it("W140-12: the wall overlay renders dir=rtl for ar, and never goes silent", () => {
    i18n.setLocale("ar");
    const d = fakeDoc();
    const wall = ui.showWall(null, d);
    // Never silent even with a null payload: three choices, always.
    expect(wall.actions).toEqual(["teach", "trial", "refer"]);
    expect(wall.message).toBeTruthy();
    const overlay = d.getElementById(ui.WALL_ID);
    expect(overlay, "wall not rendered").toBeTruthy();
    expect(overlay.getAttribute("dir")).toBe("rtl");

    i18n.setLocale("en");
    const d2 = fakeDoc();
    ui.showWall(null, d2);
    expect(d2.getElementById(ui.WALL_ID).getAttribute("dir")).toBe("ltr");
  });

  it("W140-13: direction is wired into BOTH surfaces, and stays display-only", () => {
    const meter = readMeterFamily();
    // applyDirection reaches the pill and the wall overlay.
    expect(meter).toContain("function applyDirection(");
    expect((meter.match(/applyDirection\(/g) || []).length).toBeGreaterThanOrEqual(3);
    expect(meter).toContain("applyDirection(el);");
    expect(meter).toContain("applyDirection(overlay);");
    // It only ever touches dir — a direction bug can never move a number.
    // [f2201] applyDirection lives in a split part; extract its REAL body by
    // brace matching so the slice cannot bleed into neighbouring functions.
    const defSrc = METER_FAMILY.map((f) => fs.readFileSync(path.join(METER_FAMILY_DIR, f), "utf8")).find((s) =>
      s.includes("function applyDirection("),
    );
    expect(defSrc, "no split file defines applyDirection").toBeTruthy();
    const startAt = defSrc.indexOf("function applyDirection(");
    const braceAt = defSrc.indexOf("{", startAt);
    expect(braceAt, "applyDirection has no body").toBeGreaterThan(-1);
    let depth = 0;
    let endAt = -1;
    for (let i = braceAt; i < defSrc.length; i += 1) {
      if (defSrc[i] === "{") depth += 1;
      else if (defSrc[i] === "}") {
        depth -= 1;
        if (depth === 0) {
          endAt = i + 1;
          break;
        }
      }
    }
    expect(endAt, "unbalanced applyDirection body").toBeGreaterThan(-1);
    const body = defSrc.slice(startAt, endAt);
    expect(body).toContain('setAttribute("dir"');
    expect(body).not.toMatch(/used|limit|price|\$|trial/i);
  });

  it("W140-14: packs stay a separate frozen table (a bad pack cannot blank the wall)", () => {
    // [f2201] C728 split: the EXTRA_STRINGS literal moved verbatim to
    // pricing-i18n-extra-strings.js. The frozen-literal pin now guards the PART
    // (renamed PRICING_EXTRA_STRINGS); the host keeps a single EXTRA_STRINGS
    // seam assignment. Base rows are still in the host and still win for en/zh-*.
    const PART_SRC = path.join(__dirname, "../../renderer/js/pricing-i18n-extra-strings.js");
    const partSrc = fs.readFileSync(PART_SRC, "utf8");
    expect(partSrc).toContain("const PRICING_EXTRA_STRINGS = Object.freeze({");
    const src = fs.readFileSync(I18N_SRC, "utf8");
    expect(src).toContain("const EXTRA_STRINGS = (function () {");
    for (const loc of ["en", "zh-HK", "zh-TW", "zh-CN"]) {
      expect(src, loc).toContain(`"${loc}"`);
    }
    expect(Object.isFrozen(i18n.STRINGS)).toBe(true);
    expect(Object.isFrozen(i18n.STRINGS["wall.title"])).toBe(true);
  });

  it("W140-15: the new packs are inert without a locale switch (en unchanged)", () => {
    i18n.setLocale("en");
    expect(ui.formatMeterText({ visible: true, used: 3, limit: 5 })).toBe("Today 3/5");
    expect(i18n.t("wall.title", null, "en")).toBe("You've used today's free Deep Tasks");
  });
});
