import { describe, it, expect, afterEach } from "vitest";
import fs from "fs";
import path from "path";

const ui = require("../../renderer/js/entitlement-meter.js");

const UI_SRC = path.join(__dirname, "../../renderer/js/entitlement-meter.js");
// [f2201] u301 split entitlement-meter.js into host + parts. Pin the WHOLE
// family so a revert that relocates the call site still trips this guard.
const METER_FAMILY_DIR = path.dirname(UI_SRC);
const METER_FAMILY = fs
  .readdirSync(METER_FAMILY_DIR)
  .filter((f) => /^entitlement-meter.*\.js$/.test(f))
  .sort();
const readMeterFamily = () =>
  METER_FAMILY.map((f) => fs.readFileSync(path.join(METER_FAMILY_DIR, f), "utf8")).join("\n");
const CSS_SRC = path.join(__dirname, "../../renderer/css/entitlement-meter.css");
const PRELOAD_SRC = path.join(__dirname, "../../preload.js");

/**
 * W90 — WALL CHOICES (a) teach and (c) refer must be REAL (Launch Bible §5).
 *
 * W88 shipped the wall, W89 made choice (b) the trial real. But (a) fired an
 * event with no listener and (c) called bridge.copyToClipboard() — an API the
 * preload does not expose (it exposes setClipboard). Both therefore closed the
 * wall and showed the user NOTHING: the "silent product" the Bible forbids.
 *
 * This suite pins: every choice paints something visible, copy uses the real
 * clipboard API, and the UI still invents no pricing.
 */

function fakeDoc() {
  const byId = new Map();
  const doc = {
    _byId: byId,
    body: null,
    getElementById: (id) => byId.get(id) || null,
    createElement(tag) {
      const el = {
        tagName: String(tag).toUpperCase(),
        id: "",
        className: "",
        textContent: "",
        value: "",
        title: "",
        readOnly: false,
        type: "",
        children: [],
        dataset: {},
        attrs: {},
        parentNode: null,
        _on: {},
        setAttribute(k, v) {
          el.attrs[k] = v;
        },
        addEventListener(ev, fn) {
          if (!el._on[ev]) el._on[ev] = [];
          el._on[ev].push(fn);
        },
        click() {
          (el._on.click || []).forEach((f) => f({ target: el }));
        },
        appendChild(child) {
          el.children.push(child);
          child.parentNode = el;
          if (child.id) byId.set(child.id, child);
          return child;
        },
        removeChild(child) {
          const i = el.children.indexOf(child);
          if (i >= 0) el.children.splice(i, 1);
          child.parentNode = null;
          if (child.id) byId.delete(child.id);
          return child;
        },
      };
      return el;
    },
    dispatchEvent() {
      return true;
    },
  };
  doc.body = doc.createElement("body");
  return doc;
}

const flush = () => new Promise((r) => setTimeout(r, 0));
const byClass = (root, cls) => (root.children || []).filter((c) => String(c.className).indexOf(cls) !== -1);

afterEach(() => {
  delete globalThis.YOY;
});

describe("W90 choice (a) — teach the manual (never a dead click)", () => {
  it("opens a real panel even when the gate supplies no steps", () => {
    const doc = fakeDoc();
    const r = ui.showTeachPanel({}, doc);
    expect(r.shown).toBe(true);
    expect(r.steps).toBe(0);
    const panel = doc.getElementById(ui.TEACH_ID);
    expect(panel).toBeTruthy();
    // It must still promise something concrete: a free chat walkthrough.
    const text = panel.children.map((c) => c.textContent).join(" ");
    expect(text).toContain("免費");
  });

  it("renders the gate's steps in the order the gate gave them", () => {
    const doc = fakeDoc();
    const steps = ["開 Finder", "去 Applications folder", "搵到個 app 之後拉去垃圾桶"];
    const r = ui.showTeachPanel({ steps }, doc);
    expect(r.steps).toBe(3);
    const panel = doc.getElementById(ui.TEACH_ID);
    const ol = byClass(panel, "yoy-dt-teach-steps")[0];
    expect(ol.children.map((li) => li.textContent)).toEqual(steps);
  });

  it("drops blank steps instead of drawing empty rows", () => {
    const r = ui.showTeachPanel({ steps: ["", "   ", "做嘢"] }, fakeDoc());
    expect(r.steps).toBe(1);
  });

  it("'繼續教我' asks the agent in chat, which is always free", () => {
    const sent = [];
    globalThis.YOY = { sendMessage: (p) => sent.push(p) };
    const doc = fakeDoc();
    ui.showTeachPanel({}, doc);
    const btn = byClass(doc.getElementById(ui.TEACH_ID), "yoy-dt-teach-continue")[0];
    expect(btn).toBeTruthy();
    btn.click();
    expect(sent.length).toBe(1);
    expect(sent[0].message).toContain("手動");
    expect(sent[0].message).not.toContain("$");
  });

  it("stays a no-op rather than throwing when no bridge exists", () => {
    const doc = fakeDoc();
    ui.showTeachPanel({}, doc);
    const btn = byClass(doc.getElementById(ui.TEACH_ID), "yoy-dt-teach-continue")[0];
    expect(() => btn.click()).not.toThrow();
  });

  it("closes cleanly when the user dismisses it", () => {
    const doc = fakeDoc();
    ui.showTeachPanel({}, doc);
    byClass(doc.getElementById(ui.TEACH_ID), "yoy-dt-panel-close")[0].click();
    expect(doc.getElementById(ui.TEACH_ID)).toBeFalsy();
  });
});

