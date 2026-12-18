import { describe, it, expect, beforeEach, afterEach } from "vitest";
import fs from "fs";
import path from "path";

const panel = require("../../renderer/js/referral-bridge-status.js");

const SRC = path.join(__dirname, "../../renderer/js/referral-bridge-status.js");
const CSS_SRC = path.join(__dirname, "../../renderer/css/referral-bridge-status.css");
const INDEX_SRC = path.join(__dirname, "../../renderer/index.html");
const PRELOAD_SRC = path.join(__dirname, "../../preload.js");

/**
 * W112 — REFERRAL BRIDGE STATUS PANEL (renderer, display only).
 *
 * THE DEFECT THIS SUITE PINS
 * --------------------------
 * W109 registered `referral-bridge-status` / `-drain` / `-apply-award` and then
 * nothing called them. In production the answer to "did my friend's referral
 * actually pay me?" was invisible: a QUEUED award (cloud key absent) looked
 * exactly like a LOST award. Bible §6 promises both sides get paid; §5 forbids
 * silence. This suite pins that the panel:
 *   - shows real counters, never invented ones;
 *   - always speaks (empty / all-zero / unavailable included);
 *   - offers a retry only when something is genuinely stuck;
 *   - never crashes the app;
 *   - is actually loaded by index.html and actually wired in preload.
 */

// DOM double: single owner is src/tests/helpers/dom-double.js (this copy was
// byte-identical to the one in w1110-referral-bridge-status-dead-click.test.js).
const { makeDoc } = require("../helpers/dom-double.js");

const FULL = {
  success: true,
  status: {
    reported: 3,
    applied: 2,
    queued: 1,
    cloudEnabled: true,
    yearlyCap: 6,
    bonusDays: 14,
    todo: null,
  },
  last: { ok: true, queued: true, reason: "queued", message: "獎賞已記錄，等連線後自動發放。" },
};

describe("W112 referral bridge status — normaliser", () => {
  it("mirrors the real counters from the main process", () => {
    const view = panel.normaliseBridgeStatus(FULL);
    expect(view.available).toBe(true);
    expect(view.status.reported).toBe(3);
    expect(view.status.applied).toBe(2);
    expect(view.status.queued).toBe(1);
    expect(view.total).toBe(6);
  });

  it("speaks main's own words first", () => {
    const view = panel.normaliseBridgeStatus(FULL);
    expect(view.message).toBe("獎賞已記錄，等連線後自動發放。");
    expect(view.message.length).toBeGreaterThan(0);
  });

  it("a queued award is visible and retryable (never silent)", () => {
    const view = panel.normaliseBridgeStatus(FULL);
    expect(view.status.queued).toBe(1);
    expect(view.canRetry).toBe(true);
    expect(view.message).not.toBe("");
  });

  it("all-zero payload still says something", () => {
    const view = panel.normaliseBridgeStatus({
      success: true,
      status: { reported: 0, applied: 0, queued: 0, cloudEnabled: true },
      last: null,
    });
    expect(view.total).toBe(0);
    expect(view.message).toBe(panel.COPY.empty);
    expect(view.canRetry).toBe(false);
  });

  it("an unavailable bridge degrades honestly, with no fake zeroes", () => {
    const view = panel.normaliseBridgeStatus({ success: false, status: null, last: null });
    expect(view.available).toBe(false);
    expect(view.message).toBe(panel.COPY.unavailable);
  });

  it("null / undefined / junk payloads never throw and never go mute", () => {
    for (const junk of [null, undefined, 0, "x", [], {}, { success: true }]) {
      const view = panel.normaliseBridgeStatus(junk);
      expect(typeof view.message).toBe("string");
      expect(view.message.length).toBeGreaterThan(0);
    }
  });

  it("mirrors cap and bonus days, never inventing them", () => {
    expect(panel.normaliseBridgeStatus(FULL).status.yearlyCap).toBe(6);
    expect(panel.normaliseBridgeStatus(FULL).status.bonusDays).toBe(14);

    const missing = panel.normaliseBridgeStatus({ success: true, status: { queued: 1 } });
    expect(missing.status.yearlyCap).toBeNull();
    expect(missing.status.bonusDays).toBeNull();
  });

  it("coerces hostile counter values to safe integers", () => {
    const view = panel.normaliseBridgeStatus({
      success: true,
      status: { reported: -5, applied: "abc", queued: 2.7 },
    });
    expect(view.status.reported).toBe(0);
    expect(view.status.applied).toBe(0);
    expect(view.status.queued).toBe(2);
  });

  it("reports cloud state as a spoken line", () => {
    expect(panel.normaliseBridgeStatus(FULL).cloudLine).toBe(panel.COPY.cloudOn);
    const off = panel.normaliseBridgeStatus({ success: true, status: { cloudEnabled: false } });
    expect(off.cloudLine).toBe(panel.COPY.cloudOff);
    expect(off.cloudEnabled).toBe(false);
  });
});

