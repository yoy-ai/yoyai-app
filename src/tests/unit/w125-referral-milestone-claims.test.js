"use strict";

/**
 * W125 — Referral milestone CLAIM RECEIPTS (Launch Bible v2.0 §5/§6/§9.1).
 *
 * The defect this suite pins down:
 *   ReferralManager.recordFriendCompletion() does, in this order:
 *       state.claimedMilestones.push(milestone.count);
 *       this._save();                 // <- rung is now "claimed", permanently
 *       this._payBonus(totalDays);    // <- only DAYS are paid here
 *   The month/lifetime value is decided LATER by ReferralPayout.settle(), which
 *   can answer `needsReconcile`, `fallback`, `credit_fallback:*` or
 *   `lifetime_no_grant_sink` — i.e. NOT delivered.
 *
 *   Nothing recorded which of those happened, so the W122 ladder's "已發放" was
 *   rendering a promise as a payment, and the user was never told otherwise.
 *
 * These tests hold the truth layer down from both ends: the pure settlement
 * classification (the money rules), the durable receipt store, and the wiring
 * that makes the receipt reachable in the renderer.
 */

import { describe, it, expect, beforeEach, afterEach } from "vitest";
import fs from "fs";
import os from "os";
import path from "path";

const claims = require("../../account/referral-milestone-claims.js");
const celebration = require("../../renderer/js/referral-milestone-celebration.js");

const {
  MilestoneClaimLedger,
  classifySettlement,
  formatCredit,
  STATUS_PENDING,
  STATUS_DELIVERED,
  STATUS_UNDELIVERED,
  MAX_CLAIMS,
} = claims;

const ROOT = path.resolve(__dirname, "../../..");
const P = {
  ledger: path.join(ROOT, "src/account/referral-milestone-claims.js"),
  panel: path.join(ROOT, "src/renderer/js/referral-milestone-celebration.js"),
  css: path.join(ROOT, "src/renderer/css/referral-milestone-celebration.css"),
  gate: path.join(ROOT, "src/account/entitlement-gate.js"),
  ipc: path.join(ROOT, "src/account/entitlement-ipc-handlers.js"),
  html: path.join(ROOT, "src/renderer/index.html"),
  manager: path.join(ROOT, "src/account/referral-manager.js"),
};

let dir;
let ledger;

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), "yoy-w125-"));
  ledger = new MilestoneClaimLedger({ dir, clock: () => 1760000000000 });
});

afterEach(() => {
  try {
    fs.rmSync(dir, { recursive: true, force: true });
  } catch (e) {
    /* ignore */
  }
});

// ---------------------------------------------------------------- the money rule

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

describe("classifySettlement — only proof of delivery counts as delivered", () => {
  it("days payout is delivered", () => {
    expect(classifySettlement({ settled: true, kind: "days", days: 44 }).delivered).toBe(true);
  });

  it("stripe credit payout is delivered", () => {
    const v = classifySettlement({ settled: true, kind: "credit", creditCents: 2900 });
    expect(v.delivered).toBe(true);
    expect(v.kind).toBe("credit");
  });

  it("lifetime grant is delivered only when lifetimePro is actually true", () => {
    expect(classifySettlement({ settled: true, kind: "lifetime_pro", lifetimePro: true }).delivered).toBe(true);
  });

  it("lifetime with NO grant sink is NOT delivered (the silent-loss rung)", () => {
    const v = classifySettlement({
      settled: true,
      kind: "lifetime_pro",
      lifetimePro: false,
      reason: "lifetime_no_grant_sink",
    });
    expect(v.delivered).toBe(false);
    expect(v.reason).toBe("lifetime_no_grant_sink");
  });

  it("needsReconcile is queued, not delivered", () => {
    expect(classifySettlement({ settled: true, kind: "days", needsReconcile: true }).delivered).toBe(false);
  });

  it("credit fallback is queued, not delivered", () => {
    const v = classifySettlement({
      settled: true,
      kind: "days",
      fallback: true,
      needsReconcile: true,
      reason: "credit_fallback:no_stripe_key",
    });
    expect(v.delivered).toBe(false);
  });

  it("unsettled award is not delivered", () => {
    expect(classifySettlement({ settled: false, reason: "yearly_cap" }).delivered).toBe(false);
  });

  it("missing settlement is not delivered", () => {
    expect(classifySettlement(null).delivered).toBe(false);
    expect(classifySettlement(null).reason).toBe("no_settlement");
  });

  it("unknown payout kind is not delivered", () => {
    expect(classifySettlement({ settled: true, kind: "mystery" }).delivered).toBe(false);
  });

  it("already_settled returns a null verdict so history is never overwritten", () => {
    expect(classifySettlement({ settled: true, reason: "already_settled", kind: "credit" }).delivered).toBe(null);
  });

  it("pins the real ReferralPayout reason strings from the codebase", () => {
    const src = fs.readFileSync(path.join(ROOT, "src/account/referral-payout.js"), "utf8");
    expect(src).toContain("lifetime_no_grant_sink");
    expect(src).toContain("needsReconcile: true");
    expect(src).toContain("`credit_fallback:${reason}`");
  });
});

