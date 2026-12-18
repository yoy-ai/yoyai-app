/* W136 — the 20-minute cap finally has a face (Launch Bible §4/§5).
 *
 * W104 built gate.refundCapped() / gate.ackCapNotice(), and
 * entitlement-ipc-handlers exposed `entitlement-refund-capped` and
 * `entitlement-ack-cap-notice`, and preload bridged both as
 * refundCappedEntitlementTask / ackCapEntitlementNotice. NOTHING in the
 * renderer ever called either one. Two consequences, both forbidden:
 *
 *   1. Bible §4 "failed task auto-refunds" — the user had no way to claim it.
 *   2. The "20分鐘上限已停" pill could never be cleared, so a single capped
 *      task parked a permanent warning on the user's screen forever.
 *
 * This suite pins the fix AND pins the orphan so it cannot silently return.
 */
const fs = require("fs");
const path = require("path");

const SRC = path.join(__dirname, "../../renderer/js/entitlement-meter.js");
const CSS = path.join(__dirname, "../../renderer/css/entitlement-meter.css");

// [f2201] u301 split entitlement-meter.js into host + parts. Pin the WHOLE
// family so a revert that relocates the call site still trips this guard.
const METER_FAMILY_DIR = path.dirname(SRC);
const METER_FAMILY = fs
  .readdirSync(METER_FAMILY_DIR)
  .filter((f) => /^entitlement-meter.*\.js$/.test(f))
  .sort();
const readMeterFamily = () =>
  METER_FAMILY.map((f) => fs.readFileSync(path.join(METER_FAMILY_DIR, f), "utf8")).join("\n");
const source = readMeterFamily();
const css = fs.readFileSync(CSS, "utf8");
const ui = require("../../renderer/js/entitlement-meter.js");

/* ── minimal DOM ──────────────────────────────────────────────────────── */
function makeEl(tag) {
  const el = {
    tagName: tag,
    id: "",
    className: "",
    textContent: "",
    title: "",
    type: "",
    dataset: {},
    children: [],
    parentNode: null,
    _handlers: {},
    appendChild(child) {
      child.parentNode = el;
      el.children.push(child);
      return child;
    },
    removeChild(child) {
      const i = el.children.indexOf(child);
      if (i >= 0) el.children.splice(i, 1);
      child.parentNode = null;
    },
    setAttribute(k, v) {
      el[k] = v;
    },
    getAttribute(k) {
      return el[k];
    },
    addEventListener(type, fn) {
      (el._handlers[type] = el._handlers[type] || []).push(fn);
    },
    click() {
      (el._handlers.click || []).forEach((fn) => fn({}));
    },
  };
  return el;
}

function find(node, id) {
  if (!node) return null;
  if (node.id === id) return node;
  const kids = node.children || [];
  for (let i = 0; i < kids.length; i += 1) {
    const hit = find(kids[i], id);
    if (hit) return hit;
  }
  return null;
}

function makeDoc() {
  const body = makeEl("body");
  return {
    body,
    readyState: "complete",
    createElement: (t) => makeEl(t),
    getElementById: (id) => find(body, id),
    addEventListener: () => {},
    dispatchEvent: () => true,
  };
}

const byClass = (node, cls, acc = []) => {
  if (!node) return acc;
  if (typeof node.className === "string" && node.className.split(/\s+/).includes(cls)) acc.push(node);
  (node.children || []).forEach((c) => byClass(c, cls, acc));
  return acc;
};

const tick = () => new Promise((r) => setTimeout(r, 0));

let calls;

beforeEach(() => {
  calls = [];
  global.YOY = {
    refundCappedEntitlementTask: (taskKey) => {
      calls.push(["refund", taskKey]);
      return Promise.resolve({ success: true, refunded: 1, used: 2 });
    },
    ackEntitlementCapNotice: () => {
      calls.push(["ack"]);
      return Promise.resolve({ success: true, acknowledged: 1 });
    },
    sendMessage: (m) => {
      calls.push(["send", m && m.message]);
      return Promise.resolve({ ok: true });
    },
  };
});

/* task keys are unique per test: the module keeps dismissal state and a
 * reused key would (correctly) be treated as already-dismissed. */
