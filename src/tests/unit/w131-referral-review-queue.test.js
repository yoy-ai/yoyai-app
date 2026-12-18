import { mkTmpDir } from "../helpers/tmp-dir.js";
("use strict");

/**
 * W131 — the "held for manual review" queue finally has a resolver.
 *
 * THE DEFECT THIS SUITE PINS DOWN:
 *   `recordFriendCompletion()` has always enforced the same-IP rule by pushing
 *   a row into `state.blocked` (reason "same_ip_review") and returning
 *   `{ awarded:false, reason:"manual_review" }`.
 *   `referral-notifier` then told the referrer, in words:
 *
 *       "呢個推薦需要人手審核，我哋會盡快處理。你嘅獎賞唔會消失。"
 *
 *   ...and NOTHING ever read `state.blocked`. No list API, no resolve API, no
 *   IPC, no preload bridge, no UI. The award could never be paid. The promise
 *   was unkeepable — Bible §6 says "manual review"; the review did not exist.
 *   That is the same class of lie as W124 (card written, never shown) and W125
 *   (milestone stamped 已發放), and the silence §9.1 forbids.
 *
 * These tests hold the fix down from both ends:
 *   A. the manager's review API (guards still run, payout path is shared)
 *   B. the wiring that makes it reachable (gate → IPC → preload → UI → index)
 *   C. the renderer contract (never silent, honest outcomes, XSS-safe)
 */

const fs = require("fs");
const os = require("os");
const path = require("path");

const ROOT = path.resolve(__dirname, "../../..");
const P = {
  manager: path.join(ROOT, "src/account/referral-manager.js"),
  gate: path.join(ROOT, "src/account/entitlement-gate.js"),
  ipc: path.join(ROOT, "src/account/entitlement-ipc-handlers.js"),
  preload: path.join(ROOT, "src/preload.js"),
  ui: path.join(ROOT, "src/renderer/js/referral-review-queue.js"),
  css: path.join(ROOT, "src/renderer/css/referral-review-queue.css"),
  html: path.join(ROOT, "src/renderer/index.html"),
};

const { ReferralManager, blockedIdOf, MAX_SAME_IP_PER_DAY } = require(P.manager);
const { REFERRAL_YEARLY_CAP, REFERRAL_BONUS_DAYS } = require(path.join(ROOT, "src/account/entitlements.js"));

const ui = require(P.ui);

// ─────────────────────────────────────────────────────────────── fixtures ──

const tmpDir = () => mkTmpDir("yoy-w131-");

/** Two paid awards from one IP, then a third that MUST be held for review. */
function heldManager(now) {
  const paid = [];
  const mgr = new ReferralManager({
    dir: tmpDir(),
    clock: () => now,
    onBonus: (d) => paid.push(d),
  });
  mgr.getCode();
  const first = mgr.recordFriendCompletion({
    friendCode: "AAA222",
    ip: "1.1.1.1",
    selfMachineId: "M-SELF",
    friendMachineId: "M-A",
  });
  const second = mgr.recordFriendCompletion({
    friendCode: "BBB333",
    ip: "1.1.1.1",
    selfMachineId: "M-SELF",
    friendMachineId: "M-B",
  });
  const third = mgr.recordFriendCompletion({
    friendCode: "CCC444",
    ip: "1.1.1.1",
    selfMachineId: "M-SELF",
    friendMachineId: "M-C",
  });
  return { mgr, paid, first, second, third };
}

/**
 * Minimal DOM. Deliberately NOT jsdom: the renderer contract is narrow
 * (createElement / appendChild / textContent / attributes / listener) and an
 * over-powered fake would let real bugs hide behind jsdom leniency.
 */