describe("formatCredit", () => {
  it("formats whole amounts without decimals", () => {
    expect(formatCredit(2900, "AUD")).toBe("$29");
  });
  it("formats partial amounts", () => {
    expect(formatCredit(2950, "AUD")).toBe("$29.50");
  });
  it("never invents a currency for an unknown code", () => {
    expect(formatCredit(2900, "XYZ")).toBe("XYZ 29");
  });
});

// ------------------------------------------------------------------ the receipt store

describe("recordClaim — the promise", () => {
  it("stores what the manager promised", () => {
    const res = ledger.recordClaim({
      count: 3,
      label: "多 1 個月 Pro",
      days: 30,
      months: 1,
      friendCode: "FRIEND1",
      totalAwards: 3,
    });
    expect(res.ok).toBe(true);
    expect(res.created).toBe(true);
    expect(res.claim.status).toBe(STATUS_PENDING);
    expect(res.claim.months).toBe(1);
  });

  it("is idempotent per rung — a repeat claim never resets a receipt", () => {
    ledger.recordClaim({ count: 3, months: 1 });
    ledger.recordDelivery({ count: 3, delivered: true, kind: "credit" });
    const second = ledger.recordClaim({ count: 3, months: 1 });
    expect(second.created).toBe(false);
    expect(second.claim.status).toBe(STATUS_DELIVERED);
  });

  it("rejects an invalid count instead of inventing a rung", () => {
    expect(ledger.recordClaim({ count: 0 }).ok).toBe(false);
    expect(ledger.recordClaim({ count: "abc" }).ok).toBe(false);
  });

  it("bounds the ledger", () => {
    for (let i = 1; i <= MAX_CLAIMS + 5; i += 1) ledger.recordClaim({ count: i, months: 1 });
    expect(ledger.getState().claims.length).toBe(MAX_CLAIMS);
  });

  it('coerces string figures on the durable path (months "6" -> 6)', () => {
    const r = ledger.recordClaim({ count: "3", months: "6", days: "30" });
    expect([r.claim.months, r.claim.days]).toEqual([6, 30]);
  });
});

