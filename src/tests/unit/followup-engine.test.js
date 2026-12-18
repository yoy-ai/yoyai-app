/**
 * Wave 3 — Follow-up Engine tests (repo suite)
 * Real module, temp archive, zero mocks.
 */
const fs = require("fs");
const path = require("path");
const os = require("os");
const { FollowupEngine } = require("../../email/followup-engine.js");

const ME = "me@x.com";

function makeEngine(dir, cfgOverrides) {
  const cfg = { emailMemory: { email: ME }, emailAccounts: [], emailIntelligence: cfgOverrides?.emailIntelligence || {} };
  return new FollowupEngine({ getEmailArchiveDir: () => dir, getConfig: () => cfg, dataDir: dir, log: () => {} });
}

function seedArchive(dir) {
  const now = Date.now();
  const D = (d) => new Date(now - d * 86400000).toISOString();
  let n = 0;
  const put = (e) => fs.writeFileSync(path.join(dir, `e${++n}.json`), JSON.stringify(e));
  put({ from: ME, to: ["a@b.com"], subject: "Quote A", date: D(5), threadId: "t1" });          // tracked
  put({ from: ME, to: ["c@d.com"], subject: "Replied thread", date: D(5), threadId: "t2" });   // has reply
  put({ from: "c@d.com", to: [ME], subject: "Re: Replied thread", date: D(3), threadId: "t2" });
  put({ from: ME, to: ["no-reply@bot.com"], subject: "To a bot", date: D(5), threadId: "t3" }); // bot → skip
  put({ from: ME, to: ["z@z.com"], subject: "Too fresh", date: D(1), threadId: "t4" });         // < 3d → skip
  return put;
}

describe("FollowupEngine (Wave 3)", () => {
  let dir, engine;

  beforeEach(() => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), "fu-test-"));
    seedArchive(dir);
    engine = makeEngine(dir);
  });

  it("tracks sent mail with no reply after minAgeDays", () => {
    const r = engine.scanFollowups({ force: true });
    expect(r.success).toBe(true);
    const subj = r.followups.map(f => f.subject);
    expect(subj).toContain("Quote A");
    expect(subj).not.toContain("Too fresh");
  });

  it("does not track threads that got a reply", () => {
    const r = engine.scanFollowups({ force: true });
    expect(r.followups.map(f => f.subject)).not.toContain("Replied thread");
  });

  it("ignores mail sent to bots (no-reply etc.)", () => {
    const r = engine.scanFollowups({ force: true });
    expect(r.followups.map(f => f.subject)).not.toContain("To a bot");
  });

  it("subject-only threads still detect replies (no threadId)", () => {
    fs.writeFileSync(path.join(dir, "s1.json"), JSON.stringify({ from: ME, to: ["q@r.com"], subject: "No thread", date: new Date(Date.now() - 5 * 86400000).toISOString() }));
    fs.writeFileSync(path.join(dir, "s2.json"), JSON.stringify({ from: "q@r.com", to: [ME], subject: "Re: No thread", date: new Date(Date.now() - 4 * 86400000).toISOString() }));
    const r = engine.scanFollowups({ force: true });
    expect(r.followups.map(f => f.subject)).not.toContain("No thread");
  });

  it("markDone hides an entry persistently", () => {
    const r = engine.scanFollowups({ force: true });
    const fu = r.followups.find(f => f.subject === "Quote A");
    engine.markDone(fu.id);
    const fresh = makeEngine(dir); // new instance = reads persisted state
    const r2 = fresh.scanFollowups({ force: true });
    expect(r2.followups.map(f => f.subject)).not.toContain("Quote A");
  });

  it("snooze hides until expiry, then reappears", () => {
    const r = engine.scanFollowups({ force: true });
    const fu = r.followups.find(f => f.subject === "Quote A");
    engine.snooze(fu.id, 7);
    const hidden = engine.scanFollowups({ force: true });
    expect(hidden.followups.map(f => f.subject)).not.toContain("Quote A");
    // expire it manually
    const stPath = path.join(dir, "followup-state.json");
    const st = JSON.parse(fs.readFileSync(stPath, "utf8"));
    st.snoozedUntil[fu.id] = Date.now() - 1;
    fs.writeFileSync(stPath, JSON.stringify(st));
    const after = makeEngine(dir).scanFollowups({ force: true });
    expect(after.followups.map(f => f.subject)).toContain("Quote A");
  });

  it("respects disabled setting", () => {
    const off = makeEngine(dir, { emailIntelligence: { followup: { enabled: false } } });
    const r = off.scanFollowups();
    expect(r.followups.length).toBe(0);
  });

  it("builds a digest markdown section", () => {
    const sec = engine.buildDigestSection();
    expect(sec).toContain("Follow-up needed");
    expect(sec).toContain("Quote A");
  });
});
