import { describe, it, expect } from "vitest";
import fs from "fs";
import path from "path";

const ladder = require("../../renderer/js/referral-milestone-ladder.js");
const { MILESTONES } = require("../../account/referral-manager.js");

const SRC = path.join(__dirname, "../../renderer/js/referral-milestone-ladder.js");
const CSS_SRC = path.join(__dirname, "../../renderer/css/referral-milestone-ladder.css");
const INDEX_SRC = path.join(__dirname, "../../renderer/index.html");
const RM_SRC = path.join(__dirname, "../../account/referral-manager.js");
const IPC_SRC = path.join(__dirname, "../../account/entitlement-ipc-handlers.js");

/**
 * W122 — REFERRAL MILESTONE LADDER (renderer, display only).
 *
 * THE DEFECT THIS SUITE PINS
 * --------------------------
 * Bible §6 replaces multi-level referral with a milestone ladder
 * ("3 = +1 month Pro · 10 = +6 months · 20 = lifetime Pro").
 * ReferralManager has always computed it — MILESTONES, claimedMilestones and
 * getNextMilestone() are live, and getStats() has always returned
 * `nextMilestone` — but NOTHING ever read it. In production the strongest
 * retention hook in the referral system ("one friend away from a free month")
 * was invisible, so the design that justifies single-layer referral never got
 * to work.
 *
 * This suite pins that the panel:
 *   - paints rungs it COPIED, never rungs it invented;
 *   - always speaks (unavailable / empty / all-zero / mid-ladder / complete);
 *   - offers copy only when there is a real link (no dead clicks);
 *   - never crashes the app;
 *   - is actually loaded by index.html, and main actually ships the ladder.
 */

/** Minimal DOM double — enough for createElement/getElementById/appendChild. */
function makeDoc() {
  const byId = new Map();

  function makeEl(tag) {
    const el = {
      tagName: String(tag).toUpperCase(),
      className: "",
      style: {},
      attrs: {},
      children: [],
      parentNode: null,
      onclick: null,
      type: "",
      _id: "",
      _text: "",
    };
    Object.defineProperty(el, "id", {
      get: () => el._id,
      set: (v) => {
        el._id = String(v);
        if (el._id) byId.set(el._id, el);
      },
      configurable: true,
    });
    Object.defineProperty(el, "textContent", {
      get: () => el._text,
      set: (v) => {
        el._text = v == null ? "" : String(v);
        el.children.length = 0;
      },
      configurable: true,
    });
    el.setAttribute = (k, v) => {
      el.attrs[k] = String(v);
    };
    el.getAttribute = (k) => (k in el.attrs ? el.attrs[k] : null);
    el.appendChild = (child) => {
      if (!child) return child;
      child.parentNode = el;
      el.children.push(child);
      return child;
    };
    el.removeChild = (child) => {
      const i = el.children.indexOf(child);
      if (i >= 0) el.children.splice(i, 1);
      child.parentNode = null;
      return child;
    };
    return el;
  }

  const body = makeEl("body");
  const host = makeEl("div");
  host.id = "acc-referral-status-host";
  body.appendChild(host);

  const doc = {
    body,
    readyState: "complete",
    createElement: (tag) => makeEl(tag),
    getElementById: (id) => (byId.has(id) ? byId.get(id) : null),
    addEventListener: () => {},
  };
  return { doc, byId, makeEl, host };
}

/** The payload shape main actually returns from entitlement-get-referral. */
function payloadWith(overrides = {}) {
  const stats = Object.assign(
    {
      code: "A7X9",
      link: "https://yoy.ai/r/A7X9",
      totalAwards: 0,
      awardsThisYear: 0,
      yearlyCap: 6,
      capRemaining: 6,
      pendingCount: 0,
      daysEarned: 0,
      referredBy: null,
      welcomeClaimed: false,
      nextMilestone: { count: 1, label: "多 14 日全能力", days: 0, months: 0, bonus: false, remaining: 1 },
      milestones: MILESTONES.map((m) => ({ ...m })),
      claimedMilestones: [],
      blockedCount: 0,
    },
    overrides,
  );
  return { success: true, code: stats.code, baseUrl: "https://yoy.ai/r/", stats };
}

