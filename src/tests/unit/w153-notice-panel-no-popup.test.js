/**
 * W153 — THE THREE PANELS THAT STILL POPPED UP OVER THE CHAT.
 *
 * Boss directive 2026-10-21:
 *   "唔應該無啦啦 pop up 出嚟囉，因為你 pop up 嘅地方又遮住咗一個 typing 嘅 feel
 *    又刪完之後又開咁樣，呢個係唔好得"
 *
 * W152 fixed `.yoy-dt-nudge` only. It missed the three `.yoy-dt-panel` surfaces
 * (teach / referral / cap), which were ALSO `position: fixed` with
 * `z-index: 2147483001` AND appended to `document.body` — i.e. after the user
 * pressed "推薦朋友" or "免費教我", a panel appeared pinned over the input box.
 *
 * Two independent guarantees are pinned here, because either one alone is a lie:
 *   1. JS: the panels mount into the Notice Centre host, never document.body.
 *   2. CSS: `.acc-notice-centre-host .yoy-dt-panel` neutralises `position:fixed`.
 * Re-parenting without the CSS override changes nothing — `fixed` is
 * viewport-relative regardless of parent. That was the W152 trap.
 */
import { describe, it, expect, beforeEach } from "vitest";
import { createRequire } from "module";
import fs from "fs";
import path from "path";

const require = createRequire(import.meta.url);
const ROOT = path.resolve(__dirname, "../../..");
const R = (p) => path.join(ROOT, p);

const METER_JS = R("src/renderer/js/entitlement-meter.js");
// [u243 seam-6] the view layer (resolveNoticeHost + 3 panel routes) split out of the meter
const METER_VIEW_JS = R("src/renderer/js/entitlement-meter-view.js");
const NOTICE_CSS = R("src/renderer/css/notice-centre.css");

// The meter talks to the i18n table; a no-op keeps the display path exercised
// without dragging in the whole pricing table.
globalThis.YOY_PRICING_I18N = globalThis.YOY_PRICING_I18N || {
  isRTL: () => false,
  applyDirection: () => {},
  t: () => "",
};

// --- minimal fake DOM -------------------------------------------------------
function makeEl(tag) {
  const attrs = {};
  const el = {
    tagName: tag,
    id: "",
    className: "",
    textContent: "",
    children: [],
    parentNode: null,
    style: {},
    firstChild: null,
    setAttribute(k, v) {
      attrs[k] = String(v);
    },
    getAttribute(k) {
      return Object.prototype.hasOwnProperty.call(attrs, k) ? attrs[k] : null;
    },
    removeAttribute(k) {
      delete attrs[k];
    },
    appendChild(child) {
      if (child && typeof child === "object") {
        child.parentNode = el;
        el.children.push(child);
        el.firstChild = el.children[0] || null;
      }
      return child;
    },
    removeChild(child) {
      const i = el.children.indexOf(child);
      if (i >= 0) el.children.splice(i, 1);
      if (child) child.parentNode = null;
      el.firstChild = el.children[0] || null;
      return child;
    },
    addEventListener() {},
    querySelectorAll() {
      return [];
    },
  };
  return el;
}

function makeDoc(hostIds) {
  const body = makeEl("body");
  const map = {};
  (hostIds || []).forEach((id) => {
    const el = makeEl("div");
    el.id = id;
    map[id] = el;
    body.appendChild(el);
  });
  return {
    body,
    getElementById(id) {
      return map[id] || null;
    },
    createElement(tag) {
      return makeEl(tag);
    },
  };
}

/** A real-shaped cap notice (see normaliseCapNotice). */
const CAP_NOTICE = {
  taskKey: "task-w153",
  endReason: "max_duration",
  at: 1761000000000,
  refunded: false,
  refundable: true,
  message: "呢個 task 跑咗 20 分鐘，已停。",
};

const HOST = "acc-notice-centre-host";

