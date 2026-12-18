import { mkTmpDir } from "../helpers/tmp-dir.js";
/**
 * m-mvf4iq6c P3 step 2 — attachment pipeline wiring tests.
 * Covers: _persistAttachments (sidecar files + attachmentText + fail-soft),
 * attachmentText flowing into the hybrid search corpus (BM25 + literal + embed),
 * and the email-intelligence keyword scan corpus.
 * Read-only: no network, no IMAP, temp fixtures only.
 */
const fs = require("fs");
const path = require("path");
const os = require("os");
const { mockVec } = require("./helpers/mock-vec");

let gmailSync = null;

function freshGmailSync() {
  delete require.cache[require.resolve("../../email/gmail-sync")];
  ({ gmailSync } = require("../../email/gmail-sync"));
  return gmailSync;
}

const tmpDir = () => mkTmpDir("p3wire-");

describe("m-mvf4iq6c P3 wiring — gmail-sync _persistAttachments", () => {
  test("saves raw sidecar file (downloadable) and extracts attachmentText", async () => {
    const g = freshGmailSync();
    const out = tmpDir();
    const parsed = {
      attachments: [
        {
          filename: "spec.txt",
          contentType: "text/plain",
          content: Buffer.from("q7x hydro schedule inside attachment"),
        },
      ],
    };
    const emailJson = { messageId: "<m1@x>", subject: "Docs", uid: 5, attachments: [] };
    const res = await g._persistAttachments(parsed, emailJson, out);
    expect(res).toBe(emailJson);
    expect(emailJson.attachments.length).toBe(1);
    expect(emailJson.attachments[0].savedPath).toBeTruthy();
    const abs = path.join(out, emailJson.attachments[0].savedPath);
    expect(fs.existsSync(abs)).toBe(true);
    // downloadable = raw bytes on disk, byte-identical
    expect(fs.readFileSync(abs).toString()).toBe("q7x hydro schedule inside attachment");
    expect(emailJson.attachmentText).toContain("q7x");
  });

  test("fail-soft: corrupt PDF attachment never throws, other attachments still extracted", async () => {
    const g = freshGmailSync();
    const out = tmpDir();
    const parsed = {
      attachments: [
        { filename: "broken.pdf", contentType: "application/pdf", content: Buffer.from("%PDF-not-really-a-pdf") },
        { filename: "note.txt", contentType: "text/plain", content: Buffer.from("clean marker zz9") },
      ],
    };
    const emailJson = { messageId: "<m2@x>", subject: "S", attachments: [] };
    await expect(g._persistAttachments(parsed, emailJson, out)).resolves.toBe(emailJson);
    expect(emailJson.attachmentText).toContain("zz9");
    expect(emailJson.attachments.length).toBe(2);
  });

  test("fail-soft: parsed=null returns emailJson untouched", async () => {
    const g = freshGmailSync();
    const emailJson = { subject: "x" };
    await expect(g._persistAttachments(null, emailJson, tmpDir())).resolves.toBe(emailJson);
    expect(emailJson.attachmentText).toBeUndefined();
  });

  test("duplicate content is idempotent (no duplicate sidecar, no throw)", async () => {
    const g = freshGmailSync();
    const out = tmpDir();
    const buf = Buffer.from("same bytes");
    const mk = () => ({
      attachments: [{ filename: "a.txt", contentType: "text/plain", content: Buffer.from(buf) }],
    });
    const e1 = { messageId: "<d1@x>", attachments: [] };
    const e2 = { messageId: "<d2@x>", attachments: [] };
    await g._persistAttachments(mk(), e1, out);
    await expect(g._persistAttachments(mk(), e2, out)).resolves.toBe(e2);
    const attDir = path.join(out, "attachments");
    const files = fs.readdirSync(attDir);
    expect(files.length).toBe(2); // one per distinct messageId prefix
  });
});

