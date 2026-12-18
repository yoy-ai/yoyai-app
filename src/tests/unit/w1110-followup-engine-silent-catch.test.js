/**
 * W1110 pin test — followup-engine silent-catch observability (5 sites)
 * Lane: fix/followup-engine-silent-catch-w1110
 * Contract (Bible §5 degradation trails):
 *   1. Zero empty catches: every catch in followup-engine.js leaves a trail.
 *   2. 5 trail sites with FU_* tags: FU_STATE_PATH_RESOLVE_FAILED,
 *      FU_STATE_CORRUPT, FU_STATE_SAVE_FAILED, FU_ARCHIVE_DIR_READ_FAILED,
 *      FU_ARCHIVE_FILE_PARSE_FAILED.
 *   3. Redaction: trail carries e && e.message only — never the raw error object.
 *   4. Behavior unchanged: state fallbacks (null path → fresh state) and
 *      scan results identical when archive is healthy.
 * Behavior (real module, temp dirs, zero mocks — same rig as followup-engine.test.js):
 *   D1. corrupt followup-state.json → scan still works, FU_STATE_CORRUPT warned once.
 *   D2. malformed archive email → skipped, FU_ARCHIVE_FILE_PARSE_FAILED warned.
 *   D3. unreadable archive subdir → skipped, FU_ARCHIVE_DIR_READ_FAILED warned.
 *   D4. state save failure → FU_STATE_SAVE_FAILED warned via logger.
 *   D5. healthy path → zero FU_* warns (no trail noise).
 */
const fs = require("fs");
const path = require("path");
const os = require("os");

const SRC = fs.readFileSync(path.join(__dirname, "../../email/followup-engine.js"), "utf-8");
const { FollowupEngine } = require("../../email/followup-engine.js");
const logger = require("../../runtime/logger.js");

const ME = "me@x.com";

function captureWarns(fn) {
  const lines = [];
  const orig = logger.warn;
  logger.warn = (msg) => lines.push(String(msg));
  try {
    fn();
  } finally {
    logger.warn = orig;
  }
  return lines;
}

function makeEngine(dir) {
  const cfg = { emailMemory: { email: ME }, emailAccounts: [], emailIntelligence: {} };
  return new FollowupEngine({ getEmailArchiveDir: () => dir, getConfig: () => cfg, dataDir: dir, log: () => {} });
}

function seedOne(dir, name, obj) {
  fs.writeFileSync(path.join(dir, name), typeof obj === "string" ? obj : JSON.stringify(obj));
}

describe("W1110 followup-engine silent-catch observability (contract)", () => {
  it("C1: no empty catch — every catch leaves a trail", () => {
    // regex census parity: `catch (_) {` with no warn/log inside = the bug we killed
    const emptyCatches = SRC.match(/catch\s*\(_\)\s*\{\s*\}/g) || [];
    expect(emptyCatches.length).toBe(0);
  });

  it("C2: exactly 5 FU_* trail sites in source", () => {
    const tags = SRC.match(/FU_[A-Z_]+/g) || [];
    expect(new Set(tags)).toEqual(
      new Set([
        "FU_STATE_PATH_RESOLVE_FAILED",
        "FU_STATE_CORRUPT",
        "FU_STATE_SAVE_FAILED",
        "FU_ARCHIVE_DIR_READ_FAILED",
        "FU_ARCHIVE_FILE_PARSE_FAILED",
      ]),
    );
  });

  it("C3: trails are redacted — e && e.message pattern on every site", () => {
    const redacted = (SRC.match(/err=\$\{e && e\.message\}/g) || []).length;
    expect(redacted).toBe(5);
  });
});

describe("W1110 followup-engine silent-catch observability (behavior)", () => {
  let dir;
  const D = (d) => new Date(Date.now() - d * 86400000).toISOString();

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "fu-pin-"));
  });

  it("D1: corrupt state file → fresh start + FU_STATE_CORRUPT trail, scan still succeeds", () => {
    seedOne(dir, "followup-state.json", "{ this is not json");
    seedOne(dir, "e1.json", { from: ME, to: ["a@b.com"], subject: "Quote A", date: D(5), threadId: "t1" });
    const engine = makeEngine(dir);
    const warns = captureWarns(() => engine.scanFollowups({ force: true }));
    expect(warns.some((w) => w.includes("FU_STATE_CORRUPT"))).toBe(true);
  });

  it("D2: malformed archive email → skipped + FU_ARCHIVE_FILE_PARSE_FAILED trail", () => {
    seedOne(dir, "e1.json", { from: ME, to: ["a@b.com"], subject: "Quote A", date: D(5), threadId: "t1" });
    seedOne(dir, "e2.json", "{ not json at all");
    const engine = makeEngine(dir);
    const warns = captureWarns(() => {
      const r = engine.scanFollowups({ force: true });
      // healthy email still tracked — degradation did not kill the scan
      expect(r.followups.map((f) => f.subject)).toContain("Quote A");
    });
    expect(warns.some((w) => w.includes("FU_ARCHIVE_FILE_PARSE_FAILED") && w.includes("e2.json"))).toBe(true);
  });

  it("D3: unreadable archive subdir → skipped + FU_ARCHIVE_DIR_READ_FAILED trail", () => {
    const sub = path.join(dir, "sub");
    fs.mkdirSync(sub);
    seedOne(dir, "e1.json", { from: ME, to: ["a@b.com"], subject: "Quote A", date: D(5), threadId: "t1" });
    seedOne(sub, "e2.json", { from: ME, to: ["x@y.com"], subject: "Hidden", date: D(5), threadId: "t9" });
    fs.chmodSync(sub, 0o000);
    let warns;
    try {
      const engine = makeEngine(dir);
      warns = captureWarns(() => engine.scanFollowups({ force: true }));
    } finally {
      fs.chmodSync(sub, 0o755); // restore so tmp cleanup works
    }
    expect(warns.some((w) => w.includes("FU_ARCHIVE_DIR_READ_FAILED") && w.includes("sub"))).toBe(true);
  });

  it("D4: state save failure → FU_STATE_SAVE_FAILED trail (logger, not just noop _log)", () => {
    seedOne(dir, "e1.json", { from: ME, to: ["a@b.com"], subject: "Quote A", date: D(5), threadId: "t1" });
    const engine = makeEngine(dir);
    engine.scanFollowups({ force: true }); // initializes _state/_statePath
    const saved = engine._statePath;
    fs.rmSync(path.dirname(saved), { recursive: true, force: true });
    fs.mkdirSync(path.dirname(saved));
    fs.writeFileSync(saved, "dir-blocker"); // a FILE where the state dir file should be
    // point _statePath at a path whose parent is a file → mkdirSync fails → save fails
    engine._statePath = path.join(saved, "nested", "followup-state.json");
    const warns = captureWarns(() => engine.markDone("k1"));
    expect(warns.some((w) => w.includes("FU_STATE_SAVE_FAILED"))).toBe(true);
    expect(engine._state.done.k1).toBeTruthy(); // in-memory state still correct
  });

  it("D5: healthy path → zero FU_* trails (no noise)", () => {
    seedOne(dir, "e1.json", { from: ME, to: ["a@b.com"], subject: "Quote A", date: D(5), threadId: "t1" });
    const engine = makeEngine(dir);
    const warns = captureWarns(() => {
      engine.scanFollowups({ force: true });
      engine.markDone("some-key");
    });
    expect(warns.filter((w) => w.includes("FU_"))).toEqual([]);
  });
});