function fakeDom() {
  function makeNode(tag) {
    const node = {
      tagName: String(tag).toUpperCase(),
      children: [],
      attributes: {},
      listeners: {},
      className: "",
      type: "",
      disabled: false,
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
      removeAttribute(key) {
        delete this.attributes[key];
      },
      addEventListener(evt, fn) {
        this.listeners[evt] = this.listeners[evt] || [];
        this.listeners[evt].push(fn);
      },
      querySelector(selector) {
        const want = String(selector).replace(/^#/, "");
        let found = null;
        const walk = (n) => {
          for (const c of n.children) {
            if (c.id === want) {
              found = c;
              return;
            }
            walk(c);
            if (found) return;
          }
        };
        walk(this);
        return found;
      },
      get firstChild() {
        return this.children.length > 0 ? this.children[0] : null;
      },
    };
    Object.defineProperty(node, "textContent", {
      get() {
        return this._text;
      },
      set(v) {
        this._text = v === null || v === undefined ? "" : String(v);
      },
    });
    Object.defineProperty(node, "hidden", {
      get() {
        return this._hidden;
      },
      set(v) {
        this._hidden = Boolean(v);
      },
    });
    return node;
  }

  const doc = {
    createElement: makeNode,
    getElementById: () => null,
  };
  const host = makeNode("div");
  return { doc, host };
}

function textOf(node) {
  if (!node) return "";
  let out = node.textContent || "";
  for (const c of node.children || []) out += " " + textOf(c);
  return out;
}

// ─────────────────────────────────────────── A. the manager review API ─────

// [u284 seam-1] entitlement-gate.js split -> entitlement-gate-referral.js.
// Read the WHOLE split family so a token moved to ANY part still trips this guard.
const __gateFamilySrc = (hostPath) => {
  const _p = require("path");
  const _fs = require("fs");
  const dir = _p.dirname(hostPath);
  return _fs
    .readdirSync(dir)
    .filter((f) => /^entitlement-gate.*\.js$/.test(f))
    .sort()
    .map((f) => _fs.readFileSync(_p.join(dir, f), "utf8"))
    .join("\n");
};

describe("W131 — manager: a held attribution is finally addressable", () => {
  const now = Date.now();
  let ctx;

  beforeEach(() => {
    ctx = heldManager(now);
  });

  it("the third same-IP award is held, and says so (manual_review)", () => {
    expect(ctx.first.awarded).toBe(true);
    expect(ctx.second.awarded).toBe(true);
    expect(ctx.third.awarded).toBe(false);
    expect(ctx.third.reason).toBe("manual_review");
    expect(MAX_SAME_IP_PER_DAY).toBe(2);
  });

  it("the held row is in the audit trail with the reason that caused it", () => {
    const blocked = ctx.mgr.getLedger().blocked;
    expect(blocked.length).toBe(1);
    expect(blocked[0].reason).toBe("same_ip_review");
    expect(blocked[0].friendCode).toBe("CCC444");
  });

  it("listBlocked() exposes it — this API did not exist before W131", () => {
    const queue = ctx.mgr.listBlocked();
    expect(Array.isArray(queue)).toBe(true);
    expect(queue.length).toBe(1);
    expect(queue[0].friendCode).toBe("CCC444");
    expect(queue[0].reason).toBe("same_ip_review");
    expect(queue[0].resolved).toBe(false);
    expect(typeof queue[0].id).toBe("string");
    expect(queue[0].id.length).toBeGreaterThan(0);
  });

  it("blockedIdOf() is stable and distinguishes two holds on the same code", () => {
    const a = { friendCode: "CCC444", at: "2026-10-21T00:00:00.000Z" };
    const b = { friendCode: "CCC444", at: "2026-10-21T01:00:00.000Z" };
    expect(blockedIdOf(a)).toBe(blockedIdOf({ ...a }));
    expect(blockedIdOf(a)).not.toBe(blockedIdOf(b));
  });

  it("approve pays +14 days through the SAME path as a live award", () => {
    const queue = ctx.mgr.listBlocked();
    const result = ctx.mgr.resolveBlocked({ id: queue[0].id, decision: "approve" });
    expect(result.resolved).toBe(true);
    expect(result.decision).toBe("approved");
    expect(result.awarded).toBe(true);
    expect(result.baseDays).toBe(REFERRAL_BONUS_DAYS);
    // Approving the THIRD award crosses the "3 referrals = 多 1 個月 Pro" rung
    // (Bible §6 ladder), so it pays 14 base days + 30 milestone days. This is
    // the proof that approval reuses the REAL award path instead of a bypass:
    // a copied payout implementation would quietly pay 14 and lose the 30.
    expect(result.milestoneDays).toBe(30);
    expect(result.milestone).toBeTruthy();
    expect(result.milestone.count).toBe(3);
    expect(result.days).toBe(REFERRAL_BONUS_DAYS + 30);
    // paid via the real onBonus hook, exactly like a normal award
    expect(ctx.paid[ctx.paid.length - 1]).toBe(REFERRAL_BONUS_DAYS + 30);
    expect(ctx.mgr.getLedger().awards.length).toBe(3);
    expect(ctx.mgr.getLedger().awards[2].friendCode).toBe("CCC444");
  });

  it("an approved hold leaves the pending queue but stays in the audit trail", () => {
    const row = ctx.mgr.listBlocked()[0];
    ctx.mgr.resolveBlocked({ id: row.id, decision: "approve" });
    expect(ctx.mgr.listBlocked().length).toBe(0);
    const all = ctx.mgr.listBlocked({ includeResolved: true });
    expect(all.length).toBe(1);
    expect(all[0].resolved).toBe(true);
    expect(all[0].decision).toBe("approved");
    expect(all[0].resolvedAt).toBeTruthy();
  });

  it("cannot be reviewed twice — no double pay", () => {
    const row = ctx.mgr.listBlocked()[0];
    ctx.mgr.resolveBlocked({ id: row.id, decision: "approve" });
    const again = ctx.mgr.resolveBlocked({ id: row.id, decision: "approve" });
    expect(again.resolved).toBe(false);
    expect(again.reason).toBe("already_resolved");
    expect(ctx.mgr.getLedger().awards.length).toBe(3);
  });

  it("deny never pays and keeps the audit trail", () => {
    const row = ctx.mgr.listBlocked()[0];
    const result = ctx.mgr.resolveBlocked({ id: row.id, decision: "deny" });
    expect(result.resolved).toBe(true);
    expect(result.decision).toBe("denied");
    expect(result.awarded).toBe(false);
    expect(ctx.mgr.getLedger().awards.length).toBe(2);
    const all = ctx.mgr.listBlocked({ includeResolved: true });
    expect(all[0].decision).toBe("denied");
  });

  it("rejects a decision that is neither approve nor deny", () => {
    const row = ctx.mgr.listBlocked()[0];
    const result = ctx.mgr.resolveBlocked({ id: row.id, decision: "maybe" });
    expect(result.resolved).toBe(false);
    expect(result.reason).toBe("invalid_decision");
  });

  it("unknown id is reported, not silently ignored", () => {
    const result = ctx.mgr.resolveBlocked({ id: "ZZZZZZ@nope", decision: "approve" });
    expect(result.resolved).toBe(false);
    expect(result.reason).toBe("not_found");
  });

  it("still refuses the yearly cap after human review — approval is not a bypass", () => {
    const st = ctx.mgr._load();
    // Fill the year to the cap, then hold one more.
    st.awards = [];
    for (let i = 0; i < REFERRAL_YEARLY_CAP; i += 1) {
      st.awards.push({
        friendCode: `F${i}${"ABCDEFG"[i]}`,
        ip: `10.0.0.${i}`,
        awardedAt: new Date(now).toISOString(),
        days: REFERRAL_BONUS_DAYS,
      });
    }
    st.blocked = [{ friendCode: "GGG777", at: new Date(now).toISOString(), reason: "yearly_cap" }];
    ctx.mgr._save();
    const row = ctx.mgr.listBlocked()[0];
    const result = ctx.mgr.resolveBlocked({ id: row.id, decision: "approve" });
    expect(result.resolved).toBe(false);
    expect(result.reason).toBe("yearly_cap");
    expect(ctx.mgr.getLedger().awards.length).toBe(REFERRAL_YEARLY_CAP);
  });

  it("still refuses same-machine after review", () => {
    const row = ctx.mgr.listBlocked()[0];
    const result = ctx.mgr.resolveBlocked({
      id: row.id,
      decision: "approve",
      friendMachineId: "M-SELF",
      selfMachineId: "M-SELF",
    });
    expect(result.resolved).toBe(false);
    expect(result.reason).toBe("same_machine");
  });

  it("still refuses an already-awarded friend after review", () => {
    const row = ctx.mgr.listBlocked()[0];
    // A different IP lets the same friend through normally...
    const direct = ctx.mgr.recordFriendCompletion({
      friendCode: "CCC444",
      ip: "9.9.9.9",
      selfMachineId: "M-SELF",
      friendMachineId: "M-C",
    });
    expect(direct.awarded).toBe(true);
    // ...so approving the stale hold must not pay a second time.
    const result = ctx.mgr.resolveBlocked({ id: row.id, decision: "approve" });
    expect(result.resolved).toBe(false);
    expect(result.reason).toBe("already_awarded");
  });

  it("still refuses self-referral after review", () => {
    const st = ctx.mgr._load();
    const mine = st.code;
    st.blocked = [{ friendCode: mine, at: new Date(now).toISOString(), reason: "same_ip_review" }];
    ctx.mgr._save();
    const row = ctx.mgr.listBlocked()[0];
    const result = ctx.mgr.resolveBlocked({ id: row.id, decision: "approve" });
    expect(result.resolved).toBe(false);
    expect(result.reason).toBe("self_referral");
  });

  it("legacy blocked rows (written before W131, no id/resolvedAt) still work", () => {
    const st = ctx.mgr._load();
    st.blocked = [{ friendCode: "DDD555", at: "2026-10-20T03:00:00.000Z", reason: "same_ip_review" }];
    ctx.mgr._save();
    const queue = ctx.mgr.listBlocked();
    expect(queue.length).toBe(1);
    expect(queue[0].resolved).toBe(false);
    // addressed by friendCode when no id is supplied
    const result = ctx.mgr.resolveBlocked({ friendCode: "DDD555", decision: "approve" });
    expect(result.resolved).toBe(true);
    expect(ctx.mgr.getLedger().awards.some((a) => a.friendCode === "DDD555")).toBe(true);
  });

  it("listBlocked sorts newest first", () => {
    const st = ctx.mgr._load();
    st.blocked = [
      { friendCode: "EEE111", at: "2026-10-19T00:00:00.000Z", reason: "same_ip_review" },
      { friendCode: "FFF222", at: "2026-10-21T00:00:00.000Z", reason: "same_ip_review" },
    ];
    ctx.mgr._save();
    const queue = ctx.mgr.listBlocked();
    expect(queue[0].friendCode).toBe("FFF222");
    expect(queue[1].friendCode).toBe("EEE111");
  });

  it("getStats gains review counters without changing blockedCount's meaning", () => {
    const stats = ctx.mgr.getStats();
    expect(stats.blockedCount).toBe(1); // total rows, unchanged contract
    expect(stats.reviewPendingCount).toBe(1);
    expect(stats.reviewResolvedCount).toBe(0);
    const row = ctx.mgr.listBlocked()[0];
    ctx.mgr.resolveBlocked({ id: row.id, decision: "deny" });
    const after = ctx.mgr.getStats();
    expect(after.blockedCount).toBe(1);
    expect(after.reviewPendingCount).toBe(0);
    expect(after.reviewResolvedCount).toBe(1);
  });
});

describe("W131 — regression: extracting _grantAward changed nothing", () => {
  it("recordFriendCompletion still returns the exact shape it always did", () => {
    const now = Date.now();
    const paid = [];
    const mgr = new ReferralManager({ dir: tmpDir(), clock: () => now, onBonus: (d) => paid.push(d) });
    const res = mgr.recordFriendCompletion({
      friendCode: "HHH888",
      ip: "2.2.2.2",
      selfMachineId: "S",
      friendMachineId: "F",
    });
    expect(res.awarded).toBe(true);
    expect(res.days).toBe(REFERRAL_BONUS_DAYS);
    expect(res.baseDays).toBe(REFERRAL_BONUS_DAYS);
    expect(res.milestoneDays).toBe(0);
    expect(res.milestone).toBe(null);
    expect(res.totalAwards).toBe(1);
    expect(paid).toEqual([REFERRAL_BONUS_DAYS]);
  });
});

// ───────────────────────────────────────────────── B. the wiring ───────────

describe("W131 — wiring: gate → IPC → preload → index.html", () => {
  const gateSrc = __gateFamilySrc(P.gate);
  const ipcSrc = fs.readFileSync(P.ipc, "utf8");
  const preloadSrc = fs.readFileSync(P.preload, "utf8");
  const htmlSrc = fs.readFileSync(P.html, "utf8");

  it("the gate exposes the queue and the resolver", () => {
    expect(gateSrc).toContain("getReferralReviewQueue");
    expect(gateSrc).toContain("resolveReferralReview");
    expect(gateSrc).toContain("listBlocked");
    expect(gateSrc).toContain("resolveBlocked");
  });

  it("IPC registers both channels", () => {
    expect(ipcSrc).toContain('"entitlement-referral-review-queue"');
    expect(ipcSrc).toContain('"entitlement-referral-review-resolve"');
  });

  it("preload exposes both bridges so the renderer can reach them", () => {
    expect(preloadSrc).toContain("getReferralReviewQueue");
    expect(preloadSrc).toContain("resolveReferralReview");
    expect(preloadSrc).toContain("entitlement-referral-review-queue");
    expect(preloadSrc).toContain("entitlement-referral-review-resolve");
  });

  it("index.html loads the stylesheet, the script and a host container", () => {
    expect(htmlSrc).toContain("css/referral-review-queue.css");
    expect(htmlSrc).toContain("js/referral-review-queue.js");
    expect(htmlSrc).toContain('id="acc-referral-review-host"');
    expect(htmlSrc).toContain('id="acc-referral-review-list"');
    expect(htmlSrc).toContain('id="acc-referral-review-empty"');
  });

  it("the stylesheet exists and the ids it targets match the module", () => {
    const css = fs.readFileSync(P.css, "utf8");
    expect(css.length).toBeGreaterThan(200);
    expect(css).toContain(".yoy-rq-row");
    expect(css).toContain(".yoy-rq-badge");
    expect(ui.HOST_ID).toBe("acc-referral-review-host");
  });

  it("the renderer never computes a price or a day-count (display only)", () => {
    const src = fs.readFileSync(P.ui, "utf8");
    expect(src).not.toMatch(/29|290/);
    expect(src).not.toMatch(/REFERRAL_BONUS_DAYS/);
    expect(src).not.toContain("innerHTML");
  });
});

// ──────────────────────────────────────── C. the renderer contract ─────────

describe("W131 — renderer: never silent, honest, XSS-safe", () => {
  it("formatWhen never renders Invalid Date", () => {
    expect(ui.formatWhen("not-a-date")).toBe("時間未明");
    expect(ui.formatWhen(null)).toBe("時間未明");
    const now = Date.now();
    expect(ui.formatWhen(new Date(now).toISOString(), now)).toBe("剛剛");
    expect(ui.formatWhen(new Date(now - 2 * 3600 * 1000).toISOString(), now)).toBe("2 小時前");
  });

  it("every hold reason has human copy — no silent row, no unknown hole", () => {
    expect(ui.reasonLabel("same_ip_review")).toContain("同一網絡");
    expect(ui.reasonLabel("yearly_cap")).toContain("上限");
    expect(ui.reasonLabel("weird_new_reason")).toContain("weird_new_reason");
    expect(ui.reasonLabel("")).toContain("原因未明");
  });

  it("the empty state teaches the rule instead of showing a blank panel", () => {
    const empty = ui.emptyCopy();
    expect(empty.title.length).toBeGreaterThan(0);
    expect(empty.body).toContain("Deep Task");
    expect(empty.body.length).toBeGreaterThan(20);
  });

  it("resolveMessage is honest for every outcome the manager can return", () => {
    expect(ui.resolveMessage({ resolved: true, decision: "approved", days: 14 })).toContain("14");
    expect(ui.resolveMessage({ resolved: true, decision: "denied" })).toContain("不發放");
    expect(ui.resolveMessage({ resolved: false, reason: "yearly_cap" })).toContain("上限");
    expect(ui.resolveMessage({ resolved: false, reason: "already_resolved" })).toContain("處理過");
    expect(ui.resolveMessage({ resolved: false, reason: "unavailable" })).toContain("冇丟失");
    expect(ui.resolveMessage({}).length).toBeGreaterThan(10);
  });

  it("paints one row per hold, with a working badge", () => {
    const { doc, host } = fakeDom();
    const out = ui.renderQueue(
      doc,
      host,
      ui.normaliseQueue([
        { id: "A@1", friendCode: "ABC234", reason: "same_ip_review", at: Date.now(), resolved: false },
        { id: "B@2", friendCode: "DEF567", reason: "same_ip_review", at: Date.now(), resolved: false },
      ]),
    );
    expect(out.painted).toBe(2);
    expect(out.pending).toBe(2);
    const badge = host.querySelector("#acc-referral-review-badge");
    expect(badge.textContent).toBe("2");
    expect(badge.hidden).toBe(false);
    expect(textOf(host)).toContain("ABC234");
  });

  it("re-rendering never duplicates rows (the badge cannot lie)", () => {
    const { doc, host } = fakeDom();
    const model = ui.normaliseQueue([{ id: "A@1", friendCode: "ABC234", reason: "same_ip_review", at: Date.now() }]);
    ui.renderQueue(doc, host, model);
    ui.renderQueue(doc, host, model);
    const list = host.querySelector("#acc-referral-review-list");
    expect(list.children.length).toBe(1);
  });

  it("an empty queue still speaks", () => {
    const { doc, host } = fakeDom();
    ui.renderQueue(doc, host, []);
    const empty = host.querySelector("#acc-referral-review-empty");
    expect(empty.hidden).toBe(false);
    expect(textOf(empty)).toContain("冇推薦需要審核");
    expect(host.querySelector("#acc-referral-review-list").hidden).toBe(true);
  });

  it("a resolved row shows its outcome and offers no buttons", () => {
    const { doc, host } = fakeDom();
    ui.renderQueue(
      doc,
      host,
      ui.normaliseQueue([
        {
          id: "A@1",
          friendCode: "ABC234",
          reason: "same_ip_review",
          at: Date.now(),
          resolved: true,
          decision: "denied",
          resolvedAt: new Date().toISOString(),
        },
      ]),
    );
    expect(textOf(host)).toContain("已拒絕");
    expect(textOf(host)).not.toContain("確認發放");
  });

  it("friend codes are painted as text, never as markup", () => {
    const { doc, host } = fakeDom();
    const nasty = '<img src=x onerror="alert(1)">';
    ui.renderQueue(
      doc,
      host,
      ui.normaliseQueue([{ id: "X@1", friendCode: nasty, reason: "same_ip_review", at: Date.now() }]),
    );
    expect(textOf(host)).toContain(nasty);
    const list = host.querySelector("#acc-referral-review-list");
    const walk = (n) => {
      expect(n.innerHTML).toBeUndefined();
      for (const c of n.children || []) walk(c);
    };
    walk(list);
  });

  it("reload paints from main and reports a refusal instead of vanishing", async () => {
    const { doc, host } = fakeDom();
    global.YOY = {
      getReferralReviewQueue: async () => ({
        success: true,
        queue: [{ id: "A@1", friendCode: "ABC234", reason: "same_ip_review", at: Date.now() }],
        pending: 1,
      }),
    };
    const ok = await ui.reload({ doc, host });
    expect(ok.painted).toBe(1);

    global.YOY = { getReferralReviewQueue: async () => ({ success: false, reason: "unavailable" }) };
    const bad = await ui.reload({ doc, host });
    expect(bad.painted).toBe(0);
    expect(textOf(host)).toContain("冇消失");
    delete global.YOY;
  });

  it("resolve reports the real outcome and never dead-clicks", async () => {
    const { doc, host } = fakeDom();
    const calls = [];
    global.YOY = {
      getReferralReviewQueue: async () => ({ success: true, queue: [], pending: 0 }),
      resolveReferralReview: async (payload) => {
        calls.push(payload);
        return { resolved: true, decision: "approved", days: 14, reason: "awarded" };
      },
    };
    const out = await ui.resolve("A@1", "approve", { doc, host });
    expect(calls[0]).toEqual({ id: "A@1", decision: "approve" });
    expect(out.ok).toBe(true);
    expect(out.message).toContain("14");
    delete global.YOY;
  });

  it("an unknown decision is refused out loud, not swallowed", async () => {
    const out = await ui.resolve("A@1", "destroy", {});
    expect(out.ok).toBe(false);
    expect(out.message.length).toBeGreaterThan(5);
  });

  it("a missing bridge still says something", async () => {
    const { doc, host } = fakeDom();
    delete global.YOY;
    const out = await ui.resolve("A@1", "approve", { doc, host });
    expect(out.ok).toBe(false);
    expect(out.message).toContain("冇丟失");
  });
});
