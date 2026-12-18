import { describe, it, expect, beforeEach, afterEach } from "vitest";
import fs from "fs";
import path from "path";

const nudge = require("../../renderer/js/entitlement-nudge.js");
const meter = require("../../renderer/js/entitlement-meter.js");

// [hugo debt-c5 2026-11-13] fakeDoc lifted verbatim to helpers/fake-doc.js (this was the 7th drifted copy)
const { fakeDoc } = require("./helpers/fake-doc");

const SRC = path.join(__dirname, "../../renderer/js/entitlement-nudge.js");
const CSS_SRC = path.join(__dirname, "../../renderer/css/entitlement-meter.css");

/**
 * W91 — SELF-PROMOTE PLACEMENTS 2/3/4 (Launch Bible §7).
 *
 * The Bible names FOUR self-promote placements. W88–W90 shipped only #1 (the
 * wall). This suite pins the other three:
 *   2. after a successful task          -> "friends too?"
 *   3. 3 days before the free window ends -> sell the trial
 *   4. right after a referral award      -> celebrate, then ask again
 *
 * It also pins the two invariants that matters commercially:
 *   - the UI invents NO pricing (display only, payloads come from the gate);
 *   - no CTA is a dead click (ids are the wall's own action vocabulary).
 */

const DAY = 24 * 60 * 60 * 1000;
const NOW = Date.UTC(2026, 9, 20, 6, 0, 0);

beforeEach(() => {
  nudge.resetDismissals();
  nudge.setStorage(null);
});

afterEach(() => {
  nudge.resetDismissals();
  nudge.setStorage(null);
});

describe("W91 module surface", () => {
  it("loads and exposes the placement API", () => {
    expect(nudge.NUDGE_ID).toBe("yoy-dt-nudge");
    expect(typeof nudge.selectPlacement).toBe("function");
    expect(typeof nudge.normaliseNudge).toBe("function");
    expect(typeof nudge.applyNudge).toBe("function");
    expect(typeof nudge.dismissNudge).toBe("function");
    expect(typeof nudge.init).toBe("function");
  });

  it("covers exactly the three placements the wall did not already ship", () => {
    expect(nudge.PLACEMENTS).toEqual(["award", "expiry", "success"]);
    expect(nudge.PLACEMENTS).not.toContain("wall");
  });

  it("keeps the Bible's 3-day pre-expiry window", () => {
    expect(nudge.EXPIRY_WINDOW_DAYS).toBe(3);
  });
});

describe("W91 never silent", () => {
  it("renders something for a completely empty payload", () => {
    const n = nudge.normaliseNudge({});
    expect(n.message.length).toBeGreaterThan(0);
    expect(n.cta.label.length).toBeGreaterThan(0);
    expect(nudge.CTA_ACTIONS).toContain(n.cta.id);
  });

  it("renders something for null / garbage", () => {
    for (const bad of [null, undefined, 0, "nope", [], { placement: "bogus" }]) {
      const n = nudge.normaliseNudge(bad);
      expect(n.message.length).toBeGreaterThan(0);
      expect(n.cta.label.length).toBeGreaterThan(0);
    }
  });

  it("prefers payload copy over fallback copy", () => {
    const n = nudge.normaliseNudge({
      placement: "expiry",
      message: "PAYLOAD-MSG",
      cta: { id: "trial", label: "PAYLOAD-CTA", hint: "PAYLOAD-HINT" },
    });
    expect(n.message).toBe("PAYLOAD-MSG");
    expect(n.cta.label).toBe("PAYLOAD-CTA");
    expect(n.cta.hint).toBe("PAYLOAD-HINT");
  });

  it("gives every placement its own fallback line", () => {
    const a = nudge.normaliseNudge({ placement: "award" }).message;
    const b = nudge.normaliseNudge({ placement: "expiry" }).message;
    const c = nudge.normaliseNudge({ placement: "success" }).message;
    expect(new Set([a, b, c]).size).toBe(3);
  });
});

describe("W91 no dead clicks", () => {
  it("only ever emits the wall's own action vocabulary", () => {
    expect(nudge.CTA_ACTIONS).toEqual(meter.WALL_ACTIONS);
  });

  it("maps unknown CTA ids to a real action, per placement", () => {
    expect(nudge.normaliseCtaId("nope", "success")).toBe("refer");
    expect(nudge.normaliseCtaId("nope", "expiry")).toBe("trial");
    expect(nudge.normaliseCtaId("nope", "award")).toBe("refer");
    expect(nudge.normaliseCtaId(undefined, "bogus")).toBe("teach");
  });

  it("keeps valid CTA ids untouched", () => {
    for (const id of nudge.CTA_ACTIONS) {
      expect(nudge.normaliseCtaId(id, "success")).toBe(id);
    }
  });

  it("announces the click and runs the follow-up without throwing", () => {
    let seen = null;
    const res = nudge.dispatchNudgeAction("refer", (action) => {
      seen = action;
    });
    expect(res.action).toBe("refer");
    expect(seen).toBe("refer");
    expect(nudge.dispatchNudgeAction("bogus").action).toBe("teach");
  });
});