describe("W153 panels never pop up over the chat", () => {
  let meter;

  beforeEach(() => {
    // resolveNoticeHost() prefers global.YOYNoticeCentre.host(); drop any leak
    // so these tests exercise the getElementById fallback deterministically.
    delete globalThis.YOYNoticeCentre;
    delete require.cache[require.resolve(METER_JS)];
    meter = require(METER_JS);
  });

  // ── source guards: the defect cannot come back via a different call site ──
  describe("source guards", () => {
    const src = fs.readFileSync(METER_JS, "utf8") + "\n" + fs.readFileSync(METER_VIEW_JS, "utf8");

    it("never appends a panel to body without the inline tag", () => {
      // The inline fallback is legitimate (a click must never be dead), but an
      // UNTAGGED body append is the exact defect: `position: fixed` would pin
      // it over the chat input. The tag must come first, every time.
      expect(src).not.toContain("document.body.appendChild(box)");

      const parts = src.split("d.body.appendChild(box)");
      const appends = parts.length - 1;
      expect(appends).toBe(4); // teach + referral + cap

      for (let i = 0; i < appends; i++) {
        const before = parts[i];
        expect(before).toContain("yoy-dt-panel--inline");
      }
    });

    it("routes all three panels through resolveNoticeHost", () => {
      const mounts = src.match(/__noticeHost\.appendChild\(box\)/g) || [];
      expect(mounts.length).toBe(4); // teach + referral + cap
    });

    it("defines resolveNoticeHost and never falls back to body", () => {
      expect(src).toContain("function resolveNoticeHost(d)");
      // Extract the TRUE function body by brace counting. The previous
      // `indexOf("\n  }")` indent heuristic silently assumed 2-space nesting;
      // after the PR #1362 entitlement-meter re-layout that marker no longer
      // terminates this function, so the slice ran ~263 lines past the real
      // 10-line body and red-flagged legitimate `d.body` use in LATER helpers
      // (e.g. the wall scrim this suite's own scope-control guard requires to
      // STAY on body). Brace counting measures exactly resolveNoticeHost —
      // the no-.body invariant itself is unchanged and now actually tested.
      const start = src.indexOf("function resolveNoticeHost(d)");
      let depth = 0;
      let end = -1;
      for (let i = src.indexOf("{", start); i < src.length; i++) {
        if (src[i] === "{") depth += 1;
        else if (src[i] === "}") {
          depth -= 1;
          if (depth === 0) {
            end = i;
            break;
          }
        }
      }
      expect(end).toBeGreaterThan(start); // sanity: closing brace found
      const body = src.slice(start, end + 1);
      expect(body).not.toMatch(/\.body\b/); // no document.body fallback at all
      expect(body).toContain("acc-notice-centre-host");
    });

    it("keeps the wall scrim and meter pill on body (modal + persistent pill)", () => {
      // Scope control: Boss asked about popups over chat, not about the wall
      // modal or the always-on "today N/5" pill. Those must stay.
      expect(src).toContain("d.body.appendChild(overlay)");
      expect(src).toContain("d.body.appendChild(el)");
    });
  });

  // ── behaviour: with a host, the panel lands in the Notice Centre ──────────
  describe("with a Notice Centre host mounted", () => {
    it("cap panel mounts into the host, not the body", () => {
      const d = makeDoc([HOST]);
      const host = d.getElementById(HOST);
      const out = meter.showCapPanel(CAP_NOTICE, d);

      expect(out.shown).toBe(true);
      expect(host.children.length).toBe(1);
      expect(d.body.children).toContain(host);
      // The panel itself must not be a direct child of body.
      const bodyPanels = d.body.children.filter((c) => c.className && String(c.className).indexOf("yoy-dt-panel") >= 0);
      expect(bodyPanels.length).toBe(0);
    });

    it("teach panel mounts into the host, not the body", () => {
      const d = makeDoc([HOST]);
      const host = d.getElementById(HOST);
      const out = meter.showTeachPanel({}, d);

      expect(out.shown).toBe(true);
      expect(host.children.length).toBe(1);
    });

    it("referral panel mounts into the host, not the body", () => {
      const d = makeDoc([HOST]);
      const host = d.getElementById(HOST);
      const out = meter.showReferralPanel({}, d);

      expect(out.shown).toBe(true);
      expect(host.children.length).toBe(1);
    });
  });

  // ── no host: still paint, but tagged inline so CSS cannot pin it over chat ─
  describe("with no Notice Centre host mounted", () => {
    const inlinePanels = (d) =>
      d.body.children.filter((c) => {
        const cls = String((c && c.className) || "");
        return cls.includes("yoy-dt-panel") && cls.includes("yoy-dt-panel--inline");
      });

    it("cap panel still paints (no dead click) but is tagged inline", () => {
      const d = makeDoc([]);
      const out = meter.showCapPanel(CAP_NOTICE, d);

      // Bible §5: a dead click on the revenue path reads as a broken app.
      expect(out.shown).toBe(true);
      expect(inlinePanels(d).length).toBe(1);
    });

    it("teach panel still paints but is tagged inline", () => {
      const d = makeDoc([]);
      const out = meter.showTeachPanel({}, d);

      expect(out.shown).toBe(true);
      expect(inlinePanels(d).length).toBe(1);
    });

    it("referral panel still paints but is tagged inline", () => {
      const d = makeDoc([]);
      const out = meter.showReferralPanel({}, d);

      expect(out.shown).toBe(true);
      expect(inlinePanels(d).length).toBe(1);
    });

    it("never throws when there is no document at all", () => {
      expect(() => meter.showCapPanel(CAP_NOTICE, null)).not.toThrow();
      expect(meter.showCapPanel(CAP_NOTICE, null).shown).toBe(false);
    });
  });

  // ── CSS: re-parenting alone is worthless without this override ───────────
  describe("notice-centre.css neutralises the fixed positioning", () => {
    const css = fs.readFileSync(NOTICE_CSS, "utf8");

    it("declares an override scoped to the Notice Centre host", () => {
      expect(css).toContain(".acc-notice-centre-host .yoy-dt-panel");
    });

    it("the override actually sets position: static", () => {
      const start = css.indexOf(".acc-notice-centre-host .yoy-dt-panel");
      expect(start).toBeGreaterThan(-1);
      const block = css.slice(start, css.indexOf("}", start) + 1);
      expect(block).toMatch(/position:\s*static/);
      // A leftover high z-index would still stack over the chat chrome.
      expect(block).toMatch(/z-index:\s*auto/);
    });

    it("keeps the existing nudge override (W152 must not be undone)", () => {
      expect(css).toContain(".acc-notice-centre-host .yoy-dt-nudge");
    });

    it("neutralises the inline fallback tag too (tag without CSS is decoration)", () => {
      const start = css.indexOf(".yoy-dt-panel--inline");
      expect(start).toBeGreaterThan(-1);
      const block = css.slice(start, css.indexOf("}", start) + 1);
      expect(block).toMatch(/position:\s*static/);
      expect(block).toMatch(/z-index:\s*auto/);
    });

    it("neutralises the signup-offer card too (W153b — same trap, third surface)", () => {
      const start = css.indexOf(".acc-notice-centre-host .yoy-signup-offer");
      expect(start).toBeGreaterThan(-1);
      const block = css.slice(start, css.indexOf("}", start) + 1);
      expect(block).toMatch(/position:\s*static/);
      expect(block).toMatch(/z-index:\s*auto/);
    });

    it("keeps the base .yoy-signup-offer rule fixed for non-host use", () => {
      const base = fs.readFileSync(R("src/renderer/css/signup-offer.css"), "utf8");
      expect(base).toMatch(/\.yoy-signup-offer\s*\{[^}]*position:\s*fixed/);
    });

    it("still leaves the base .yoy-dt-panel rule intact for non-host use", () => {
      const base = fs.readFileSync(R("src/renderer/css/entitlement-meter.css"), "utf8");
      expect(base).toContain(".yoy-dt-panel {");
      expect(base).toMatch(/\.yoy-dt-panel\s*\{[^}]*position:\s*fixed/);
    });
  });
});
