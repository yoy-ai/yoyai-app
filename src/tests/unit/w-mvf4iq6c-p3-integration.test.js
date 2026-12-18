/**
 * m-mvf4iq6c P3 — attachment pipeline integration tests.
 * Covers: gmail-sync._persistAttachments (persist sidecar + extract text,
 * fail-soft), email-intelligence keyword search over attachmentText
 * (incl. CJK), email-semantic corpus inclusion + budget discipline.
 *
 * READ-ONLY: no IMAP connections, no mail mutation — pure local fixtures.
 */

import { describe, it, expect, beforeEach } from "vitest";
const fs = require("fs");
const path = require("path");
const os = require("os");
const { mockVec } = require("./helpers/mock-vec");

// gmail-sync pulls imapflow/mailparser at module scope — skip gracefully if
// the environment lacks them rather than failing the whole suite.
const hasGmailSync = (() => {
  try {
    require("../../email/gmail-sync");
    return true;
  } catch (_) {
    return false;
  }
})();

function createEmailIntelligence() {
  delete require.cache[require.resolve("../../email/email-intelligence")];
  const EmailIntelligence = require("../../email/email-intelligence").constructor;
  return new EmailIntelligence();
}

function mkTemp(sub) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "mvf4iq6c-p3-"));
  const out = path.join(dir, sub || "out");
  fs.mkdirSync(out, { recursive: true });
  return { dir, out };
}

// ── gmail-sync: persist + extract ─────────────────────────────────────
describe.skipIf(!hasGmailSync)("P3 gmail-sync._persistAttachments", () => {
  const { gmailSync } = require("../../email/gmail-sync");
  const helper = gmailSync._persistAttachments.bind(gmailSync);

  it("persists attachment sidecar and extracts text into attachmentText", async () => {
    const { out } = mkTemp();
    const secret = "Warrandyte bridge quote totals 45200 dollars";
    const parsed = {
      attachments: [{ filename: "quote.txt", contentType: "text/plain", content: Buffer.from(secret) }],
    };
    const emailJson = { messageId: "<p3-1@x>", subject: "Quote attached" };
    const res = await helper(parsed, emailJson, out);

    expect(res).toBe(emailJson);
    expect(res.attachments[0].filename).toBe("quote.txt");
    expect(typeof res.attachments[0].savedPath).toBe("string");
    expect(res.attachments[0].savedPath.length).toBeGreaterThan(0);
    // sidecar actually exists on disk (downloadable offline)
    const onDisk = path.join(out, res.attachments[0].savedPath);
    expect(fs.existsSync(onDisk)).toBe(true);
    expect(fs.readFileSync(onDisk, "utf-8")).toContain("45200");
    // extracted text searchable
    expect(String(res.attachmentText)).toContain("Warrandyte");
  });

  it("is idempotent for identical content (digest-named sidecars)", async () => {
    const { out } = mkTemp();
    const mkParsed = () => ({
      attachments: [{ filename: "same.txt", contentType: "text/plain", content: Buffer.from("stable") }],
    });
    const a = await helper(mkParsed(), { messageId: "<p3-2@x>" }, out);
    const b = await helper(mkParsed(), { messageId: "<p3-2@x>" }, out);
    expect(a.attachments[0].savedPath).toBe(b.attachments[0].savedPath);
  });

  it("fail-soft: no attachments / unknown binary → no attachmentText, no throw", async () => {
    const { out } = mkTemp();
    const untouched = await helper({}, { messageId: "<p3-3@x>" }, out);
    expect(untouched).toEqual({ messageId: "<p3-3@x>" });

    const bin = await helper(
      {
        attachments: [
          { filename: "blob.bin", contentType: "application/octet-stream", content: Buffer.from([0, 1, 2, 3]) },
        ],
      },
      { messageId: "<p3-4@x>", subject: "s" },
      out,
    );
    expect(bin.attachmentText).toBeUndefined(); // extractor skips binary
    expect(bin.attachments[0].savedPath).toBeTruthy(); // sidecar still saved
  });
});

