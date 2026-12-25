"use strict";
/**
 * email sync → USAP write side.
 *
 * Pins the contract that closes the "the app knew but never told the registry"
 * gap: a sync that brought mail in leaves ONE bounded ledger line, a sync that
 * brought nothing leaves NONE, and both transport shapes (Gmail API + IMAP,
 * including `folders[]` counters) are read the same way.
 *
 * Never throws: a missing ledger must not fail the sync.
 */

const path = require("path");
const os = require("os");
const fs = require("fs");

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), "yoy-usap-sync-"));
process.env.YOY_DATA_DIR = TMP;

const rec = require("../../email/sync-usap-recorder");
const actions = require("../../runtime/sdk/situation-actions");

const LEDGER = path.join(TMP, "user-situation-actions.json");
const readLedger = () => {
  try {
    return JSON.parse(fs.readFileSync(LEDGER, "utf8"));
  } catch (e) {
    return [];
  }
};

describe("email sync → USAP", () => {
  beforeEach(() => {
    try {
      fs.unlinkSync(LEDGER);
    } catch (e) {
      /* first run */
    }
  });

  test("records one email entry when a sync brought new mail in", () => {
    const out = rec.recordSyncToUsap({ processed: 12, skipped: 3, errors: 0 }, { account: "user@example.com" });
    expect(out.recorded).toBe(true);
    expect(out.processed).toBe(12);

    const list = readLedger();
    expect(list.length).toBe(1);
    expect(list[0].type).toBe("email");
    expect(list[0].site).toBe("email");
    expect(list[0].account).toBe("user@example.com");
    expect(list[0].summary).toContain("12 new messages");
    expect(list[0].outcome).toBe("ok");
  });

  test("writes nothing when the sync brought no new mail", () => {
    const out = rec.recordSyncToUsap({ processed: 0, skipped: 5, errors: 0 });
    expect(out.recorded).toBe(false);
    expect(out.reason).toBe("no-new-mail");
    expect(readLedger().length).toBe(0);
  });

  test("survives a garbage result without throwing or writing", () => {
    for (const bad of [null, undefined, 42, "nope", {}, []]) {
      const out = rec.recordSyncToUsap(bad);
      expect(out.recorded).toBe(false);
    }
    expect(readLedger().length).toBe(0);
  });

  test("reads counters nested under folders[] (older sync shape)", () => {
    const out = rec.recordSyncToUsap({
      folders: [
        { name: "INBOX", processed: 4, skipped: 1, errors: 0 },
        { name: "Archive", processed: 3, skipped: 0, errors: 0 },
      ],
    });
    expect(out.recorded).toBe(true);
    expect(out.processed).toBe(7);
    expect(readLedger()[0].summary).toContain("7 new messages");
  });

  test("marks outcome partial when the same sync logged errors", () => {
    rec.recordSyncToUsap({ processed: 2, skipped: 0, errors: 1 });
    const e = readLedger()[0];
    expect(e.outcome).toBe("partial");
    expect(e.summary).toContain("1 error");
  });

  test("coalesces repeat syncs instead of growing the ledger", () => {
    rec.recordSyncToUsap({ processed: 5 });
    rec.recordSyncToUsap({ processed: 5 });
    rec.recordSyncToUsap({ processed: 5 });
    const list = readLedger();
    expect(list.length).toBe(1);
    expect(list[0].count).toBeGreaterThanOrEqual(3);
  });

  test("the ledger list() exposes the entry to the prompt", () => {
    rec.recordSyncToUsap({ processed: 9 }, { account: "user@example.com" });
    const rows = actions.list();
    expect(rows.some((r) => r.type === "email" && /9 new messages/.test(r.summary))).toBe(true);
  });
});