describe("m-mvf4iq6c P3 wiring — attachmentText in hybrid search corpus", () => {
  const { EmailSemantic } = require("../../email/email-semantic");
  const log = { info() {}, warn() {}, error() {} };

  function buildFixture() {
    const tmp = tmpDir();
    const archiveDir = path.join(tmp, "archive");
    fs.mkdirSync(archiveDir, { recursive: true });
    // m0: body says nothing about the topic — the ONLY signal is attachmentText
    fs.writeFileSync(
      path.join(archiveDir, "m0.json"),
      JSON.stringify({
        id: "a1",
        subject: "Lunch menu",
        from: "a@x.com",
        textBody: "sandwiches and coffee",
        date: "2026-10-11T09:00:00Z",
        attachmentText: "hydro excavation depth schedule v9 buried in the spec attachment",
      }),
    );
    // m1: no attachment
    fs.writeFileSync(
      path.join(archiveDir, "m1.json"),
      JSON.stringify({
        id: "a2",
        subject: "Quote for kitchen",
        from: "b@x.com",
        textBody: "office refurbishment",
        date: "2026-10-10T08:00:00Z",
      }),
    );
    const cacheDir = path.join(tmp, "cache");
    fs.mkdirSync(cacheDir, { recursive: true });
    return { intel: { _emailArchiveDir: archiveDir }, cacheDir };
  }

  test("BM25 leg hits content that exists ONLY inside attachmentText", async () => {
    const { intel, cacheDir } = buildFixture();
    const sem = new EmailSemantic({ intelligence: intel, log });
    sem.setEmbedder({
      async initialize() {},
      async embedBatch(ts) {
        return ts.map(mockVec);
      },
    });
    sem.setCacheDir(cacheDir);
    const r = await sem.search("hydro excavation");
    expect(r).not.toBeNull();
    expect(r.success).toBe(true);
    expect(r.emails.length).toBeGreaterThan(0);
    expect(r.emails[0].id).toBe("a1");
  });

  test("literal leg matches a phrase inside attachmentText", async () => {
    const { intel, cacheDir } = buildFixture();
    const sem = new EmailSemantic({ intelligence: intel, log });
    sem.setEmbedder({
      async initialize() {},
      async embedBatch(ts) {
        return ts.map(mockVec);
      },
    });
    sem.setCacheDir(cacheDir);
    const r = await sem.search('"depth schedule"');
    expect(r).not.toBeNull();
    expect(r.success).toBe(true);
    expect(r.emails.some((e) => e.id === "a1")).toBe(true);
  });

  test("embed text budget still holds with huge attachmentText", () => {
    const { intel } = buildFixture();
    const sem = new EmailSemantic({ intelligence: intel, log });
    const e = {
      subject: "s",
      from: "f@x.com",
      to: ["t@x.com"],
      textBody: "body",
      attachments: [{ filename: "big.pdf" }],
      attachmentText: "z".repeat(6000),
    };
    const text = sem._emailToText(e);
    expect(text.length).toBeLessThanOrEqual(1200);
  });
});

describe("m-mvf4iq6c P3 wiring — email-intelligence keyword scan", () => {
  const EmailIntelligence = require("../../email/email-intelligence").constructor;

  test("searchEmails finds a term that exists only in attachmentText", async () => {
    const ei = new EmailIntelligence();
    const tmp = tmpDir();
    ei.init({ dataDir: tmp, config: {} });
    fs.writeFileSync(
      path.join(tmp, "e1.json"),
      JSON.stringify({
        id: "k1",
        subject: "hello",
        from: "c@x.com",
        to: ["d@x.com"],
        textBody: "plain body",
        snippet: "plain body",
        attachmentText: "unobtainium widget spec sheet attached",
      }),
    );
    ei._emailArchiveDir = tmp;
    const r = await ei.searchEmails("unobtainium");
    expect(r.success).toBe(true);
    expect(r.emails.length).toBeGreaterThan(0);
    expect(r.emails[0].id).toBe("k1");
  });
});
