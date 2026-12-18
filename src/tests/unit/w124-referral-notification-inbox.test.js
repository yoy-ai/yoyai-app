"use strict";

/**
 * W124 — Referral AWARD inbox (Launch Bible v2.0 §6 + §9.1).
 *
 * The defect this suite pins down:
 *   referral-notifier.notifyAward() has always persisted the finished
 *   "your friend used it, +14 days" card to disk. entitlement-gate exposes
 *   listReferralNotifications() / markReferralNotificationsSeen(). The notifier
 *   exposes list() / unseenCount() / markSeen() / getStats().
 *
 *   ...and NOTHING in the renderer ever called any of it. No IPC handler, no
 *   preload bridge, no UI. So the referrer earned the reward and was never told
 *   — the exact silence Bible §9.1 forbids.
 *
 * These tests hold the delivery surface down from both ends: the pure model
 * logic, the DOM it paints (including the never-silent empty state and the
 * no-duplicate-on-rerender guarantee), and the wiring that makes it reachable.
 */

const fs = require("fs");
const path = require("path");

const ROOT = path.resolve(__dirname, "../../..");
const P = {
  inbox: path.join(ROOT, "src/renderer/js/referral-notification-inbox.js"),
  css: path.join(ROOT, "src/renderer/css/referral-notification-inbox.css"),
  ipc: path.join(ROOT, "src/account/entitlement-ipc-handlers.js"),
  preload: path.join(ROOT, "src/preload.js"),
  html: path.join(ROOT, "src/renderer/index.html"),
  pinTest: path.join(ROOT, "src/tests/unit/preload-parts-memory-account.test.js"),
  notifier: path.join(ROOT, "src/account/referral-notifier.js"),
};

const inbox = require(P.inbox);

// CustomEvent is absent on some Node versions; the event fallback needs it.
if (typeof global.CustomEvent === "undefined") {
  global.CustomEvent = class CustomEvent {
    constructor(type, init) {
      this.type = type;
      this.detail = (init && init.detail) || null;
    }
  };
}

/**
 * Minimal DOM. Deliberately NOT jsdom: the renderer contract is narrow
 * (createElement / appendChild / textContent / set-getAttribute / listener),
 * and an over-powered fake would let real bugs hide behind jsdom leniency.
 */
function fakeDom() {
  const byId = new Map();
  const docListeners = {};

  function walk(node, fn) {
    fn(node);
    for (const child of node.children) walk(child, fn);
  }

  function createElement(tag) {
    const node = {
      tagName: String(tag).toUpperCase(),
      children: [],
      attributes: {},
      listeners: {},
      className: "",
      type: "",
      parentNode: null,
      _text: "",
      _hidden: false,
      appendChild(child) {
        this.children.push(child);
        child.parentNode = this;
        return child;
      },
      removeChild(child) {
        this.children = this.children.filter((c) => c !== child);
        if (child) child.parentNode = null;
        return child;
      },
      setAttribute(key, value) {
        this.attributes[key] = String(value);
        if (key === "id") this.id = String(value);
      },
      getAttribute(key) {
        return Object.prototype.hasOwnProperty.call(this.attributes, key) ? this.attributes[key] : null;
      },
      addEventListener(evt, fn) {
        this.listeners[evt] = this.listeners[evt] || [];
        this.listeners[evt].push(fn);
      },
      fire(evt) {
        for (const fn of this.listeners[evt] || []) fn({ type: evt });
      },
      querySelectorAll(selector) {
        const out = [];
        walk(this, (n) => {
          if (n === this) return;
          if (selector === "[data-notification-id]" && n.getAttribute && n.getAttribute("data-notification-id")) {
            out.push(n);
          }
        });
        return out;
      },
      querySelector() {
        return null;
      },
      get firstChild() {
        return this.children.length > 0 ? this.children[0] : null;
      },
      set textContent(v) {
        this._text = v === null || v === undefined ? "" : String(v);
      },
      get textContent() {
        return this._text;
      },
      set hidden(v) {
        this._hidden = Boolean(v);
      },
      get hidden() {
        return this._hidden;
      },
    };
    let _id = "";
    Object.defineProperty(node, "id", {
      get: () => _id,
      set: (v) => {
        _id = String(v);
        if (_id) byId.set(_id, node);
      },
      enumerable: true,
      configurable: true,
    });
    return node;
  }

  const doc = {
    readyState: "complete",
    createElement,
    getElementById: (id) => byId.get(id) || null,
    addEventListener: (evt, fn) => {
      docListeners[evt] = docListeners[evt] || [];
      docListeners[evt].push(fn);
    },
    dispatchEvent: (evt) => {
      for (const fn of docListeners[evt.type] || []) fn(evt);
      return true;
    },
  };

  const host = createElement("div");
  host.id = inbox.HOST_ID;
  host.ownerDocument = doc;
  return { doc, host };
}