describe("W122 referral milestone ladder — copied, never invented", () => {
  it("paints exactly the rungs main supplied, in main's order", () => {
    const view = ladder.normaliseLadder(payloadWith());
    expect(view.rungs).toHaveLength(MILESTONES.length);
    expect(view.rungs.map((r) => r.count)).toEqual(MILESTONES.map((m) => m.count));
    expect(view.rungs.map((r) => r.label)).toEqual(MILESTONES.map((m) => m.label));
  });

  it("surfaces an arbitrary ladder verbatim (proves no hardcoded 3/10/20)", () => {
    const view = ladder.normaliseLadder(
      payloadWith({
        milestones: [
          { count: 7, label: "七個獎", days: 11, months: 0, bonus: true },
          { count: 42, label: "終極", days: null, months: null, lifetime: true, bonus: true },
        ],
        nextMilestone: { count: 7, label: "七個獎", remaining: 7 },
      }),
    );
    expect(view.rungs.map((r) => r.count)).toEqual([7, 42]);
    expect(view.rungs.map((r) => r.label)).toEqual(["七個獎", "終極"]);
    expect(view.message).toContain("七個獎");
  });

  it("derives rung state from totalAwards + claimedMilestones only", () => {
    const view = ladder.normaliseLadder(
      payloadWith({
        totalAwards: 3,
        claimedMilestones: [1],
        nextMilestone: { count: 10, label: "多 6 個月 Pro", remaining: 7 },
      }),
    );
    const byCount = Object.fromEntries(view.rungs.map((r) => [r.count, r]));
    expect(byCount[1].state).toBe("claimed");
    expect(byCount[3].state).toBe("reached");
    expect(byCount[3].claimed).toBe(false);
    expect(byCount[10].state).toBe("locked");
    expect(byCount[10].remaining).toBe(7);
    expect(byCount[20].remaining).toBe(17);
  });

  it("drops a malformed rung instead of guessing a count", () => {
    const view = ladder.normaliseLadder(
      payloadWith({
        milestones: [{ count: 3, label: "好" }, { label: "冇數字" }, { count: -4, label: "負數" }, null],
      }),
    );
    expect(view.rungs).toHaveLength(1);
    expect(view.rungs[0].count).toBe(3);
  });
});

describe("W122 — NEVER SILENT (Bible §5)", () => {
  const cases = [
    ["null payload", null],
    ["empty object", {}],
    ["explicit unavailable", { success: false, reason: "unavailable", code: "" }],
    ["all-zero stats", { success: true, stats: { totalAwards: 0, milestones: [] } }],
    ["no stats at all", { success: true }],
  ];

  it.each(cases)("%s still speaks", (_label, input) => {
    const view = ladder.normaliseLadder(input);
    expect(typeof view.message).toBe("string");
    expect(view.message.trim().length).toBeGreaterThan(0);
  });

  it("says the true next step when the ladder is mid-flight", () => {
    const view = ladder.normaliseLadder(
      payloadWith({ totalAwards: 2, nextMilestone: { count: 3, label: "多 1 個月 Pro", remaining: 1 } }),
    );
    expect(view.tone).toBe("progress");
    expect(view.message).toContain("1");
    expect(view.message).toContain("多 1 個月 Pro");
  });

  it("celebrates completion when main reports no next milestone", () => {
    const view = ladder.normaliseLadder(payloadWith({ totalAwards: 99, nextMilestone: null }));
    expect(view.tone).toBe("complete");
    expect(view.message.trim().length).toBeGreaterThan(0);
  });
});

describe("W122 — DISPLAY ONLY purity", () => {
  it("every copy string is digit-free (all numbers arrive from the payload)", () => {
    for (const [key, value] of Object.entries(ladder.COPY)) {
      expect(typeof value, key).toBe("string");
      expect(/\d/.test(value), `${key} must not hardcode a number: ${value}`).toBe(false);
    }
  });

  it("carries no price and no milestone-count literal", () => {
    const src = fs.readFileSync(SRC, "utf8");
    expect(src).not.toMatch(/\$\s?29/);
    expect(src).not.toMatch(/\b290\b/);
    expect(src).not.toMatch(/count:\s*(1|3|10|20)\b/);
  });
});

describe("W122 — link + no dead clicks", () => {
  it("builds the invite link from code + baseUrl", () => {
    const view = ladder.normaliseLadder(payloadWith());
    expect(view.link).toBe("https://yoy.ai/r/A7X9");
  });

  it("tolerates a baseUrl with a trailing slash", () => {
    const view = ladder.normaliseLadder({
      success: true,
      code: "B2Y8",
      baseUrl: "https://yoy.ai/r/",
      stats: { milestones: MILESTONES, totalAwards: 0 },
    });
    expect(view.link).toBe("https://yoy.ai/r/B2Y8");
  });

  it("has no link when there is no code — and copies nothing", () => {
    const view = ladder.normaliseLadder({ success: true, code: "", stats: { milestones: MILESTONES } });
    expect(view.link).toBeNull();
  });

  it("a failed clipboard still speaks", async () => {
    const btn = { textContent: "" };
    const res = await ladder.copyLink("https://yoy.ai/r/A7X9", null, btn);
    expect(res.ok).toBe(false);
    expect(btn.textContent).toBe(ladder.COPY.copyFailed);
    expect(btn.textContent.trim().length).toBeGreaterThan(0);
  });
});