describe("W112 referral bridge status — display-only doctrine", () => {
  it("UI copy carries no digits at all", () => {
    expect(/[0-9]/.test(JSON.stringify(panel.COPY))).toBe(false);
  });

  it("the module hard-codes no price literals", () => {
    const src = fs.readFileSync(SRC, "utf8");
    expect(/\$29\b/.test(src)).toBe(false);
    expect(/\$290\b/.test(src)).toBe(false);
    expect(/2900/.test(src)).toBe(false);
    expect(/29000/.test(src)).toBe(false);
  });
});

describe("W112 referral bridge status — renderer", () => {
  it("renders into the account-screen host when present", () => {
    const doc = makeDoc();
    const host = doc.createElement("div");
    host.id = panel.HOST_ID;
    doc.body.appendChild(host);

    const root = panel.renderBridgeStatus(doc, FULL);
    expect(root).toBeTruthy();
    expect(root.parentNode).toBe(host);
    expect(doc.getElementById(panel.PANEL_ID)).toBe(root);
  });

  it("renders nothing when the host is absent — never document.body (W152)", () => {
    // W152 (Boss directive): a body-level notice is a fixed-position popup that
    // covers the chat input. The old expectation here WAS the bug.
    const doc = makeDoc();
    const root = panel.renderBridgeStatus(doc, FULL);
    // The module still builds the element, it just refuses to attach it
    // anywhere — so assert detachment, not null.
    expect(root.parentNode).toBe(null);
    expect(doc.body.children.filter((c) => c.id === panel.PANEL_ID).length).toBe(0);
  });

  it("shows the counter values and the spoken message", () => {
    const doc = makeDoc();
    panel.renderBridgeStatus(doc, FULL);

    expect(doc.getElementById("yoy-ref-msg").textContent).toBe(FULL.last.message);
    expect(doc.getElementById("yoy-ref-count-reported").textContent).toContain("3");
    expect(doc.getElementById("yoy-ref-count-applied").textContent).toContain("2");
    expect(doc.getElementById("yoy-ref-count-queued").textContent).toContain("1");
  });

  it("is idempotent — repeated renders reuse one panel", () => {
    const doc = makeDoc();
    const host = doc.createElement("div");
    host.id = panel.HOST_ID;
    doc.body.appendChild(host);

    const a = panel.renderBridgeStatus(doc, FULL);
    const b = panel.renderBridgeStatus(doc, FULL);
    expect(a).toBe(b);
    expect(a.parentNode).toBe(host);
    expect(host.children.filter((c) => c.id === panel.PANEL_ID).length).toBe(1);
  });

  it("offers retry only when an award is queued", () => {
    const queuedDoc = makeDoc();
    panel.renderBridgeStatus(queuedDoc, FULL);
    expect(queuedDoc.getElementById("yoy-ref-retry").style.display).toBe("");

    const cleanDoc = makeDoc();
    panel.renderBridgeStatus(cleanDoc, {
      success: true,
      status: { reported: 1, applied: 1, queued: 0, cloudEnabled: true },
    });
    expect(cleanDoc.getElementById("yoy-ref-retry").style.display).toBe("none");
  });

  it("retry click invokes the supplied handler instead of a dead click", () => {
    const doc = makeDoc();
    let hit = 0;
    panel.renderBridgeStatus(doc, FULL, { onRetry: () => (hit += 1) });
    doc.getElementById("yoy-ref-retry").onclick();
    expect(hit).toBe(1);
  });

  it("an unavailable payload renders no counters", () => {
    const doc = makeDoc();
    panel.renderBridgeStatus(doc, { success: false });
    expect(doc.getElementById(panel.PANEL_ID).getAttribute("data-state")).toBe("unavailable");
    expect(doc.getElementById("yoy-ref-counters")).toBeNull();
  });

  it("fails soft on a broken document", () => {
    const hostile = {
      getElementById: () => null,
      createElement: () => {
        throw new Error("boom");
      },
    };
    expect(() => panel.renderBridgeStatus(hostile, FULL)).not.toThrow();
    expect(panel.renderBridgeStatus(hostile, FULL)).toBeNull();
    expect(panel.renderBridgeStatus(null, FULL)).toBeNull();
  });
});