/** A realistic notifier card (field-for-field from referral-notifier.js). */
function rawCard(over = {}) {
  return {
    id: "abc123-1",
    dedupeKey: "A7X9:1:kind",
    kind: "award_days",
    tone: "celebrate",
    title: "推薦成功 +14 日",
    body: "你朋友完成咗第一個 Deep Task，你同佢都多咗 14 日全功能。",
    ctaLabel: "再推薦多個朋友",
    ctaAction: "refer",
    placement: "award",
    friendCode: "A7X9",
    createdAt: "2026-10-20T10:00:00.000Z",
    seen: false,
    channels: { in_app: "ok" },
    meta: { days: 14, creditCents: 0, currency: "", totalAwards: 1, milestone: null, plan: "free" },
    ...over,
  };
}

const NOW = Date.parse("2026-10-20T12:00:00.000Z");

// ───────────────────────────────────────────────────────────── pure modelling

describe("W124 — card modelling is display-only (no pricing invented)", () => {
  it("maps every field the notifier writes, without recomputing any of them", () => {
    const m = inbox.buildCardModel(rawCard());
    expect(m.id).toBe("abc123-1");
    expect(m.kind).toBe("award_days");
    expect(m.tone).toBe("celebrate");
    expect(m.title).toBe("推薦成功 +14 日");
    expect(m.body).toContain("14 日");
    expect(m.ctaAction).toBe("refer");
    expect(m.ctaLabel).toBe("再推薦多個朋友");
    expect(m.seen).toBe(false);
    expect(m.friendCode).toBe("A7X9");
  });

  it("keeps the payout layer's numbers verbatim (never re-derives days)", () => {
    const m = inbox.buildCardModel(rawCard({ title: "推薦成功 +30 日", body: "多咗 30 日全功能" }));
    expect(m.title).toBe("推薦成功 +30 日");
    expect(m.body).toBe("多咗 30 日全功能");
    // A display layer must never turn +30 into +14 by "knowing" the rule.
    expect(m.title).not.toContain("+14");
  });

  it("drops a card with no id (it could never be marked seen)", () => {
    expect(inbox.buildCardModel({ title: "x" })).toBeNull();
    expect(inbox.buildCardModel(null)).toBeNull();
    expect(inbox.buildCardModel({ id: "   " })).toBeNull();
  });

  it("coerces an unknown CTA to refer (never a dead or invented action)", () => {
    expect(inbox.buildCardModel(rawCard({ ctaAction: "buy_now" })).ctaAction).toBe("refer");
    expect(inbox.buildCardModel(rawCard({ ctaAction: "trial" })).ctaAction).toBe("trial");
    expect(inbox.buildCardModel(rawCard({ ctaAction: "teach" })).ctaAction).toBe("teach");
  });

  it("coerces an unknown tone to neutral (never looks celebratory by accident)", () => {
    expect(inbox.buildCardModel(rawCard({ tone: "party" })).tone).toBe("neutral");
    expect(inbox.buildCardModel(rawCard({ tone: "info" })).tone).toBe("info");
  });

  it("supplies a CTA label even when the notifier omitted one", () => {
    expect(inbox.buildCardModel(rawCard({ ctaLabel: "", ctaAction: "trial" })).ctaLabel).toBe("睇下 Pro");
    expect(inbox.buildCardModel(rawCard({ ctaLabel: "", ctaAction: "teach" })).ctaLabel).toBe("教我手動做");
    expect(inbox.buildCardModel(rawCard({ ctaLabel: "", ctaAction: "refer" })).ctaLabel).toBe("推薦朋友");
  });

  it("collapses whitespace and caps runaway strings", () => {
    const m = inbox.buildCardModel(rawCard({ title: `  a\n\n   b  `, body: "x".repeat(900) }));
    expect(m.title).toBe("a b");
    expect(m.body.length).toBeLessThanOrEqual(400);
    expect(m.body.endsWith("…")).toBe(true);
  });

  it("is idempotent — normalising a model again loses nothing", () => {
    const once = inbox.normaliseNotifications([rawCard()])[0];
    const twice = inbox.normaliseNotifications([once])[0];
    expect(twice).toEqual(once);
  });

  it("orders newest-first and bounds the render", () => {
    const rows = [
      rawCard({ id: "old", createdAt: "2026-10-01T00:00:00.000Z" }),
      rawCard({ id: "new", createdAt: "2026-10-20T00:00:00.000Z" }),
      rawCard({ id: "mid", createdAt: "2026-10-10T00:00:00.000Z" }),
    ];
    const models = inbox.normaliseNotifications(rows);
    expect(models.map((m) => m.id)).toEqual(["new", "mid", "old"]);

    const many = Array.from({ length: 20 }, (_, i) =>
      rawCard({ id: `c${i}`, createdAt: `2026-10-${String((i % 20) + 1).padStart(2, "0")}T00:00:00.000Z` }),
    );
    expect(inbox.normaliseNotifications(many)).toHaveLength(inbox.MAX_CARDS);
  });

  it("survives garbage input instead of throwing", () => {
    expect(inbox.normaliseNotifications(null)).toEqual([]);
    expect(inbox.normaliseNotifications("nope")).toEqual([]);
    expect(inbox.normaliseNotifications([null, 5, {}, rawCard()])).toHaveLength(1);
  });
});