describe("recordDelivery — the truth", () => {
  it("marks delivered when the payout proved it", () => {
    ledger.recordClaim({ count: 3, months: 1 });
    const res = ledger.recordDelivery({
      count: 3,
      settlement: { settled: true, kind: "credit", creditCents: 2900, currency: "AUD" },
    });
    expect(res.claim.status).toBe(STATUS_DELIVERED);
    expect(res.claim.creditCents).toBe(2900);
  });

  it("marks undelivered when the payout was only queued", () => {
    ledger.recordClaim({ count: 10, months: 6 });
    const res = ledger.recordDelivery({
      count: 10,
      settlement: { settled: true, kind: "days", fallback: true, needsReconcile: true },
    });
    expect(res.claim.status).toBe(STATUS_UNDELIVERED);
    expect(res.claim.reason).toBeTruthy();
  });

  it("a delivered receipt is terminal — a later flaky retry cannot un-pay it", () => {
    ledger.recordClaim({ count: 3, months: 1 });
    ledger.recordDelivery({ count: 3, delivered: true, kind: "credit" });
    const res = ledger.recordDelivery({ count: 3, delivered: false, reason: "stripe_down" });
    expect(res.claim.status).toBe(STATUS_DELIVERED);
    expect(res.changed).toBe(false);
  });

  it("already_settled does not overwrite an existing undelivered receipt", () => {
    ledger.recordClaim({ count: 20, lifetime: true });
    ledger.recordDelivery({ count: 20, delivered: false, reason: "lifetime_no_grant_sink" });
    const res = ledger.recordDelivery({
      count: 20,
      settlement: { settled: true, reason: "already_settled", kind: "lifetime_pro" },
    });
    expect(res.claim.status).toBe(STATUS_UNDELIVERED);
  });

  it("refuses a delivery for a rung it never promised", () => {
    const res = ledger.recordDelivery({ count: 99, delivered: true, kind: "days" });
    expect(res.ok).toBe(false);
    expect(res.reason).toBe("no_claim");
  });

  it("counts attempts so a retry loop is visible", () => {
    ledger.recordClaim({ count: 3 });
    ledger.recordDelivery({ count: 3, delivered: false, reason: "a" });
    ledger.recordDelivery({ count: 3, delivered: false, reason: "b" });
    expect(ledger.getState().claims[0].attempts).toBe(2);
  });
});

// --------------------------------------------------------------------- never silent

describe("describe — no branch is allowed to return nothing", () => {
  const statuses = [STATUS_PENDING, STATUS_DELIVERED, STATUS_UNDELIVERED];
  for (const status of statuses) {
    it(`speaks for ${status}`, () => {
      const d = ledger.describe({ count: 3, status });
      expect(typeof d.text).toBe("string");
      expect(d.text.trim().length).toBeGreaterThan(0);
      expect(d.count).toBe(3);
    });
  }

  it("names the lifetime grant when it really landed", () => {
    const d = ledger.describe({ count: 20, status: STATUS_DELIVERED, kind: "lifetime_pro" });
    expect(d.text).toContain("終身 Pro");
  });

  it("speaks a credit amount from the receipt, not from policy", () => {
    const d = ledger.describe({
      count: 3,
      status: STATUS_DELIVERED,
      kind: "credit",
      creditCents: 2900,
      currency: "AUD",
    });
    expect(d.text).toContain("$29");
  });

  it("says the reward is queued when it was never delivered", () => {
    const d = ledger.describe({ count: 10, status: STATUS_UNDELIVERED });
    expect(d.tone).toBe("warning");
    expect(d.text).toContain("補發");
  });

  it("gives an orphan its own specific sentence", () => {
    const d = ledger.describe({ count: 3, status: STATUS_UNDELIVERED, orphan: true });
    expect(d.text).toContain("未見發放紀錄");
  });
});

describe("getPanel — always speaks", () => {
  it("speaks on an empty ledger", () => {
    const panel = ledger.getPanel();
    expect(panel.success).toBe(true);
    expect(panel.claims).toEqual([]);
    expect(panel.spoken.length).toBeGreaterThan(0);
    expect(panel.spoken[0].trim().length).toBeGreaterThan(0);
  });

  it("speaks when rungs are undelivered", () => {
    ledger.recordClaim({ count: 3 });
    ledger.recordDelivery({ count: 3, delivered: false, reason: "queued" });
    const panel = ledger.getPanel();
    expect(panel.summary.undelivered).toBe(1);
    expect(panel.spoken.join(" ")).toContain("補發");
  });

  it("orders newest rung first", () => {
    ledger.recordClaim({ count: 1 });
    ledger.recordClaim({ count: 10 });
    ledger.recordClaim({ count: 3 });
    expect(ledger.getPanel().claims.map((c) => c.count)).toEqual([10, 3, 1]);
  });

  it("respects a limit", () => {
    for (let i = 1; i <= 5; i += 1) ledger.recordClaim({ count: i });
    expect(ledger.getPanel({ limit: 2 }).claims.length).toBe(2);
  });
});

// ------------------------------------------------------------------ the closed hole