describe("W91 placement selection", () => {
  it("shows the post-success nudge after a completed task", () => {
    expect(nudge.selectPlacement({ justCompletedTask: true }, NOW)).toBe("success");
    expect(nudge.selectPlacement({ tasksCompletedToday: 2 }, NOW)).toBe("success");
  });

  it("stays quiet when nothing happened", () => {
    expect(nudge.selectPlacement({}, NOW)).toBeNull();
    expect(nudge.selectPlacement(null, NOW)).toBeNull();
  });

  it("fires the expiry nudge inside the 3-day window", () => {
    expect(nudge.selectPlacement({ freeEndsAt: NOW + 3 * DAY }, NOW)).toBe("expiry");
    expect(nudge.selectPlacement({ freeEndsAt: NOW + 1 * DAY }, NOW)).toBe("expiry");
  });

  it("does not fire the expiry nudge too early", () => {
    expect(nudge.selectPlacement({ freeEndsAt: NOW + 4 * DAY }, NOW)).toBeNull();
  });

  it("does not fire the expiry nudge after the window closed", () => {
    expect(nudge.selectPlacement({ freeEndsAt: NOW - DAY }, NOW)).toBeNull();
  });

  it("accepts trialEndsAt as an alias for the free window end", () => {
    expect(nudge.selectPlacement({ trialEndsAt: NOW + 2 * DAY }, NOW)).toBe("expiry");
  });

  it("celebrates a fresh referral award", () => {
    expect(nudge.selectPlacement({ referralAwardedAt: NOW - 60 * 1000 }, NOW)).toBe("award");
  });

  it("does not celebrate a stale award", () => {
    expect(nudge.selectPlacement({ referralAwardedAt: NOW - 2 * DAY }, NOW)).toBeNull();
  });

  it("respects priority award > expiry > success", () => {
    const all = {
      referralAwardedAt: NOW - 60 * 1000,
      freeEndsAt: NOW + 2 * DAY,
      justCompletedTask: true,
    };
    expect(nudge.selectPlacement(all, NOW)).toBe("award");

    const two = { freeEndsAt: NOW + 2 * DAY, justCompletedTask: true };
    expect(nudge.selectPlacement(two, NOW)).toBe("expiry");

    const last = { justCompletedTask: true };
    expect(nudge.selectPlacement(last, NOW)).toBe("success");
  });
});

describe("W91 dismissal + cooldown", () => {
  it("stops showing a placement once dismissed", () => {
    expect(nudge.selectPlacement({ justCompletedTask: true }, NOW)).toBe("success");
    nudge.markDismissed("success", NOW);
    expect(nudge.selectPlacement({ justCompletedTask: true }, NOW)).toBeNull();
  });

  it("brings the nudge back after the cooldown elapses", () => {
    nudge.markDismissed("success", NOW);
    const later = NOW + nudge.COOLDOWN_HOURS.success * 60 * 60 * 1000 + 1000;
    expect(nudge.selectPlacement({ justCompletedTask: true }, later)).toBe("success");
  });

  it("treats the award celebration as one-shot", () => {
    nudge.markDismissed("award", NOW);
    const muchLater = NOW + 365 * DAY;
    expect(nudge.selectPlacement({ referralAwardedAt: muchLater - 1000 }, muchLater)).toBeNull();
  });

  it("persists dismissal through an injected storage adapter", () => {
    const store = new Map();
    const adapter = {
      getItem: (k) => (store.has(k) ? store.get(k) : null),
      setItem: (k, v) => store.set(k, v),
    };
    expect(nudge.setStorage(adapter)).toBe(true);
    nudge.markDismissed("expiry", NOW);
    expect(store.has("yoy.nudge.expiry")).toBe(true);
    expect(nudge.cooldownOk("expiry", NOW + 1000)).toBe(false);
  });

  it("rejects a junk storage adapter instead of crashing", () => {
    expect(nudge.setStorage(null)).toBe(false);
    expect(nudge.setStorage({})).toBe(false);
  });
});