// ── email-intelligence: keyword search over attachmentText ────────────
describe("P3 email-intelligence search includes attachmentText", () => {
  let ei, temp;
  beforeEach(() => {
    temp = mkTemp("email-archive");
    ei = createEmailIntelligence();
    ei.init({ dataDir: temp.dir, config: {} });
    ei._emailArchiveDir = temp.dir;
    fs.writeFileSync(
      path.join(temp.dir, "m1.json"),
      JSON.stringify({
        messageId: "<att-1@x>",
        subject: "Invoice attached",
        from: "a@b.com",
        to: ["me@x.com"],
        date: "2026-10-24T01:00:00Z",
        snippet: "please review",
        attachmentText: "The Maroubra seawall defect report lists stage 3 cracking",
      }),
    );
    fs.writeFileSync(
      path.join(temp.dir, "m2.json"),
      JSON.stringify({
        messageId: "<att-2@x>",
        subject: "稅務文件",
        from: "c@d.com",
        to: ["me@x.com"],
        date: "2026-10-24T02:00:00Z",
        snippet: "見附件",
        attachmentText: "附加稅務評估已完成 請確認折舊表",
      }),
    );
  });

  it("finds emails whose ONLY match lives in attachmentText (EN)", async () => {
    const r = await ei.searchEmails("seawall");
    expect(r.success).toBe(true);
    expect(r.emails.length).toBe(1);
    expect(r.emails[0].id).toBe("<att-1@x>");
  });

  it("finds CJK matches inside attachmentText (多語言)", async () => {
    const r = await ei.searchEmails("稅務評估");
    expect(r.success).toBe(true);
    expect(r.emails.length).toBe(1);
    expect(r.emails[0].id).toBe("<att-2@x>");
  });
});

// ── email-semantic: corpus inclusion + budget discipline ──────────────
describe("P3 email-semantic corpus includes attachmentText", () => {
  function buildSem(emails) {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "mvf4iq6c-sem-"));
    const archiveDir = path.join(tmp, "archive");
    fs.mkdirSync(archiveDir, { recursive: true });
    emails.forEach((e, i) => fs.writeFileSync(path.join(archiveDir, `m${i}.json`), JSON.stringify(e)));
    const intel = { _emailArchiveDir: archiveDir };
    const sem = new (require("../../email/email-semantic").EmailSemantic)({
      intelligence: intel,
      log: { info() {}, warn() {}, error() {} },
    });
    sem.setEmbedder({
      async initialize() {},
      async embedBatch(ts) {
        return ts.map(mockVec);
      },
    });
    sem.setCacheDir(path.join(tmp, "cache"));
    return { sem, tmp };
  }

  it("ranks a hit that only exists in attachmentText", async () => {
    const { sem } = buildSem([
      {
        id: "b1",
        subject: "Docs",
        from: "x@y.com",
        snippet: "see attachment",
        date: "2026-10-20T00:00:00Z",
        attachmentText: "Pambula aerodrome hangar lease schedule",
      },
      { id: "b2", subject: "Other", from: "z@y.com", snippet: "lunch plans", date: "2026-10-21T00:00:00Z" },
    ]);
    const r = await sem.search("aerodrome hangar lease");
    expect(r).not.toBeNull();
    expect(r.success).toBe(true);
    expect(r.emails.some((e) => e.subject === "Docs")).toBe(true);
  });

  it("corpus: includes modest attachmentText, and a huge one cannot blow the budget", () => {
    const { sem } = buildSem([]);
    // modest attachment text lands in the corpus verbatim
    const withAtt = sem._emailToText({
      subject: "s",
      from: "f",
      attachments: [{ filename: "a.pdf" }],
      attachmentText: "hangar lease schedule",
      textBody: "body words",
    });
    expect(withAtt).toContain("hangar lease schedule");
    // 50k chars of attachment text: corpus stays within the embed budget
    const huge = sem._emailToText({
      subject: "s",
      from: "f",
      attachments: [{ filename: "a.pdf" }],
      attachmentText: "y".repeat(50000),
      textBody: "body words",
    });
    expect(huge.length).toBeLessThanOrEqual(2048); // EMBED_TEXT_BUDGET (default 1200) + safe slack
  });
});