describe("reconcile — a rung burned before this layer existed", () => {
  it("turns claimed-without-receipt into a spoken orphan, never a silent 已發放", () => {
    const res = ledger.reconcile([3, 10]);
    expect(res.created).toBe(2);
    expect(res.orphans.length).toBe(2);
    const panel = ledger.getPanel();
    expect(panel.summary.delivered).toBe(0);
    expect(panel.summary.undelivered).toBe(2);
    expect(panel.claims.every((c) => c.orphan === true)).toBe(true);
    expect(panel.spoken.length).toBeGreaterThan(0);
  });

  it("never re-creates a rung that already has a receipt", () => {
    ledger.recordClaim({ count: 3 });
    ledger.recordDelivery({ count: 3, delivered: true, kind: "credit" });
    const res = ledger.reconcile([3]);
    expect(res.created).toBe(0);
    expect(ledger.getState().claims[0].status).toBe(STATUS_DELIVERED);
  });

  it("tolerates garbage input", () => {
    expect(ledger.reconcile(null).created).toBe(0);
    expect(ledger.reconcile(["x", 0, -1]).created).toBe(0);
  });

  it("is idempotent", () => {
    ledger.reconcile([3]);
    ledger.reconcile([3]);
    expect(ledger.getState().claims.length).toBe(1);
  });
});

// -------------------------------------------------------------------- persistence

describe("durability and fail-soft", () => {
  it("survives a restart", () => {
    ledger.recordClaim({ count: 3, months: 1 });
    ledger.recordDelivery({ count: 3, delivered: true, kind: "credit", creditCents: 2900 });
    const reopened = new MilestoneClaimLedger({ dir });
    const state = reopened.getState();
    expect(state.claims.length).toBe(1);
    expect(state.claims[0].status).toBe(STATUS_DELIVERED);
    expect(state.claims[0].creditCents).toBe(2900);
  });

  it("survives a corrupt ledger file without throwing", () => {
    fs.writeFileSync(path.join(dir, claims.FILE_NAME), "{ this is not json", "utf8");
    const fresh = new MilestoneClaimLedger({ dir });
    expect(fresh.getState().claims).toEqual([]);
    expect(fresh.getPanel().spoken.length).toBeGreaterThan(0);
  });

  it("survives an unwritable directory without throwing into the award path", () => {
    const bad = new MilestoneClaimLedger({ dir: path.join(dir, "nested", "deeper") });
    expect(() => bad.recordClaim({ count: 3 })).not.toThrow();
    expect(bad.getPanel().success).toBe(true);
  });
});

// ------------------------------------------------------------------- renderer model