describe("W112 referral bridge status — live wiring", () => {
  beforeEach(() => {
    delete globalThis.YOY;
  });
  afterEach(() => {
    delete globalThis.YOY;
  });

  it("refresh pulls through the preload bridge", async () => {
    globalThis.YOY = {
      getReferralBridgeStatus: async () => FULL,
    };
    const doc = makeDoc();
    const view = await panel.refresh(doc);
    expect(view.available).toBe(true);
    expect(doc.getElementById("yoy-ref-msg").textContent).toBe(FULL.last.message);
  });

  it("refresh degrades when the preload bridge is missing", async () => {
    const doc = makeDoc();
    const view = await panel.refresh(doc);
    expect(view.available).toBe(false);
    expect(doc.getElementById("yoy-ref-msg").textContent).toBe(panel.COPY.unavailable);
  });

  it("retry drains the outbox then re-reads", async () => {
    let drained = 0;
    globalThis.YOY = {
      getReferralBridgeStatus: async () => ({ ...FULL, status: { ...FULL.status, queued: drained === 0 ? 1 : 0 } }),
      drainReferralBridge: async () => {
        drained += 1;
        return { success: true, drain: { drained: 1, remaining: 0 } };
      },
    };
    const doc = makeDoc();
    panel.renderBridgeStatus(doc, FULL);
    const res = await panel.retry(doc);
    expect(drained).toBe(1);
    expect(res.ok).toBe(true);
    expect(res.drained).toBe(1);
  });

  it("retry without a bridge resolves safely instead of throwing", async () => {
    const res = await panel.retry(makeDoc());
    expect(res.ok).toBe(false);
    expect(res.drained).toBe(0);
  });
});

describe("W112 referral bridge status — real wiring present", () => {
  it("index.html loads the panel and provides the account host", () => {
    const html = fs.readFileSync(INDEX_SRC, "utf8");
    expect(html).toContain("js/referral-bridge-status.js");
    expect(html).toContain("css/referral-bridge-status.css");
    expect(html).toContain(`id="${panel.HOST_ID}"`);
  });

  it("preload exposes the status and drain channels W109 registered", () => {
    const preload = fs.readFileSync(PRELOAD_SRC, "utf8");
    expect(preload).toContain("getReferralBridgeStatus");
    expect(preload).toContain('"referral-bridge-status"');
    expect(preload).toContain("drainReferralBridge");
    expect(preload).toContain('"referral-bridge-drain"');
  });

  it("the stylesheet ships", () => {
    expect(fs.existsSync(CSS_SRC)).toBe(true);
    expect(fs.readFileSync(CSS_SRC, "utf8").length).toBeGreaterThan(100);
  });
});
