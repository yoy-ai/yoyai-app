/**
 * email-intelligence-recent-limit-order.test.js
 *
 * Pins a silent-miss bug in EmailIntelligence._fetchRecentEmails().
 *
 * That method feeds getSmartSummary() (and cleanup-engine), i.e. what the
 * user sees as "recent emails". It reads at most `limit * 3` files per
 * archive root in readdirSync order, THEN sorts by date, THEN filters by
 * `since`.
 *
 * gmail-sync names archive files `email_imap_<uid>_<md5-8>.json`, so
 * directory order is driven by UID prefix (lexicographic) and an md5 hash
 * of the messageId/subject — neither tracks the email's Date header.
 *
 * Consequence: with more than `limit * 3` files in the archive, the
 * per-root cap can drop the newest emails before the date sort/filter
 * runs, so "emails since X" returns an incomplete or empty list.
 *
 * Control group: identical data, filenames aligned with date order → passes
 * on main today. Treatment group: same data, real sync filenames → fails
 * on main. That isolates the ordering as the cause.
 *
 * Harness mirrors src/tests/unit/email-intelligence.test.js (vitest,
 * `.constructor`, _emailArchiveDir override).
 */

import { describe, it, expect, beforeEach, afterEach } from "vitest";
const fs = require("fs");
const path = require("path");
const os = require("os");

function createEmailIntelligence() {
  delete require.cache[require.resolve("../../email/email-intelligence")];
  const EmailIntelligence = require("../../email/email-intelligence").constructor;
  return new EmailIntelligence();
}

const DAY = 24 * 60 * 60 * 1000;
const T0 = Date.UTC(2026, 11, 1, 9, 0, 0); // 2026-12-01T09:00:00Z

// Total emails in the archive: the newest NEW_N are inside the window,
// the remaining (TOTAL - NEW_N) are old and outside it.
const TOTAL = 40;
const NEW_N = 5;
const LIMIT = 5; // per-root cap = LIMIT * 3 = 15 files read from the dir listing

// MD5 hex slices mirroring gmail-sync.js:476-483 (hash of messageId).
function md5_8(s) {
  return require("crypto").createHash("md5").update(s).digest("hex").slice(0, 8);
}

function buildEmails() {
  const emails = [];
  for (let i = 0; i < TOTAL; i++) {
    const isNew = i < NEW_N; // index 0..4 are the newest
    emails.push({
      gmailId: `msg${String(i).padStart(3, "0")}`,
      messageId: `<msg-${i}@example.com>`,
      subject: `Email ${i}`,
      from: `sender${i}@example.com`,
      date: new Date(T0 - (isNew ? i * 60 * 60 * 1000 : 30 * DAY + i * DAY)).toISOString(),
    });
  }
  return emails;
}

function seed(emailArchive, emails, namer) {
  for (const e of emails) {
    fs.writeFileSync(path.join(emailArchive, namer(e)), JSON.stringify(e));
  }
}

describe("EmailIntelligence._fetchRecentEmails — per-root cap vs date window", () => {
  let ei, tmp;

  beforeEach(() => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), "email-intel-order-"));
    const archive = path.join(tmp, "email-archive");
    fs.mkdirSync(archive, { recursive: true });
    ei = createEmailIntelligence();
    ei.init({ dataDir: tmp, config: {} });
    ei._emailArchiveDir = archive;
    ei._archive = archive;
  });

  afterEach(() => {
    fs.rmSync(tmp, { recursive: true, force: true });
  });

  // CONTROL — filename order matches date order, so the cap keeps the newest.
  it("control: returns every email inside the window when filenames track date", async () => {
    const emails = buildEmails();
    // NEWEST first in directory order: descending timestamp prefix sorts ahead of older mail.
    seed(ei._archive, emails, (e) => `${String(99999999999999 - new Date(e.date).getTime())}_${e.gmailId}.json`);

    const since = new Date(T0 - NEW_N * 60 * 60 * 1000).toISOString();
    const got = await ei._fetchRecentEmails(since, LIMIT);

    expect(got.length).toBe(NEW_N);
    const ids = got.map((e) => e.gmailId).sort();
    expect(ids).toEqual(
      emails
        .slice(0, NEW_N)
        .map((e) => e.gmailId)
        .sort(),
    );
  });

  // CONTROL — sanity that the fixture itself is internally consistent.
  it("control: fixture has NEW_N emails inside the window and TOTAL-NEW_N outside", () => {
    const emails = buildEmails();
    const sinceMs = T0 - NEW_N * 60 * 60 * 1000;
    const inside = emails.filter((e) => new Date(e.date).getTime() >= sinceMs);
    expect(inside.length).toBe(NEW_N);
    expect(emails.length).toBe(TOTAL);
  });

  // TREATMENT — real gmail-sync filenames: `email_imap_<uid>_<md5-8>.json`.
  // UIDs are assigned in arrival order, so the OLDEST mail has the SMALLEST
  // uid and therefore sorts FIRST in the directory listing.
  it("treatment: returns every email inside the window with real gmail-sync filenames", async () => {
    const emails = buildEmails();
    // oldest email → smallest uid (uid = TOTAL - i)
    seed(ei._archive, emails, (e) => {
      const i = Number(e.gmailId.slice(3));
      const uid = String(TOTAL - i).padStart(4, "0");
      return `email_imap_${uid}_${md5_8(e.messageId)}.json`;
    });

    const since = new Date(T0 - NEW_N * 60 * 60 * 1000).toISOString();
    const got = await ei._fetchRecentEmails(since, LIMIT);

    expect(got.length).toBe(NEW_N);
    const ids = got.map((e) => e.gmailId).sort();
    expect(ids).toEqual(
      emails
        .slice(0, NEW_N)
        .map((e) => e.gmailId)
        .sort(),
    );
  });

  // TREATMENT — the user-facing symptom: getSmartSummary reports "no emails"
  // (or under-reports) although NEW_N emails sit inside the window.
  it("treatment: getSmartSummary sees the emails inside the window", async () => {
    const emails = buildEmails();
    seed(ei._archive, emails, (e) => {
      const i = Number(e.gmailId.slice(3));
      const uid = String(TOTAL - i).padStart(4, "0");
      return `email_imap_${uid}_${md5_8(e.messageId)}.json`;
    });

    const since = new Date(T0 - NEW_N * 60 * 60 * 1000).toISOString();
    const res = await ei.getSmartSummary({ since, limit: LIMIT });

    expect(res.success).toBe(true);
    expect(res.emails.length).toBe(NEW_N);
  });
});
