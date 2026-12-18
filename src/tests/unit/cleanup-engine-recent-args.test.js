/**
 * Bug: cleanup-engine._recentEmails() passes `{ days, limit }` as a single object
 * into EmailIntelligence._fetchRecentEmails(since, limit, opts), whose first
 * parameter is a date string. So `since` becomes an object and `limit` is
 * undefined.
 *
 * The first branch (`_fetchAllEmails`) does not exist on the real
 * EmailIntelligence singleton — only wave4-cleanup.test.js mocks it — so in
 * production every call takes the second branch with the wrong argument shape.
 *
 * This test wires the REAL EmailIntelligence prototype method onto the
 * intelligence object (no _fetchAllEmails stub), the same wiring production
 * uses, and asserts cleanup still sees the archived mail.
 */
const fs = require("fs");
const os = require("os");
const path = require("path");

const { CleanupEngine } = require("../../email/cleanup-engine");
const EmailIntelligence = require("../../email/email-intelligence");

function mkEmail(o) {
  return {
    type: "email",
    direction: "received",
    gmailId: "g" + o.n,
    messageId: "<m" + o.n + "@t>",
    subject: "msg " + o.n,
    from: "news@example.com",
    to: ["me@test.com"],
    date: new Date(Date.now() - o.ageHours * 3600000).toISOString(),
    textBody: "hello " + o.n,
    snippet: "hello " + o.n,
    listUnsubscribe: "<https://example.com/u?i=" + o.n + ">",
  };
}

/** Real EmailIntelligence singleton shape, but reading a throwaway archive dir. */
function makeIntelligence(archiveDir) {
  const intel = Object.create(EmailIntelligence);
  intel._emailArchiveDir = archiveDir;
  return intel;
}

describe("cleanup-engine._recentEmails argument shape (production wiring)", () => {
  let tmp, archiveDir, snoozeFile;

  beforeEach(() => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), "w4args-"));
    archiveDir = path.join(tmp, "archive");
    fs.mkdirSync(archiveDir);
    snoozeFile = path.join(tmp, "snooze.json");
  });

  afterEach(() => {
    fs.rmSync(tmp, { recursive: true, force: true });
  });

  function writeArchive(emails) {
    emails.forEach((e, i) => {
      // real sync filename shape: listing order is unrelated to the date header
      const file = path.join(
        archiveDir,
        "email_imap_" + String(9000 - i) + "_" + i.toString(16).padStart(4, "0") + ".json",
      );
      fs.writeFileSync(file, JSON.stringify(e));
    });
  }

  test("fixture self-check: the real prototype method is reachable through the singleton", () => {
    expect(typeof EmailIntelligence._fetchRecentEmails).toBe("function");
    expect(typeof EmailIntelligence._fetchAllEmails).toBe("undefined");
  });

  test("scanUnsubscribes sees recent mail when wired to the real _fetchRecentEmails", async () => {
    writeArchive([mkEmail({ n: 1, ageHours: 1 }), mkEmail({ n: 2, ageHours: 2 }), mkEmail({ n: 3, ageHours: 3 })]);

    const engine = new CleanupEngine({
      logger: { info() {}, warn() {}, error() {}, debug() {} },
      intelligence: makeIntelligence(archiveDir),
      snoozeFile,
    });

    const scan = await engine.scanUnsubscribes({ days: 365, limit: 2000 });

    const seen = scan.senders
      ? scan.senders.length
      : scan.candidates
        ? scan.candidates.length
        : Object.keys(scan).length;
    expect(seen).toBeGreaterThan(0);
  });

  test("planBulkArchive sees recent mail when wired to the real _fetchRecentEmails", async () => {
    writeArchive([
      mkEmail({ n: 4, ageHours: 1, extra: { from: "deals@shop.example", subject: "50% off everything this week" } }),
    ]);

    const engine = new CleanupEngine({
      logger: { info() {}, warn() {}, error() {}, debug() {} },
      intelligence: makeIntelligence(archiveDir),
      snoozeFile,
    });

    const plan = await engine.planBulkArchive({ days: 365, limit: 2000 });

    const groups = plan.groups ? plan.groups.length : Object.keys(plan).length;
    expect(groups).toBeGreaterThan(0);
  });
});
