/**
 * Wave 4 — Cleanup trio (unsubscribe / bulk archive / snooze)
 * Real module, mock archive. Guards: plan-only semantics, bot exclusion,
 * snooze persistence, approval gate is IPC-level (tested here indirectly).
 */
const path = require("path");
const fs = require("fs");
const os = require("os");

function makeEngine(emails, snoozeFile) {
  const { CleanupEngine } = require("../../email/cleanup-engine");
  const intel = { _fetchAllEmails: async () => emails };
  return new CleanupEngine({ logger: { info(){}, warn(){}, error(){} }, intelligence: intel, snoozeFile });
}

function mkEmail(o = {}) {
  return {
    type: "email", direction: "received",
    gmailId: o.gmailId || "g" + Math.random().toString(36).slice(2, 10),
    messageId: "<m" + Math.random().toString(36).slice(2, 8) + "@t>",
    subject: o.subject || "Test",
    from: o.from || "news@example.com",
    to: ["me@test.com"],
    date: o.date || new Date(Date.now() - 3600000).toISOString(),
    textBody: o.textBody || "",
    snippet: (o.textBody || "").slice(0, 200),
    ...o.extra,
  };
}

describe("Wave 4 — Cleanup Engine", () => {
  let tmp, snoozeFile;

  beforeEach(() => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), "w4u-"));
    snoozeFile = path.join(tmp, "snooze.json");
  });

  test("unsub scan: parses RFC2369 header (mailto + http) and groups by sender", async () => {
    const eng = makeEngine([
      mkEmail({ from: "deals@shop.com", extra: { listUnsubscribe: "<mailto:u@shop.com>, <https://shop.com/unsub?id=1>" } }),
      mkEmail({ from: "deals@shop.com", extra: { listUnsubscribe: "<mailto:u@shop.com>, <https://shop.com/unsub?id=1>" } }),
    ]);
    const scan = await eng.scanUnsubscribes({ days: 7 });
    const shop = scan.senders.find(s => s.from === "deals@shop.com");
    expect(shop).toBeTruthy();
    expect(shop.count).toBe(2);
    expect(shop.unsub.mailto).toBe("mailto:u@shop.com");
    expect(shop.unsub.httpUrl).toBe("https://shop.com/unsub?id=1");
    expect(scan.note).toMatch(/Plan only/i);
  });

  test("unsub scan: excludes bots and sent mail", async () => {
    const eng = makeEngine([
      mkEmail({ from: "no-reply@bank.com", extra: { listUnsubscribe: "<https://bank.com/x>" } }),
      mkEmail({ from: "me@test.com", extra: { direction: "sent", listUnsubscribe: "<https://x.com/u>" } }),
    ]);
    const scan = await eng.scanUnsubscribes({ days: 7 });
    expect(scan.senders.find(s => s.from === "no-reply@bank.com")).toBeUndefined();
    expect(scan.senders.find(s => s.from === "me@test.com")).toBeUndefined();
  });

  test("executeUnsubscribe mailto → approval-pipeline draft", async () => {
    const eng = makeEngine([
      mkEmail({ from: "news@list.io", extra: { listUnsubscribe: "<mailto:leave@list.io?subject=unsubscribe>" } }),
    ]);
    const r = await eng.executeUnsubscribe({ sender: "news@list.io", mode: "mailto" });
    expect(r.success).toBe(true);
    expect(r.action).toBe("draft");
    expect(r.draft.to).toBe("leave@list.io");
  });

  test("bulk archive planner groups newsletters, personal excluded", async () => {
    const eng = makeEngine([
      mkEmail({ from: "promo@brand.com", subject: "Sale ends", textBody: "unsubscribe now" }),
      mkEmail({ from: "promo@brand.com", subject: "Last chance — sale ends soon" }),
      mkEmail({ from: "friend@personal.com", subject: "Lunch?" }),
    ]);
    const plan = await eng.planBulkArchive({ days: 7 });
    const promo = plan.groups.find(g => g.from === "promo@brand.com");
    expect(promo).toBeTruthy();
    expect(promo.count).toBe(2);
    expect(plan.groups.find(g => g.from === "friend@personal.com")).toBeUndefined();
    expect(plan.totalArchiveable).toBe(2);
  });

  test("snooze: set → isSnoozed → persisted across engine restart → unsnooze", async () => {
    const emails = [mkEmail({ gmailId: "sn-1", from: "a@b.c" })];
    const eng = makeEngine(emails, snoozeFile);
    eng.snoozeEmail("sn-1", new Date(Date.now() + 86400000).toISOString(), { subject: "S" });
    expect(eng.isSnoozed("sn-1")).toBe(true);
    // restart simulation
    const eng2 = makeEngine(emails, snoozeFile);
    expect(eng2.isSnoozed("sn-1")).toBe(true);
    eng2.unSnoozeEmail("sn-1");
    expect(eng2.isSnoozed("sn-1")).toBe(false);
  });

  test("snooze: expired entries auto-pruned", async () => {
    const eng = makeEngine([mkEmail()], snoozeFile);
    eng.snoozeEmail("old", new Date(Date.now() - 1000).toISOString(), {});
    expect(eng.isSnoozed("old")).toBe(false);
    expect(eng.listSnoozed().find(s => s.id === "old")).toBeUndefined();
  });

  test("digest snooze filter wired: snoozed mail hidden from plan", async () => {
    const emails = [
      mkEmail({ from: "promo@brand.com", textBody: "unsubscribe", gmailId: "p1" }),
      mkEmail({ from: "promo@brand.com", textBody: "unsubscribe", gmailId: "p2" }),
    ];
    const eng = makeEngine(emails, snoozeFile);
    eng.snoozeBulk(["p1"], new Date(Date.now() + 86400000).toISOString());
    const plan = await eng.planBulkArchive({ days: 7 });
    const promo = plan.groups.find(g => g.from === "promo@brand.com");
    expect(promo.count).toBe(1); // p1 snoozed → only p2 counted
  });

  test("body unsubscribe regex accepts short domains (bugfix guard)", async () => {
    const eng = makeEngine([
      mkEmail({ from: "hi@blog.dev", textBody: "see https://blog.dev/unsubscribe?token=xyz" }),
    ]);
    const scan = await eng.scanUnsubscribes({ days: 7 });
    expect(scan.senders.find(s => s.from === "hi@blog.dev")).toBeTruthy();
  });
});