describe("W124 — badge arithmetic", () => {
  it("counts unseen and exposes the badge only when > 0", () => {
    const rows = inbox.normaliseNotifications([
      rawCard({ id: "a", seen: false }),
      rawCard({ id: "b", seen: true }),
      rawCard({ id: "c", seen: false }),
    ]);
    const s = inbox.inboxSummary(rows);
    expect(s.total).toBe(3);
    expect(s.unseen).toBe(2);
    expect(s.badge).toBe("2");
    expect(s.allSeen).toBe(false);
  });

  it("hides the badge when everything is read (a lying badge kills trust)", () => {
    const rows = inbox.normaliseNotifications([rawCard({ seen: true })]);
    const s = inbox.inboxSummary(rows);
    expect(s.unseen).toBe(0);
    expect(s.badge).toBe("");
    expect(s.allSeen).toBe(true);
  });
});

describe("W124 — relative time never renders 'Invalid Date'", () => {
  it("formats each bucket", () => {
    expect(inbox.formatWhen("2026-10-20T11:59:40.000Z", NOW)).toBe("啱啱");
    expect(inbox.formatWhen("2026-10-20T11:55:00.000Z", NOW)).toBe("5 分鐘前");
    expect(inbox.formatWhen("2026-10-20T09:00:00.000Z", NOW)).toBe("3 小時前");
    expect(inbox.formatWhen("2026-10-18T12:00:00.000Z", NOW)).toBe("2 日前");
    expect(inbox.formatWhen("2026-08-01T12:00:00.000Z", NOW)).toBe("2026-08-01");
  });

  it("returns empty for unusable timestamps", () => {
    expect(inbox.formatWhen("not-a-date", NOW)).toBe("");
    expect(inbox.formatWhen(null, NOW)).toBe("");
    expect(inbox.formatWhen(undefined, NOW)).toBe("");
  });
});

describe("W124 — the empty state TEACHES the trigger (Bible §5)", () => {
  it("explains that a signup is not enough — the friend must complete a Deep Task", () => {
    const copy = inbox.emptyCopy();
    expect(copy.title.length).toBeGreaterThan(0);
    expect(copy.body).toContain("Deep Task");
    expect(copy.body).toContain("第一個");
    expect(copy.ctaAction).toBe("refer");
    expect(copy.ctaLabel.length).toBeGreaterThan(0);
  });

  it("never leaves a failing reader blank", () => {
    const copy = inbox.errorCopy();
    expect(copy.title.length).toBeGreaterThan(0);
    expect(copy.body).toContain("重新載入");
  });
});