describe("W122 — render is idempotent and fail-soft", () => {
  it("renders into the account-screen host", () => {
    const { doc, byId } = makeDoc();
    const root = ladder.renderLadder(doc, payloadWith());
    expect(root).toBeTruthy();
    expect(byId.get(ladder.LADDER_ID)).toBeTruthy();
    expect(byId.get(`${ladder.LADDER_ID}-msg`).textContent.trim().length).toBeGreaterThan(0);
  });

  it("repaint replaces rungs instead of stacking them", () => {
    const { doc, byId } = makeDoc();
    ladder.renderLadder(doc, payloadWith());
    const list = byId.get(`${ladder.LADDER_ID}-rungs`);
    const first = list.children.length;
    expect(first).toBe(MILESTONES.length);

    ladder.renderLadder(doc, payloadWith({ totalAwards: 3 }));
    expect(list.children.length).toBe(first);

    ladder.renderLadder(doc, payloadWith({ milestones: [] }));
    expect(list.children.length).toBe(0);
  });

  it("shows one panel only across repeated renders", () => {
    const { doc, host } = makeDoc();
    ladder.renderLadder(doc, payloadWith());
    ladder.renderLadder(doc, payloadWith());
    const panels = host.children.filter((c) => c.id === ladder.LADDER_ID);
    expect(panels).toHaveLength(1);
  });

  it("renders the copy button only when a link exists", () => {
    const { doc, byId } = makeDoc();
    ladder.renderLadder(doc, payloadWith());
    const withLink = byId.get(`${ladder.LADDER_ID}-link`);
    expect(withLink.children.some((c) => c.className === "yoy-ref-ladder-copy")).toBe(true);

    ladder.renderLadder(doc, { success: true, code: "", stats: { milestones: MILESTONES } });
    const noLink = byId.get(`${ladder.LADDER_ID}-link`);
    expect(noLink.children.some((c) => c.className === "yoy-ref-ladder-copy")).toBe(false);
  });

  it("never throws on a broken document or bad payload", () => {
    expect(ladder.renderLadder(null, payloadWith())).toBeNull();
    const { doc } = makeDoc();
    expect(() => ladder.renderLadder(doc, null)).not.toThrow();
    expect(() => ladder.renderLadder({}, payloadWith())).not.toThrow();
  });

  it("stays quiet when the account screen is absent (boot returns false)", () => {
    expect(ladder.boot()).toBe(false);
  });
});

describe("W122 — the ladder is really wired end to end", () => {
  it("main ships the ladder additively from getStats()", () => {
    const src = fs.readFileSync(RM_SRC, "utf8");
    expect(src).toContain("milestones: MILESTONES.map");
    expect(src).toContain("claimedMilestones");

    // Additive: every pre-existing stat key survives (no consumer can break).
    for (const key of [
      "code",
      "link",
      "totalAwards",
      "awardsThisYear",
      "yearlyCap",
      "capRemaining",
      "pendingCount",
      "daysEarned",
      "referredBy",
      "welcomeClaimed",
      "nextMilestone",
      "blockedCount",
    ]) {
      // Accepts BOTH `key: value` and ES shorthand (`awardsThisYear,`), so the
      // assertion pins "the key is still returned" rather than a code style.
      expect(src).toMatch(new RegExp(`\\b${key}\\s*[:,}]`));
    }

    expect(Array.isArray(MILESTONES)).toBe(true);
    expect(MILESTONES.length).toBeGreaterThanOrEqual(3);
    expect(MILESTONES[MILESTONES.length - 1].lifetime).toBe(true);
  });

  it("the IPC handler forwards stats to the renderer", () => {
    const src = fs.readFileSync(IPC_SRC, "utf8");
    const handler = src.slice(src.indexOf('"entitlement-get-referral"'));
    expect(handler).toContain("getReferralStats");
    expect(handler.slice(0, 900)).toContain("stats");
  });

  it("index.html loads the css and the module, after the bridge-status panel", () => {
    const html = fs.readFileSync(INDEX_SRC, "utf8");
    expect(html).toContain("css/referral-milestone-ladder.css");
    expect(html).toContain("js/referral-milestone-ladder.js");
    expect(html.indexOf("js/referral-milestone-ladder.js")).toBeGreaterThan(
      html.indexOf("js/referral-bridge-status.js"),
    );
  });

  it("the stylesheet styles the panel it renders", () => {
    const css = fs.readFileSync(CSS_SRC, "utf8");
    for (const cls of [".yoy-ref-ladder", ".yoy-ref-ladder-msg", ".yoy-ref-ladder-rung", ".yoy-ref-ladder-copy"]) {
      expect(css).toContain(cls);
    }
  });
});