describe("W90 choice (c) — refer a friend (never a dead click)", () => {
  it("paints a pending panel even with no code yet", () => {
    const doc = fakeDoc();
    const r = ui.showReferralPanel({}, doc);
    expect(r.shown).toBe(true);
    expect(r.code).toBe("");
    const panel = doc.getElementById(ui.REFER_ID);
    expect(panel).toBeTruthy();
    expect(byClass(panel, "yoy-dt-refer-pending").length).toBe(1);
  });

  it("shows the real code plus the two-sided 14-day rule", () => {
    const doc = fakeDoc();
    const r = ui.showReferralPanel({ code: " abc123 " }, doc);
    expect(r.code).toBe("ABC123");
    const panel = doc.getElementById(ui.REFER_ID);
    const ta = byClass(panel, "yoy-dt-refer-text")[0];
    expect(ta.value).toContain("ABC123");
    expect(ta.value).toContain("14");
    expect(ta.value).toContain("雙方");
  });

  it("award copy fires only on the friend's FIRST deep task", () => {
    expect(ui.normaliseReferral({}).note).toContain("第一個 Deep Task");
  });

  it("copies through setClipboard — the API preload actually exposes", async () => {
    const copied = [];
    globalThis.YOY = {
      setClipboard: (t) => {
        copied.push(t);
        return Promise.resolve(true);
      },
    };
    const doc = fakeDoc();
    ui.showReferralPanel({ code: "XYZ9" }, doc);
    const btn = byClass(doc.getElementById(ui.REFER_ID), "yoy-dt-refer-copy")[0];
    btn.click();
    await flush();
    expect(copied.length).toBe(1);
    expect(copied[0]).toContain("XYZ9");
    expect(btn.textContent).toBe("已複製 ✓");
  });

  it("still works on builds that only expose copyToClipboard", async () => {
    globalThis.YOY = { copyToClipboard: () => Promise.resolve(true) };
    await expect(ui.copyText("hello")).resolves.toBe(true);
  });

  it("reports false instead of throwing when there is no clipboard API", async () => {
    globalThis.YOY = {};
    await expect(ui.copyText("hello")).resolves.toBe(false);
    delete globalThis.YOY;
    await expect(ui.copyText("hello")).resolves.toBe(false);
  });

  it("shows the yearly cap from the gate and never invents one", () => {
    const doc = fakeDoc();
    ui.showReferralPanel({ code: "A1", cap: 6, used: 2 }, doc);
    const cap = byClass(doc.getElementById(ui.REFER_ID), "yoy-dt-refer-cap")[0];
    expect(cap).toBeTruthy();
    expect(cap.textContent).toContain("4");
    expect(cap.textContent).toContain("6");
    // No cap supplied -> no invented number on screen.
    expect(ui.normaliseReferral({ code: "A1" }).remaining).toBeNull();
  });
});

describe("W90 wall routing — every choice does something visible", () => {
  it("choice (a) opens the teach panel and closes the wall", () => {
    const doc = fakeDoc();
    ui.showWall({}, doc);
    expect(doc.getElementById(ui.WALL_ID)).toBeTruthy();
    const r = ui.dispatchWallAction("teach", doc);
    expect(r.action).toBe("teach");
    expect(r.panel.shown).toBe(true);
    expect(doc.getElementById(ui.TEACH_ID)).toBeTruthy();
    expect(doc.getElementById(ui.WALL_ID)).toBeFalsy();
  });

  it("choice (c) opens the referral panel", () => {
    const doc = fakeDoc();
    ui.showWall({}, doc);
    const r = ui.dispatchWallAction("refer", doc);
    expect(r.action).toBe("refer");
    expect(r.panel.shown).toBe(true);
    expect(doc.getElementById(ui.REFER_ID)).toBeTruthy();
  });

  it("an unknown id falls back to teach rather than a dead click", () => {
    const doc = fakeDoc();
    const r = ui.dispatchWallAction("bogus-choice", doc);
    expect(r.action).toBe("teach");
    expect(r.panel.shown).toBe(true);
  });

  it("the wall notice carries an optional teach plan", () => {
    const withPlan = ui.normaliseWallNotice({ teachPlan: { steps: ["a", "b"] } });
    expect(withPlan.teachPlan.steps).toEqual(["a", "b"]);
    const bare = ui.normaliseWallNotice({});
    expect(Array.isArray(bare.teachPlan.steps)).toBe(true);
    expect(bare.teachPlan.steps.length).toBe(0);
  });

  it("still returns all three choices alongside the plan", () => {
    const w = ui.normaliseWallNotice({ teachPlan: { steps: ["a"] } });
    expect(w.actions).toEqual(["teach", "trial", "refer"]);
  });
});

describe("W90 wiring contract", () => {
  it("preload exposes setClipboard, not copyToClipboard", () => {
    const src = fs.readFileSync(PRELOAD_SRC, "utf8");
    expect(src).toContain("setClipboard");
    // The bug W90 fixed: the UI called an API that does not exist.
    expect(src).not.toMatch(/^\s*copyToClipboard:/m);
  });

  it("the meter UI itself prefers setClipboard", () => {
    const src = readMeterFamily();
    const setAt = src.indexOf('typeof b.setClipboard === "function"');
    const oldAt = src.indexOf('typeof b.copyToClipboard === "function"');
    expect(setAt).toBeGreaterThan(-1);
    expect(setAt).toBeLessThan(oldAt);
  });

  it("ships styles for both new panels", () => {
    const css = fs.readFileSync(CSS_SRC, "utf8");
    expect(css).toContain(".yoy-dt-panel");
    expect(css).toContain(".yoy-dt-teach");
    expect(css).toContain(".yoy-dt-refer-text");
  });

  it("invents no prices of its own (display only)", () => {
    const src = readMeterFamily();
    expect(src).not.toContain("$29");
    expect(src).not.toContain("$290");
    expect(src).not.toMatch(/29\s*\/\s*month/i);
  });
});
