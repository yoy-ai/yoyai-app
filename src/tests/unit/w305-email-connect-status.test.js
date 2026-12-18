// w305-email-connect-status.test.js — contract guards for W305.
// Same discipline as w123-social-signin.test.js: real-data only, never lie,
// never touch pinned internals, never throw, idempotent output.
const path = require("path");
const fs = require("fs");
const { execFileSync } = require("child_process");

const ROOT = path.join(__dirname, "..", "..", "..");
const W305 = path.join(ROOT, "src", "renderer", "js", "w305-email-connect-status.js");
const INDEX = path.join(ROOT, "src", "renderer", "index.html");

describe("W305 — email connect status enrichment", () => {
  const src = fs.readFileSync(W305, "utf8");

  test("G1: file parses (node --check)", () => {
    expect(() => execFileSync("node", ["--check", W305], { timeout: 120000, stdio: "pipe" })).not.toThrow();
  });

  test("G2: loaded LAST in index.html — after social-signin.js (W123 precedent)", () => {
    const html = fs.readFileSync(INDEX, "utf8");
    expect(html).toContain("w305-email-connect-status.js");
    const w305pos = html.indexOf("w305-email-connect-status.js");
    const w123pos = html.indexOf("social-signin.js");
    expect(w305pos).toBeGreaterThan(w123pos);
  });

  test("G3: REAL DATA ONLY — uses existing emailSync bridge, no network, no invented fetch", () => {
    expect(src).toContain("emailSync");
    expect(src).not.toMatch(/fetch\(|XMLHttpRequest|http:\/\/|https:\/\//);
  });

  test("G4: NEVER LIE — 'Not connected' passes through untouched", () => {
    expect(src).toMatch(/not connected/i);
    expect(src).toMatch(/delete el\.dataset\.w305/);
  });

  test("G5: NO MONKEY-PATCHING of pinned internals (r101/r120 byte-exact zone)", () => {
    expect(src).not.toContain("updateConnectSummary");
    expect(src).not.toContain("connectState");
    expect(src).toContain("MutationObserver");
  });

  test("G6: IDEMPOTENT — enrich output icons are the skip markers", () => {
    expect(src).toContain("\\uD83D\\uDCE7"); // 📧
    expect(src).toContain("\\uD83D\\uDCC5"); // 📅
    expect((src.match(/indexOf\("\\uD83D/g) || []).length).toBe(2);
  });

  test("G7: parseRaw handles all three raw forms from updateConnectSummary", () => {
    const { parseRaw } = require(W305);
    const a = parseRaw("imap — andy@liteco.com.au");
    expect(a.provider).toBe("imap");
    expect(a.email).toBe("andy@liteco.com.au");
    const b = parseRaw("gmail-oauth — boss@yoyai.io");
    expect(b.provider).toBe("gmail-oauth");
    expect(b.email).toBe("boss@yoyai.io");
    const c = parseRaw("Connected — google-calendar");
    expect(c.provider).toBe("google-calendar");
    expect(c.email).toBeNull();
  });

  test("G8: timeAgo humanises only finite dates", () => {
    const { timeAgo } = require(W305);
    expect(timeAgo(null)).toBe("");
    expect(timeAgo("not-a-date")).toBe("");
    const now = new Date().toISOString();
    expect(timeAgo(now)).toBe("just now");
    const h2 = new Date(Date.now() - 2 * 3600 * 1000).toISOString();
    expect(timeAgo(h2)).toBe("2 hours ago");
  });

  test("G9: TARGETS cover exactly the two connect cards", () => {
    const { TARGETS } = require(W305);
    expect(TARGETS).toHaveLength(2);
    expect(TARGETS.map((t) => t.id)).toEqual(["ccard-email-status", "ccard-calendar-status"]);
    expect(TARGETS.find((t) => t.id === "ccard-email-status").stats).toBe(true);
    expect(TARGETS.find((t) => t.id === "ccard-calendar-status").stats).toBe(false);
  });
});
