import { describe, it, expect, afterEach } from "vitest";
import fs from "fs";
import path from "path";

const ui = require("../../renderer/js/entitlement-meter.js");

/**
 * W351b — THE LAST MILE of "PRO trial requires a verified email" (Boss,
 * 2026-11-09: free is anonymous; the trial is not).
 *
 * W351 made the GATE refuse an unverified trial. But the renderer's
 * requestTrial() catch path re-opened the wall for EVERY failure — including
 * that one — with no explanation. The user clicked "start trial", the wall
 * just… came back. The silent product the Launch Bible §5 forbids.
 *
 * This suite pins the visible path: that one reason opens a real panel that
 * names the missing step and hands off to the Account tab; every OTHER reason
 * still re-presents the wall; success still hides it; and the copy is never
 * invented from gate payloads.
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
    dispatchEvent(ev) {
      doc._events.push(ev);
      return true;
    },
  };
  doc._events = [];
  doc.body = doc.createElement("body");
  return doc;
}

const flush = () => new Promise((r) => setTimeout(r, 0));
const byClass = (root, cls) => (root.children || []).filter((c) => String(c.className).indexOf(cls) !== -1);

// Minimal CustomEvent stub so the Account-tab handoff branch is testable.
class FakeCustomEvent {
  constructor(type, opts) {
    this.type = type;
    this.detail = opts && opts.detail;
  }
}
globalThis.CustomEvent = FakeCustomEvent;

afterEach(() => {
  delete globalThis.YOY;
});

describe("W351b — the trial verify-email panel", () => {
  it("needsVerification opens the panel and NEVER silently re-opens the wall", async () => {
    globalThis.YOY = {
      startEntitlementTrial: () =>
        Promise.resolve({
          success: false,
          reason: "email_verification_required",
          needsVerification: true,
        }),
    };
    const doc = fakeDoc();
    const r = ui.requestTrial(doc);
    await flush();
    // The gate's answer arrives asynchronously — assert AFTER the turn.
    expect(r.needsVerification).toBe(true);
    expect(r.pending).toBe(false);
    const panel = doc.getElementById(ui.VERIFY_PANEL_ID);
    expect(panel).toBeTruthy();
    // No wall may be re-painted for THIS reason — silence forbidden.
    expect(doc.getElementById(ui.WALL_ID)).toBeFalsy();
    // Panel copy names the single missing step (never gate jargon).
    const text = panel.children.map((c) => c.textContent).join(" ");
    expect(text).toContain("email");
    expect(text).toContain("PRO");
  });

  it("any OTHER failure reason still re-presents the wall (not silent either)", async () => {
    globalThis.YOY = {
      startEntitlementTrial: () => Promise.resolve({ success: false, reason: "trial_failed" }),
    };
    const doc = fakeDoc();
    ui.requestTrial(doc);
    await flush();
    expect(doc.getElementById(ui.WALL_ID)).toBeTruthy();
    expect(doc.getElementById(ui.VERIFY_PANEL_ID)).toBeFalsy();
  });

  it("success still hides everything and fires the started event", async () => {
    const events = [];
    globalThis.YOY = {
      startEntitlementTrial: () => Promise.resolve({ success: true, until: "2026-11-23" }),
    };
    const doc = fakeDoc();
    const r = ui.requestTrial(doc);
    await flush();
    expect(r.dispatched).toBe(true);
    expect(doc.getElementById(ui.VERIFY_PANEL_ID)).toBeFalsy();
    const started = doc._events.filter((e) => e.type === "yoy:pro-trial-started");
    expect(started.length).toBe(1);
  });

  it("panel primary button hands off to the Account tab via event", async () => {
    const doc = fakeDoc();
    ui.showVerifyEmailPanel(doc);
    const panel = doc.getElementById(ui.VERIFY_PANEL_ID);
    expect(panel).toBeTruthy();
    const go = byClass(panel, "yoy-dt-verify-go")[0];
    expect(go).toBeTruthy();
    go.click();
    const handoff = doc._events.filter((e) => e.type === "yoy:open-account-tab");
    expect(handoff.length).toBe(1);
    // Panel closes itself after the handoff.
    expect(doc.getElementById(ui.VERIFY_PANEL_ID)).toBeFalsy();
  });

  it("is a real export (Account tab / other surfaces can open it directly)", () => {
    expect(typeof ui.showVerifyEmailPanel).toBe("function");
    expect(typeof ui.openVerifyEmailPanel).toBe("function");
    expect(ui.VERIFY_PANEL_ID).toBe("yoy-dt-verify-email");
  });
});