// ──────────────────────────────────────────────────────────────────── painting

describe("W124 — renderInbox paints through textContent only", () => {
  it("renders one card per notification", () => {
    const { doc, host } = fakeDom();
    const rows = inbox.normaliseNotifications([
      rawCard({ id: "a" }),
      rawCard({ id: "b", tone: "info", title: "今年推薦上限已滿" }),
    ]);
    expect(inbox.renderInbox(host, rows, { doc, now: NOW })).toBe(true);
    const list = doc.getElementById(inbox.LIST_ID);
    expect(list).not.toBeNull();
    expect(list.children).toHaveLength(2);
  });

  it("shows the unseen badge and hides it when all are read", () => {
    const { doc, host } = fakeDom();
    inbox.renderInbox(host, inbox.normaliseNotifications([rawCard({ seen: false })]), { doc, now: NOW });
    expect(doc.getElementById(inbox.BADGE_ID).textContent).toBe("1");
    expect(doc.getElementById(inbox.BADGE_ID).hidden).toBe(false);

    const second = fakeDom();
    inbox.renderInbox(second.host, inbox.normaliseNotifications([rawCard({ seen: true })]), {
      doc: second.doc,
      now: NOW,
    });
    expect(second.doc.getElementById(inbox.BADGE_ID).hidden).toBe(true);
  });

  it("marks read cards with data-seen so CSS can de-emphasise them", () => {
    const { doc, host } = fakeDom();
    inbox.renderInbox(host, inbox.normaliseNotifications([rawCard({ id: "a", seen: true })]), {
      doc,
      now: NOW,
    });
    const cards = doc.getElementById(inbox.LIST_ID).children;
    expect(cards[0].getAttribute("data-seen")).toBe("true");
  });

  it("is idempotent — re-rendering never duplicates cards (badge would lie)", () => {
    const { doc, host } = fakeDom();
    const rows = inbox.normaliseNotifications([rawCard({ id: "a" }), rawCard({ id: "b" })]);
    inbox.renderInbox(host, rows, { doc, now: NOW });
    inbox.renderInbox(host, rows, { doc, now: NOW });
    inbox.renderInbox(host, rows, { doc, now: NOW });
    expect(doc.getElementById(inbox.LIST_ID).children).toHaveLength(2);
    expect(doc.getElementById(inbox.BADGE_ID).textContent).toBe("2");
  });

  it("renders the teaching empty state instead of nothing", () => {
    const { doc, host } = fakeDom();
    inbox.renderInbox(host, [], { doc, now: NOW });
    const empty = doc.getElementById(inbox.EMPTY_ID);
    expect(empty).not.toBeNull();
    const text = empty.children.map((c) => c.textContent).join(" ");
    expect(text).toContain("Deep Task");
    // and a real CTA, not a dead end
    expect(empty.children.some((c) => c.tagName === "BUTTON")).toBe(true);
  });

  it("never ASSIGNS via innerHTML/outerHTML (friend codes are attacker-influenced)", () => {
    // Assert on usage, not on the bare word: the module deliberately mentions
    // innerHTML in comments explaining why it is banned.
    const src = fs.readFileSync(P.inbox, "utf8");
    expect(src).not.toMatch(/\.innerHTML\s*=/);
    expect(src).not.toMatch(/\.outerHTML\s*=/);
    expect(src).not.toMatch(/insertAdjacentHTML\s*\(/);
    expect(src).not.toMatch(/document\.write\s*\(/);
    // and it must actively use the safe path
    expect(src).toMatch(/textContent\s*=/);
  });

  it("escapes a hostile friend code by construction (textContent, not markup)", () => {
    const { doc, host } = fakeDom();
    const hostile = '<img src=x onerror="alert(1)">';
    inbox.renderInbox(host, inbox.normaliseNotifications([rawCard({ title: hostile })]), {
      doc,
      now: NOW,
    });
    const card = doc.getElementById(inbox.LIST_ID).children[0];
    expect(card.children[0].textContent).toBe(hostile); // stored as TEXT
    expect(card.children[0].children).toHaveLength(0); // never parsed into nodes
  });

  it("fails soft when the host is missing", () => {
    const { doc } = fakeDom();
    expect(inbox.renderInbox(null, [], { doc, now: NOW })).toBe(false);
    expect(inbox.renderInbox(undefined, [], {})).toBe(false);
  });
});

// ───────────────────────────────────────────────────────────────────── actions

describe("W124 — markSeen clears the badge without hiding history", () => {
  it("sends explicit ids to the gate", () => {
    const { doc, host } = fakeDom();
    inbox.renderInbox(host, inbox.normaliseNotifications([rawCard({ id: "a" })]), { doc, now: NOW });
    const sent = [];
    inbox.markSeen(["a"], {
      doc,
      host,
      bridge: {
        markReferralNotificationsSeen: (ids) => {
          sent.push(ids);
          return Promise.resolve({ success: true, marked: 1 });
        },
      },
    });
    expect(sent[0]).toEqual(["a"]);
  });

  it("treats an EMPTY id list as 'mark all' (gate needs undefined, not [])", () => {
    // The header button passes []; the gate only runs markAllSeen() on undefined.
    const { doc, host } = fakeDom();
    inbox.renderInbox(host, inbox.normaliseNotifications([rawCard({ id: "a" })]), { doc, now: NOW });
    const sent = [];
    inbox.markSeen([], {
      doc,
      host,
      bridge: {
        markReferralNotificationsSeen: (ids) => {
          sent.push(ids);
          return Promise.resolve({ success: true, marked: 1 });
        },
      },
    });
    expect(sent[0]).toBeUndefined();
  });

  it("hides the badge optimistically so it can never look stale", () => {
    const { doc, host } = fakeDom();
    inbox.renderInbox(host, inbox.normaliseNotifications([rawCard({ id: "a" })]), { doc, now: NOW });
    inbox.markSeen(["a"], {
      doc,
      host,
      bridge: { markReferralNotificationsSeen: () => Promise.resolve({ success: true }) },
    });
    expect(doc.getElementById(inbox.BADGE_ID).hidden).toBe(true);
    expect(doc.getElementById(inbox.BADGE_ID).textContent).toBe("");
  });

  it("falls back to local-only when no bridge exists (never throws)", () => {
    const { doc, host } = fakeDom();
    const res = inbox.markSeen(["a"], { doc, host, bridge: {} });
    expect(res.via).toBe("local");
  });
});

describe("W124 — dispatchCta reuses the wall's own code path", () => {
  afterEach(() => {
    delete global.YOYEntitlementMeter;
  });

  it("prefers YOYEntitlementMeter.dispatchWallAction", () => {
    const calls = [];
    global.YOYEntitlementMeter = {
      dispatchWallAction: (action) => {
        calls.push(action);
        return { action, panel: { shown: true } };
      },
    };
    const { doc } = fakeDom();
    const res = inbox.dispatchCta("trial", doc);
    expect(calls).toEqual(["trial"]);
    expect(res.via).toBe("meter");
    expect(res.dispatched).toBe(true);
  });

  it("coerces an unknown action to refer rather than dispatching garbage", () => {
    const calls = [];
    global.YOYEntitlementMeter = {
      dispatchWallAction: (a) => {
        calls.push(a);
        return {};
      },
    };
    const { doc } = fakeDom();
    expect(inbox.dispatchCta("delete_account", doc).action).toBe("refer");
    expect(calls).toEqual(["refer"]);
  });

  it("still reports an honest result with no bridge and no doc", () => {
    const res = inbox.dispatchCta("refer", null);
    expect(res.action).toBe("refer");
    expect(res).toHaveProperty("dispatched");
    // never throws — a card click must not be able to break the app
  });
});

describe("W124 — reload reads the outbox and never renders blank on failure", () => {
  it("paints notifications returned by the bridge", async () => {
    const { doc, host } = fakeDom();
    const models = await inbox.reload({
      doc,
      host,
      now: NOW,
      bridge: {
        getReferralNotifications: () => Promise.resolve({ success: true, notifications: [rawCard()], unseen: 1 }),
      },
    });
    expect(models).toHaveLength(1);
    expect(doc.getElementById(inbox.LIST_ID).children).toHaveLength(1);
  });

  it("shows the teaching empty state when the read rejects", async () => {
    const { doc, host } = fakeDom();
    const models = await inbox.reload({
      doc,
      host,
      now: NOW,
      bridge: { getReferralNotifications: () => Promise.reject(new Error("boom")) },
    });
    expect(models).toEqual([]);
    expect(doc.getElementById(inbox.EMPTY_ID)).not.toBeNull();
  });

  it("shows the teaching empty state when the read throws synchronously", async () => {
    const { doc, host } = fakeDom();
    await inbox.reload({
      doc,
      host,
      now: NOW,
      bridge: {
        getReferralNotifications: () => {
          throw new Error("sync boom");
        },
      },
    });
    expect(doc.getElementById(inbox.EMPTY_ID)).not.toBeNull();
  });

  it("accepts a bare array as well as {notifications}", async () => {
    const { doc, host } = fakeDom();
    const models = await inbox.reload({
      doc,
      host,
      now: NOW,
      bridge: { getReferralNotifications: () => Promise.resolve([rawCard()]) },
    });
    expect(models).toHaveLength(1);
  });
});

// ────────────────────────────────────────────────────────────────────── wiring

describe("W124 — the gap is actually closed end-to-end", () => {
  it("the notifier really does write cards (this was the invisible half)", () => {
    const src = fs.readFileSync(P.notifier, "utf8");
    expect(src).toContain("async notifyAward");
    expect(src).toContain("state.notifications.push(notification)");
    expect(src).toContain("seen: false");
  });

  it("main exposes both IPC endpoints", () => {
    const src = fs.readFileSync(P.ipc, "utf8");
    expect(src).toContain('ipcMain.handle("entitlement-referral-notifications"');
    expect(src).toContain('ipcMain.handle("entitlement-referral-notifications-seen"');
    // and it delegates — it never re-implements the outbox
    expect(src).toContain("gate.listReferralNotifications");
    expect(src).toContain("gate.markReferralNotificationsSeen");
  });

  it("the IPC layer stays display-only (no pricing decisions leak in)", () => {
    const src = fs.readFileSync(P.ipc, "utf8");
    expect(src).not.toContain("REFERRAL_BONUS_DAYS");
    expect(src).not.toContain("PRICE");
    expect(src).not.toContain("$29");
  });

  it("preload bridges both endpoints", () => {
    const src = fs.readFileSync(P.preload, "utf8");
    expect(src).toContain('ipcRenderer.invoke("entitlement-referral-notifications"');
    expect(src).toContain('ipcRenderer.invoke("entitlement-referral-notifications-seen"');
    expect(src).toContain("getReferralNotifications");
    expect(src).toContain("markReferralNotificationsSeen");
  });

  it("the preload channel allowlist declares both (G4 conservation)", () => {
    const src = fs.readFileSync(P.pinTest, "utf8");
    expect(src).toContain('"entitlement-referral-notifications"');
    expect(src).toContain('"entitlement-referral-notifications-seen"');
  });

  it("index.html registers the stylesheet, the script and a host container", () => {
    const src = fs.readFileSync(P.html, "utf8");
    expect(src).toContain("css/referral-notification-inbox.css");
    expect(src).toContain("js/referral-notification-inbox.js");
    expect(src).toContain(`id="${inbox.HOST_ID}"`);
  });

  it("the container lives in the signed-in account view, next to referral status", () => {
    const src = fs.readFileSync(P.html, "utf8");
    const hostAt = src.indexOf(`id="${inbox.HOST_ID}"`);
    const viewAt = src.indexOf('id="acc-loggedin-view"');
    const closeAt = src.indexOf("<!-- /content-account -->");
    expect(hostAt).toBeGreaterThan(viewAt);
    if (closeAt > -1) expect(hostAt).toBeLessThan(closeAt);
  });

  it("ships a stylesheet with the tone classes the renderer emits", () => {
    const css = fs.readFileSync(P.css, "utf8");
    for (const cls of ["acc-refnotif-celebrate", "acc-refnotif-info", "acc-refnotif-neutral"]) {
      expect(css).toContain(cls);
    }
    expect(css).toContain(".acc-refnotif-badge");
  });
});
