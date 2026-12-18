/**
 * p2-21-read-file-enoeent-suggester.test.js — [P2-21 2026-10-27]
 *
 * Fleet evidence (14h audit 2026-10-27): 12× read_file missing-file across 5
 * agents; GraceRoy read sites/litecohospitality.json twice while the real file
 * was sites/litecohospitality.com.au.json (guessed name, blind retry).
 * Fix: on ENOENT, _readFile suggests near-matches (same-stem/prefix/substring)
 * from the same directory so the next call lands. Non-ENOENT errors unchanged;
 * suggestion is best-effort (unreadable dir → plain original error).
 */

const os = require("os");
const path = require("path");
const fs = require("fs");
const { ToolExecutor } = require("../../tool-executor");

const TMP = path.join(os.tmpdir(), "p2-21-enoeent");
const DATA = path.join(TMP, "data");
const CREDS = path.join(DATA, "profile", "credentials", "sites");

async function read(p) {
  const ex = new ToolExecutor({ dataDir: DATA });
  return ex._caseDesktopCoreFamily("read_file", { path: p });
}

describe("P2-21 — read_file ENOENT near-match suggester", () => {
  beforeAll(() => {
    fs.mkdirSync(CREDS, { recursive: true });
    fs.writeFileSync(path.join(CREDS, "litecohospitality.com.au.json"), "{}");
    fs.writeFileSync(path.join(CREDS, "liteco.com.au.json"), "{}");
    fs.writeFileSync(path.join(CREDS, "github.com.json"), "{}");
    fs.writeFileSync(path.join(CREDS, "unrelated.txt"), "x");
  });

  test("guessed prefix name → suggests the real full-domain file (GraceRoy fleet case)", async () => {
    const r = await read(path.join(CREDS, "litecohospitality.json"));
    expect(r.success).toBe(false);
    expect(r.error).toContain("did you mean");
    expect(r.error).toContain("litecohospitality.com.au.json");
    expect(r.error).toContain(CREDS);
  });

  test("missing extension → suggests same-stem file with extension", async () => {
    const r = await read(path.join(CREDS, "liteco.com.au"));
    expect(r.success).toBe(false);
    expect(r.error).toContain("liteco.com.au.json");
  });

  test("unrelated missing name → ENOENT without noise suggestions (short stems don't substring-match)", async () => {
    const r = await read(path.join(CREDS, "zzz.json"));
    expect(r.success).toBe(false);
    expect(r.error).not.toContain("did you mean");
  });

  test("directory itself missing (inside dataDir) → plain original error, no throw", async () => {
    const r = await read(path.join(DATA, "no-such-dir", "x.json"));
    expect(r.success).toBe(false);
    expect(r.error).toMatch(/no such file/i);
    expect(r.error).not.toContain("did you mean");
  });

  test("success path untouched (exact file reads normally)", async () => {
    const r = await read(path.join(CREDS, "github.com.json"));
    expect(r.success).toBe(true);
    expect(r.content).toBe("{}");
  });
});