const notice = (over = {}) => ({
  taskKey: "tk-base",
  endReason: "task_timeout",
  at: 1700000000000,
  refunded: false,
  refundable: true,
  message: "呢個 task 行咗 20 分鐘上限，已經停咗。",
  ...over,
});

describe("W136 — cap notice is never silent", () => {
  it("exports the cap surface", () => {
    expect(ui.CAP_ID).toBe("yoy-dt-cap");
    [
      "showCapPanel",
      "syncCapPanel",
      "removeCapPanel",
      "refundCappedTask",
      "ackCapNotice",
      "capHeadline",
      "capSubline",
    ].forEach((k) => expect(typeof ui[k]).toBe("function"));
  });

  it("actually calls the two bridges that had zero callers (the orphan fix)", () => {
    expect(source).toContain("refundCappedEntitlementTask");
    expect(source).toContain("ackCapNotice");
    expect(source).toMatch(/bridgeCall\(\s*["']refundCappedEntitlementTask["']/);
    expect(source).toMatch(/bridgeCall\(\s*["']ackEntitlementCapNotice["']/);
  });

  it("applyMeter pushes the cap notice to the panel", () => {
    expect(source).toMatch(/syncCapPanel\(\s*m\.capNotice/);
  });

  it("renders text only — a payload is never HTML", () => {
    const start = source.indexOf("W136");
    const end = source.indexOf("const api = {", start);
    expect(start).toBeGreaterThan(-1);
    const block = source.slice(start, end);
    expect(block).not.toContain("innerHTML");
    expect(block).not.toContain("insertAdjacentHTML");
  });

  it("styles the panel", () => {
    expect(css).toContain(".yoy-dt-cap");
    expect(css).toContain(".yoy-dt-panel-result");
  });
});

describe("W136 — the headline can never be blank", () => {
  it("speaks even with no message", () => {
    [null, {}, { taskKey: "x" }].forEach((raw) => {
      const line = ui.capHeadline(raw);
      expect(typeof line).toBe("string");
      expect(line.trim().length).toBeGreaterThan(0);
    });
  });

  it("prefers the gate's own message", () => {
    const msg = "20 分鐘到咗，我已經停手。";
    expect(ui.capHeadline(notice({ message: msg }))).toBe(msg);
  });

  it("describes refunded / refundable / neither, never silently", () => {
    const a = ui.capSubline({ refunded: true });
    const b = ui.capSubline({ refundable: true });
    const c = ui.capSubline(null);
    [a, b, c].forEach((t) => expect(t.trim().length).toBeGreaterThan(0));
    expect(new Set([a, b, c]).size).toBe(3);
  });
});

describe("W136 — the refund the user was never offered", () => {
  it("offers a refund button when the task is refundable", () => {
    const d = makeDoc();
    const out = ui.showCapPanel(notice({ taskKey: "tk-r1" }), d);
    expect(out.shown).toBe(true);
    expect(out.refundable).toBe(true);
    expect(d.getElementById("yoy-dt-cap")).toBeTruthy();
    expect(d.getElementById("yoy-dt-cap-refund")).toBeTruthy();
  });

  it("refund click reaches the gate with the right task key", async () => {
    const d = makeDoc();
    ui.showCapPanel(notice({ taskKey: "tk-r2" }), d);
    d.getElementById("yoy-dt-cap-refund").click();
    await tick();
    expect(calls).toContainEqual(["refund", "tk-r2"]);
  });

  it("reports the outcome honestly after refunding", async () => {
    const d = makeDoc();
    ui.showCapPanel(notice({ taskKey: "tk-r3" }), d);
    d.getElementById("yoy-dt-cap-refund").click();
    await tick();
    const result = d.getElementById("yoy-dt-cap-result");
    expect(result.textContent.trim().length).toBeGreaterThan(0);
  });

  it("does not offer a second refund when it already auto-refunded", () => {
    const d = makeDoc();
    ui.showCapPanel(notice({ taskKey: "tk-r4", refunded: true, refundable: true }), d);
    expect(d.getElementById("yoy-dt-cap-refund")).toBeNull();
    expect(d.getElementById("yoy-dt-cap")).toBeTruthy();
  });

  it("never invents a refund: zero refunded keeps the panel speaking", async () => {
    global.YOY.refundCappedEntitlementTask = () => Promise.resolve({ success: true, refunded: 0, used: 5 });
    const d = makeDoc();
    ui.showCapPanel(notice({ taskKey: "tk-r5" }), d);
    d.getElementById("yoy-dt-cap-refund").click();
    await tick();
    expect(d.getElementById("yoy-dt-cap-result").textContent.trim().length).toBeGreaterThan(0);
  });
});

describe("W136 — acknowledge clears the stuck badge", () => {
  it("ack calls the gate and closes the panel", async () => {
    const d = makeDoc();
    ui.showCapPanel(notice({ taskKey: "tk-ack1" }), d);
    const close = byClass(d.body, "yoy-dt-panel-close")[0];
    expect(close).toBeTruthy();
    close.click();
    await tick();
    expect(calls).toContainEqual(["ack"]);
    expect(d.getElementById("yoy-dt-cap")).toBeNull();
  });

  it("a dismissed cap does not re-pop on the next meter push", () => {
    const d = makeDoc();
    ui.showCapPanel(notice({ taskKey: "tk-dismiss" }), d);
    byClass(d.body, "yoy-dt-panel-close")[0].click();
    const again = ui.syncCapPanel(notice({ taskKey: "tk-dismiss" }), d);
    expect(again.shown).toBe(false);
    expect(d.getElementById("yoy-dt-cap")).toBeNull();
  });

  it("a NEW cap after a dismissal still speaks", () => {
    const d = makeDoc();
    ui.showCapPanel(notice({ taskKey: "tk-new-a" }), d);
    byClass(d.body, "yoy-dt-panel-close")[0].click();
    const fresh = ui.syncCapPanel(notice({ taskKey: "tk-new-b" }), d);
    expect(fresh.shown).toBe(true);
  });

  it("teach nudge stays removed from the cap panel [re-pin: intentional removal]", () => {
    // [2026-11-14 re-pin] boss ruled the teach nudge out (bd45d7425, 2026-11-08:
    // "nonsensical, scares users") and its removal landed with the P0 polish
    // re-land. The old pin demanded the button exist — it could never match
    // again. Re-pinned as a negative guard so the nudge cannot silently return.
    const d = makeDoc();
    ui.showCapPanel(notice({ taskKey: "tk-teach" }), d);
    const teach = byClass(d.body, "yoy-dt-cap-teach");
    expect(teach.length).toBe(0);
  });
});

describe("W136 — sync is idempotent", () => {
  it("repeated sync of the same notice never duplicates the panel", () => {
    const d = makeDoc();
    ui.syncCapPanel(notice({ taskKey: "tk-idem" }), d);
    ui.syncCapPanel(notice({ taskKey: "tk-idem" }), d);
    expect(byClass(d.body, "yoy-dt-cap").length).toBe(1);
  });

  it("no cap notice clears the panel", () => {
    const d = makeDoc();
    ui.syncCapPanel(notice({ taskKey: "tk-clear" }), d);
    expect(d.getElementById("yoy-dt-cap")).toBeTruthy();
    ui.syncCapPanel(null, d);
    expect(d.getElementById("yoy-dt-cap")).toBeNull();
  });
});

describe("W136 — applyMeter integration", () => {
  it("a meter carrying a cap notice paints the panel", () => {
    const d = makeDoc();
    ui.applyMeter({ used: 5, limit: 5, visible: true, capNotice: notice({ taskKey: "tk-int1" }) }, d);
    expect(d.getElementById("yoy-dt-cap")).toBeTruthy();
  });

  it("a clean meter shows no panel", () => {
    const d = makeDoc();
    ui.applyMeter({ used: 2, limit: 5, visible: true }, d);
    expect(d.getElementById("yoy-dt-cap")).toBeNull();
  });

  it("a broken bridge never breaks the meter", () => {
    global.YOY = null;
    const d = makeDoc();
    expect(() =>
      ui.applyMeter({ used: 1, limit: 5, visible: true, capNotice: notice({ taskKey: "tk-int2" }) }, d),
    ).not.toThrow();
  });
});
