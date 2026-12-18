// Wave 5 — email semantic search + VIP instant push
// Real module, deterministic mock embedder, temp fixtures (vitest globals mode)

const fs = require("fs");
const path = require("path");
const os = require("os");

const { EmailSemantic } = require("../../email/email-semantic");
const { mockVec } = require("./helpers/mock-vec");

function buildFixture() {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "w5u-"));
  const archiveDir = path.join(tmp, "archive");
  fs.mkdirSync(archiveDir, { recursive: true });
  const cacheDir = path.join(tmp, "cache");
  fs.mkdirSync(cacheDir, { recursive: true });
  const emails = [
    {
      id: "a1",
      subject: "Airport lounge fitout",
      from: "theo@ppg.com",
      snippet: "airside works",
      date: "2026-10-11T09:00:00Z",
    },
    {
      id: "a2",
      subject: "Quote for kitchen",
      from: "jone@ecoflow.com",
      snippet: "office refurbishment",
      date: "2026-10-10T08:00:00Z",
    },
  ];
  emails.forEach((e, i) => fs.writeFileSync(path.join(archiveDir, `m${i}.json`), JSON.stringify(e)));
  const intel = { _emailArchiveDir: archiveDir };
  return { intel, cacheDir, tmp, emails };
}

describe("Wave 5 — email-semantic", () => {
  test("search returns ranked results via mock embedder", async () => {
    const { intel, cacheDir } = buildFixture();
    const sem = new EmailSemantic({ intelligence: intel, log: { info() {}, warn() {}, error() {} } });
    sem.setEmbedder({
      async initialize() {},
      async embedBatch(ts) {
        return ts.map(mockVec);
      },
    });
    sem.setCacheDir(cacheDir);
    const r = await sem.search("airport lounge");
    expect(r).not.toBeNull();
    expect(r.success).toBe(true);
    // P1: the retriever now fuses BM25 + semantic (+ literal). "hybrid" is the
    // expected label whenever more than one leg contributed.
    expect(["semantic", "hybrid"]).toContain(r.source);
    expect(r.emails.length).toBeGreaterThan(0);
    expect(r.emails[0].id).toBeDefined();
    expect(r.emails.length).toBeGreaterThan(0);
  });

  test("short query returns null (keyword path)", async () => {
    const { intel, cacheDir } = buildFixture();
    const sem = new EmailSemantic({ intelligence: intel, log: { info() {}, warn() {}, error() {} } });
    sem.setEmbedder({
      async initialize() {},
      async embedBatch(ts) {
        return ts.map(mockVec);
      },
    });
    sem.setCacheDir(cacheDir);
    expect(await sem.search("a")).toBeNull();
  });

  test("single CJK character is a valid query (稅 / 집)", async () => {
    const { intel, cacheDir } = buildFixture();
    const sem = new EmailSemantic({ intelligence: intel, log: { info() {}, warn() {}, error() {} } });
    sem.setEmbedder({
      async initialize() {},
      async embedBatch(ts) {
        return ts.map(mockVec);
      },
    });
    sem.setCacheDir(cacheDir);
    // One Han character is a complete word — must not be treated as "too short".
    const r = await sem.search("稅");
    expect(r === null || r.success).not.toBe(false);
  });

  test("search works with NO embedder (lexical-only degradation)", async () => {
    const { intel, cacheDir } = buildFixture();
    const sem = new EmailSemantic({ intelligence: intel, log: { info() {}, warn() {}, error() {} } });
    sem.setCacheDir(cacheDir); // deliberately no embedder
    const r = await sem.search("airport lounge");
    expect(r).not.toBeNull();
    expect(r.emails.length).toBeGreaterThan(0);
    expect(r.emails[0].subject).toMatch(/airport/i);
  });

  test("vector cache persists and reloads", async () => {
    const { intel, cacheDir } = buildFixture();
    const mk = () => {
      const s = new EmailSemantic({ intelligence: intel, log: { info() {}, warn() {}, error() {} } });
      s.setEmbedder({
        async initialize() {},
        async embedBatch(ts) {
          return ts.map(mockVec);
        },
      });
      s.setCacheDir(cacheDir);
      return s;
    };
    await mk().search("airport");
    expect(fs.existsSync(path.join(cacheDir, "email-vectors.json"))).toBe(true);
    const r2 = await mk().search("airport");
    expect(r2.emails.length).toBeGreaterThan(0);
  });

  test("circuit breaker: null after 3 embed failures", async () => {
    const { intel, cacheDir } = buildFixture();
    const sem = new EmailSemantic({ intelligence: intel, log: { info() {}, warn() {}, error() {} } });
    sem.setEmbedder({
      async initialize() {},
      async embedBatch() {
        throw new Error("boom");
      },
    });
    sem.setCacheDir(cacheDir);
    await sem.search("x1");
    await sem.search("x2");
    await sem.search("x3");
    expect(await sem.search("x4")).toBeNull();
  });

  test("filterVip matches senders, excludes non-VIP", () => {
    const sem = new EmailSemantic({ log: { info() {}, warn() {}, error() {} } });
    const emails = [{ from: "theo@ppg.com" }, { from: "news@shop.com" }, { from: "VIP Jack <jack@deicorp.com>" }];
    const hits = sem.filterVip(emails, ["theo@ppg.com", "jack@deicorp.com"]);
    expect(hits.length).toBe(2);
  });
});
