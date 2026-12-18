/**
 * email-intelligence silent-catch observability pins (Eric Chan, 2026-11-09)
 *
 * The W1109 sweep made all 10 audit-flagged EMPTY/SILENT catches in
 * src/email/email-intelligence.js observable (logger.debug) with zero contract
 * change: every failure path keeps its fail-open behaviour (skip the bad file /
 * fall back to keyword search / fall back to emailArchive).
 *
 * These pins guard BOTH halves:
 *   1. no catch may be deleted or re-silenced (AST parity with the audit rule),
 *   2. a malformed archive entry or a dead semantic layer must NOT abort the
 *      mailbox read — the user still gets results, plus a debug trail.
 *
 * NOTE: CommonJS on purpose — the production module snapshots `require("fs")`
 * and the logger at load time, so the test monkey-patches the same module
 * instances rather than an ESM copy.
 */
const fs = require("fs");
const os = require("os");
const path = require("path");
const espree = require("espree");

const SRC_PATH = path.resolve(__dirname, "../../email/email-intelligence.js");
const SRC = fs.readFileSync(SRC_PATH, "utf-8");
const logger = require("../../runtime/logger.js");
const emailIntelligence = require("../../email/email-intelligence.js");

// Same sentinel vocabulary as scripts/audit-silent-catch.cjs (L187).
const SENTINEL_RE = /rethrow:|intentional|expected|not an error|best-effort|optional|cleanup|non-fatal|safe to ignore/i;
const HANDLER_MEMBERS = new Set([
  "log",
  "warn",
  "error",
  "info",
  "debug",
  "trace",
  "fatal",
  "verbose",
  "emit",
  "reject",
  "report",
  "capture",
  "track",
  "notify",
  "showToast",
  "handleError",
  "onError",
  "alert",
]);

function collectCatchClauses() {
  const ast = espree.parse(SRC, { ecmaVersion: "latest", sourceType: "script", range: true, comment: true });
  const comments = ast.comments || [];
  const catches = [];
  (function walk(node) {
    if (!node || typeof node !== "object") return;
    if (node.type === "CatchClause") catches.push(node);
    for (const key of Object.keys(node)) {
      if (key === "comments") continue;
      const child = node[key];
      if (Array.isArray(child)) child.forEach(walk);
      else if (child && typeof child === "object" && child.type) walk(child);
    }
  })(ast);
  return { catches, comments };
}

function catchHasHandler(clause, comments) {
  const body = clause.body && clause.body.body ? clause.body.body : [];
  if (body.length === 0) {
    const inner = comments.filter((c) => c.range[0] >= clause.range[0] && c.range[1] <= clause.range[1]);
    return inner.some((c) => SENTINEL_RE.test(c.value));
  }
  let handled = false;
  (function walk(node) {
    if (!node || typeof node !== "object" || handled) return;
    if (node.type === "CallExpression") {
      const c = node.callee;
      if (c && c.type === "MemberExpression" && c.property && HANDLER_MEMBERS.has(c.property.name)) handled = true;
      if (c && c.type === "Identifier" && HANDLER_MEMBERS.has(c.name)) handled = true;
    }
    if (node.type === "ThrowStatement" || node.type === "ReturnStatement") handled = true;
    if (node.type === "ContinueStatement" || node.type === "BreakStatement") handled = true;
    for (const key of Object.keys(node)) {
      const child = node[key];
      if (Array.isArray(child)) child.forEach(walk);
      else if (child && typeof child === "object" && child.type) walk(child);
    }
  })(clause.body);
  if (handled) return true;
  const inner = comments.filter((c) => c.range[0] >= clause.range[0] && c.range[1] <= clause.range[1]);
  return inner.some((c) => SENTINEL_RE.test(c.value));
}

function debugSpy() {
  const lines = [];
  const orig = logger.debug;
  logger.debug = (...args) => lines.push(args.map(String).join(" "));
  return { lines, restore: () => (logger.debug = orig) };
}

function makeArchive() {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), "ei-pin-"));
  fs.writeFileSync(
    path.join(dir, "valid.json"),
    JSON.stringify({
      subject: "Invoice 42",
      from: "alice@example.com",
      to: ["boss@example.com"],
      textBody: "Please review the invoice attached.",
      date: "2026-11-01T00:00:00.000Z",
    }),
  );
  fs.writeFileSync(path.join(dir, "broken.json"), "{ this is not json");
  return dir;
}

describe("email-intelligence silent-catch pins (W1109 sweep)", () => {
  let archiveDir;
  let spy;

  beforeEach(() => {
    archiveDir = makeArchive();
    spy = debugSpy();
    emailIntelligence.init({ dataDir: os.tmpdir(), config: {} });
    emailIntelligence._emailArchiveDir = archiveDir;
    emailIntelligence._kbSearchFn = null;
    emailIntelligence.setSemanticSearchFn(null);
  });

  afterEach(() => {
    spy.restore();
    try {
      fs.rmSync(archiveDir, { recursive: true, force: true });
    } catch {
      /* best-effort test cleanup */
    }
  });

  it("AST parity: all 15 catch clauses are acknowledged (none deleted, none re-silenced)", () => {
    const { catches, comments } = collectCatchClauses();
    expect(catches.length).toBe(15);
    const unhandled = catches.filter((c) => !catchHasHandler(c, comments));
    expect(unhandled.map((c) => c.loc.start.line)).toEqual([]);
  });

  it("malformed archive file is skipped with a debug trail; valid email still returned", async () => {
    const res = await emailIntelligence.searchEmails("invoice");
    expect(res.success).toBe(true);
    expect(res.source).toBe("file-scan");
    expect(res.emails).toHaveLength(1);
    expect(res.emails[0].subject).toBe("Invoice 42");
    expect(res.scanned).toBe(1); // broken.json did not abort the scan
    expect(spy.lines.some((l) => l.includes("skipped malformed archive email"))).toBe(true);
  });

  it("dead semantic layer falls back to keyword search and records the reason", async () => {
    emailIntelligence.setSemanticSearchFn(async () => {
      throw new Error("vector store down");
    });
    const res = await emailIntelligence.searchEmails("invoice");
    expect(res.success).toBe(true);
    expect(res.emails).toHaveLength(1);
    expect(spy.lines.some((l) => l.includes("semantic search unavailable"))).toBe(true);
  });

  it("contact insights survive a malformed file and log the skip", async () => {
    const res = await emailIntelligence.getContactInsights(["alice@example.com"]);
    expect(res.success).toBe(true);
    expect(res.insights["alice@example.com"].totalEmails).toBe(1);
    expect(spy.lines.some((l) => l.includes("contact-insight file skipped"))).toBe(true);
  });

  it("missing archive dir is still a clean empty result (no throw, no false trail)", async () => {
    emailIntelligence._emailArchiveDir = path.join(archiveDir, "does-not-exist");
    const res = await emailIntelligence.searchEmails("invoice");
    expect(res.success).toBe(true);
    expect(res.emails).toEqual([]);
    expect(res.note).toContain("No email archive found");
  });
});
