import { mkTmpDir } from "../helpers/tmp-dir.js";
/**
 * Email archive storage budget — a backfill must never fill the user's disk.
 * Covers: oversized attachment sidecars are skipped (metadata only), normal
 * attachments count toward the per-run byte counter, and _persistImapMessage
 * stops writing (results.budgetExhausted) once the run budget is spent.
 * Read-only: temp fixtures only, no network.
 */
const fs = require("fs");
const path = require("path");

let gmailSync = null;

function freshGmailSync() {
  delete require.cache[require.resolve("../../email/gmail-sync")];
  ({ gmailSync } = require("../../email/gmail-sync"));
  return gmailSync;
}

const tmpDir = () => mkTmpDir("budget-");
const TEN_MB_PLUS_1 = 10 * 1024 * 1024 + 1;

describe("email archive storage budget (gmail-sync)", () => {
  test("oversized attachment is not written to disk (skipped: too-large)", async () => {
    const g = freshGmailSync();
    const out = tmpDir();
    const big = Buffer.alloc(TEN_MB_PLUS_1, 1);
    const parsed = {
      attachments: [{ filename: "huge.bin", contentType: "application/octet-stream", content: big }],
    };
    const emailJson = { messageId: "<big@x>", subject: "Big", attachments: [] };
    await g._persistAttachments(parsed, emailJson, out);
    expect(emailJson.attachments.length).toBe(1);
    expect(emailJson.attachments[0].savedPath).toBe("");
    expect(emailJson.attachments[0].skipped).toBe("too-large");
    const attDir = path.join(out, "attachments");
    const written = fs.existsSync(attDir) ? fs.readdirSync(attDir).length : 0;
    expect(written).toBe(0);
    expect(emailJson.attachmentText).toBeUndefined();
  });

  test("normal attachment counts toward the per-run byte counter", async () => {
    const g = freshGmailSync();
    g._runBytes = 0;
    const out = tmpDir();
    const parsed = {
      attachments: [{ filename: "note.txt", contentType: "text/plain", content: Buffer.from("budget counter marker") }],
    };
    const emailJson = { messageId: "<cnt@x>", subject: "Cnt", attachments: [] };
    await g._persistAttachments(parsed, emailJson, out);
    expect(emailJson.attachments[0].savedPath).toBeTruthy();
    expect(g._runBytes).toBeGreaterThan(0);
  });

  test("_persistImapMessage sets results.budgetExhausted when the run budget is spent", async () => {
    const g = freshGmailSync();
    const out = tmpDir();
    g._runBytes = 1024 * 1024 * 1024; // budget already spent
    const raw = Buffer.from(
      "From: a@b\r\nTo: c@d\r\nSubject: Budget probe\r\nMessage-ID: <budget-probe@x>\r\n\r\nhello body",
    );
    const client = {
      fetchOne: async () => ({
        source: raw,
        envelope: { messageId: "<budget-probe@x>", subject: "Budget probe" },
        flags: new Set(),
        labels: new Set(),
      }),
    };
    const folderResult = { folder: "INBOX", processed: 0, skipped: 0 };
    const results = { processed: 0, skipped: 0, errors: 0, folders: [] };
    await g._persistImapMessage(
      client,
      { uid: 999, envelope: { messageId: "<budget-probe@x>", subject: "Budget probe" } },
      out,
      folderResult,
      results,
    );
    expect(results.budgetExhausted).toBe(true);
    expect(folderResult.processed).toBe(0);
    expect(fs.readdirSync(out).filter((f) => f.startsWith("email_imap_")).length).toBe(0);
  });
});