describe("celebration panel model (display only)", () => {
  it("is never silent when main sent nothing", () => {
    const model = celebration.normaliseClaims(null);
    expect(model.available).toBe(false);
    expect(model.spoken[0].trim().length).toBeGreaterThan(0);
  });

  it("is never silent when the ledger reported unavailable", () => {
    const model = celebration.normaliseClaims({
      milestoneClaims: { success: false, claims: [], spoken: [] },
    });
    expect(model.available).toBe(false);
    expect(model.spoken.length).toBeGreaterThan(0);
  });

  it("keeps main's sentence verbatim", () => {
    const model = celebration.normaliseClaims({
      milestoneClaims: {
        success: true,
        claims: [{ count: 3, status: "delivered", text: "已發放：$29 Pro 回贈。", tone: "success" }],
        summary: { total: 1, delivered: 1, pending: 0, undelivered: 0 },
        spoken: ["你達到第 3 個推薦。"],
      },
    });
    expect(model.claims[0].text).toBe("已發放：$29 Pro 回贈。");
    expect(model.spoken[0]).toBe("你達到第 3 個推薦。");
  });

  it("substitutes copy when a row arrived with no text", () => {
    const model = celebration.normaliseClaims({
      milestoneClaims: { success: true, claims: [{ count: 3, status: "undelivered" }], spoken: [] },
    });
    expect(model.claims[0].text.trim().length).toBeGreaterThan(0);
  });

  it("drops rows with no usable rung instead of rendering a blank line", () => {
    const model = celebration.normaliseClaims({
      milestoneClaims: { success: true, claims: [{ count: null }, { count: "x" }], spoken: [] },
    });
    expect(model.claims).toEqual([]);
    expect(model.spoken.length).toBeGreaterThan(0);
  });

  it("sorts highest rung first", () => {
    const model = celebration.normaliseClaims({
      milestoneClaims: {
        success: true,
        claims: [
          { count: 3, status: "delivered", text: "a" },
          { count: 20, status: "delivered", text: "b" },
        ],
        spoken: ["ok"],
      },
    });
    expect(model.claims.map((c) => c.count)).toEqual([20, 3]);
  });

  it("exposes no CTA actions — nothing can be a dead click", () => {
    const src = fs.readFileSync(P.panel, "utf8");
    expect(src).not.toMatch(/<button/i);
    expect(src).not.toMatch(/addEventListener\(\s*["']click/);
  });
});

describe("renderer safety invariants", () => {
  const panelSrc = fs.readFileSync(P.panel, "utf8");

  it("paints with textContent only — never innerHTML", () => {
    expect(panelSrc).not.toContain("innerHTML");
    expect(panelSrc).toContain("textContent");
  });

  it("invents no policy digits", () => {
    // 29 / 290 / 14 / 5 must never be hard-coded in the celebration panel.
    const code = panelSrc
      .split("\n")
      .filter((l) => !l.trim().startsWith("*") && !l.trim().startsWith("//") && !l.trim().startsWith("/*"))
      .join("\n");
    expect(code).not.toMatch(/\b29\b/);
    expect(code).not.toMatch(/\b290\b/);
    expect(code).not.toMatch(/\b14\b/);
  });

  it("ships a stylesheet that exists", () => {
    expect(fs.existsSync(P.css)).toBe(true);
  });
});

// ------------------------------------------------------------------------ wiring

describe("wiring — the receipt actually reaches the renderer", () => {
  it("the gate records claims and exposes them", () => {
    const src = __gateFamilySrc(P.gate);
    expect(src).toContain("_recordMilestoneClaim(completion, settlement, ctx)");
    expect(src).toContain("getReferralMilestoneClaims");
    expect(src).toContain("referral-milestone-claims.js");
  });

  it("the receipt is written BEFORE the notification is attempted", () => {
    const src = __gateFamilySrc(P.gate);
    const receipt = src.indexOf("this._recordMilestoneClaim(completion, settlement, ctx);");
    const notify = src.indexOf("settlement.notification = await this._notifyReferralAward");
    expect(receipt).toBeGreaterThan(-1);
    expect(notify).toBeGreaterThan(-1);
    expect(receipt).toBeLessThan(notify);
  });

  it("gate.getReferralMilestoneClaims stays silent-proof when the ledger is gone", () => {
    const mod = require("../../account/entitlement-gate.js");
    const Gate = mod.EntitlementGate || (mod.default && mod.default.EntitlementGate);
    expect(typeof Gate).toBe("function");
    const fakeThis = { _getMilestoneClaims: () => null };
    const out = Gate.prototype.getReferralMilestoneClaims.call(fakeThis);
    expect(out.success).toBe(false);
    expect(out.spoken.length).toBeGreaterThan(0);
    expect(out.spoken[0].trim().length).toBeGreaterThan(0);
  });

  it("IPC adds milestoneClaims to the EXISTING referral channel (no new surface)", () => {
    const src = fs.readFileSync(P.ipc, "utf8");
    expect(src).toContain("milestoneClaims");
    expect(src).toContain("getReferralMilestoneClaims");
    // No new channel was introduced by W125, so the preload pin guard stays honest.
    expect(src).not.toContain("entitlement-referral-milestone-claims");
  });

  it("index.html registers host, script and stylesheet", () => {
    const html = fs.readFileSync(P.html, "utf8");
    expect(html).toContain('id="acc-referral-celebration-host"');
    expect(html).toContain("js/referral-milestone-celebration.js");
    expect(html).toContain("css/referral-milestone-celebration.css");
  });

  it("the manager still owns the rung policy — this layer never defines one", () => {
    const src = fs.readFileSync(P.ledger, "utf8");
    expect(src).not.toMatch(/count:\s*3\b/);
    expect(src).not.toMatch(/count:\s*10\b/);
    expect(src).not.toMatch(/count:\s*20\b/);
    const managerSrc = fs.readFileSync(P.manager, "utf8");
    expect(managerSrc).toContain("claimedMilestones.push");
  });
});