describe("W91 DOM", () => {
  it("paints a banner with message, CTA and a close button", () => {
    const doc = fakeDoc();
    const n = nudge.applyNudge({ placement: "expiry", message: "HELLO" }, doc);

    expect(n.placement).toBe("expiry");
    const root = doc.getElementById(nudge.NUDGE_ID);
    expect(root).not.toBeNull();
    expect(root.className).toContain("yoy-dt-nudge");
    expect(root.className).toContain("yoy-dt-nudge--expiry");
    expect(root.getAttribute("role")).toBe("status");

    const text = root.children[0];
    expect(text.textContent).toBe("HELLO");

    const actions = root.children[1];
    const cta = actions.children[0];
    expect(cta.getAttribute("data-cta")).toBe("trial");
    expect(actions.children[1].className).toContain("yoy-dt-nudge-close");
  });

  // W152: notices paint into the Account Notice Centre, never document.body.
  function withNoticeCentre(doc) {
    const host = doc.createElement("div");
    host.id = "acc-notice-centre-host";
    doc.body.appendChild(host);
    return host;
  }

  it("repaints in place instead of stacking banners", () => {
    const doc = fakeDoc();
    const host = withNoticeCentre(doc);
    nudge.applyNudge({ placement: "success", message: "ONE" }, doc);
    nudge.applyNudge({ placement: "award", message: "TWO" }, doc);

    const banners = host.children.filter((c) => c.id === nudge.NUDGE_ID);
    expect(banners).toHaveLength(1);
    const root = banners[0];
    expect(root.className).toContain("yoy-dt-nudge--award");
    expect(root.children[0].textContent).toBe("TWO");
    // And never on the page itself.
    expect(doc.body.children.filter((c) => c.id === nudge.NUDGE_ID)).toHaveLength(0);
  });

  it("closing the banner removes it and records the dismissal", () => {
    const doc = fakeDoc();
    const host = withNoticeCentre(doc);
    nudge.applyNudge({ placement: "success" }, doc);
    const res = nudge.dismissNudge("success", doc, NOW);
    expect(res.dismissed).toBe(true);
    expect(doc.getElementById(nudge.NUDGE_ID)).toBeNull();
    expect(host.children).toHaveLength(0);
    expect(nudge.cooldownOk("success", NOW)).toBe(false);
  });

  it("fails soft with no document at all", () => {
    expect(() => nudge.applyNudge({ placement: "success" }, null)).not.toThrow();
    expect(nudge.applyNudge({ placement: "success" }, null)).toBeNull();
    expect(nudge.hideNudge(null)).toBe(false);
  });

  it("is always dismissible unless explicitly forbidden", () => {
    const doc = fakeDoc();
    nudge.applyNudge({ placement: "success" }, doc);
    const actions = doc.getElementById(nudge.NUDGE_ID).children[1];
    expect(actions.children.some((c) => c.className.includes("close"))).toBe(true);

    nudge.applyNudge({ placement: "success", dismissible: false }, doc);
    const hard = doc.getElementById(nudge.NUDGE_ID).children[1];
    expect(hard.children.some((c) => c.className.includes("close"))).toBe(false);
  });
});

describe("W91 reboot safety", () => {
  it("init() without a bridge returns false and does not throw", () => {
    expect(() => nudge.init()).not.toThrow();
    expect(nudge.init()).toBe(false);
  });
});

describe("W91 display only — no invented pricing", () => {
  it("contains no price strings", () => {
    const src = fs.readFileSync(SRC, "utf8");
    expect(src).not.toContain("$29");
    expect(src).not.toContain("$290");
    expect(src).not.toMatch(/\d+\s*\/\s*month/i);
    expect(src).not.toMatch(/stripe/i);
  });

  it("passes numbers through untouched instead of computing quotas", () => {
    const n = nudge.normaliseNudge({ meta: { daysLeft: 2, tasksCompleted: 3 } });
    expect(n.meta.daysLeft).toBe(2);
    expect(n.meta.tasksCompleted).toBe(3);
  });

  it("does not invent a daysLeft when the gate did not send one", () => {
    expect(nudge.normaliseNudge({}).meta.daysLeft).toBeNull();
  });

  it("formats a one-line summary without prices", () => {
    const line = nudge.formatNudgeText({ placement: "expiry", message: "M", cta: { label: "L" } });
    expect(line).toBe("M — L");
    expect(line).not.toContain("$");
  });
});

describe("W91 shipping", () => {
  it("ships banner styles", () => {
    const css = fs.readFileSync(CSS_SRC, "utf8");
    expect(css).toContain(".yoy-dt-nudge");
    expect(css).toContain(".yoy-dt-nudge-cta");
    expect(css).toContain(".yoy-dt-nudge-close");
  });

  // index.html load order ("wall before banner") is owned by W105 — see
  // w105-nudge-wiring.test.js "index.html loads the wall before the banner".
  // This suite re-pinned the same three indexOf assertions (4th hand-copy:
  // W105, W128, W141, here); retired so the wire contract has one owner.
});
