import { describe, it, expect, beforeEach, afterEach } from "vitest";
import fs from "fs";
import os from "os";
import path from "path";

const MOD = path.join(process.cwd(), "src/runtime/sdk/history-projection.js");
// Single owner for bounded "at most once per process" warns (src/tools/warn-once-owner.js).
const { makeWarnOnce, emsg } = require("../../tools/warn-once-owner");
const warnCleanup = makeWarnOnce("p0-v6-history-projection");

function freshRequire() {
  delete require.cache[require.resolve(MOD)];
  return require(MOD);
}

/**
 * Prose-shaped filler: repeated words separated by spaces, like real chat text.
 * A single 8,000-char run of one letter is NOT realistic content — the archive
 * strips 1,500+ char alphanumeric runs as binary, so padding with "x" would be
 * testing the sanitizer instead of the projection.
 */
function padProse(lead, len) {
  let s = lead;
  let k = 0;
  while (s.length < len) s += "word" + k++ + " ";
  return s.slice(0, len);
}

function makeMsgs(n, textLen) {
  const out = [];
  for (let i = 0; i < n; i++) {
    out.push({
      role: i % 2 === 0 ? "user" : "assistant",
      timestamp: 1_700_000_000_000 + i * 1000,
      content: padProse("msg" + i + " ", textLen),
    });
  }
  return out;
}

describe("history-projection (V6 archive-first)", () => {
  let tmp, hp;

  beforeEach(() => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), "hp-test-"));
    hp = freshRequire();
  });

  afterEach(() => {
    try {
      fs.rmSync(tmp, { recursive: true, force: true });
    } catch (e) {
      warnCleanup("rm-tmp", emsg(e));
    }
    delete process.env.YOY_HISTORY_PROJECTION;
  });

  it("is enabled by default and can be switched off", () => {
    expect(hp.isProjectionEnabled()).toBe(true);
    process.env.YOY_HISTORY_PROJECTION = "off";
    expect(hp.isProjectionEnabled()).toBe(false);
    process.env.YOY_HISTORY_PROJECTION = "on";
    expect(hp.isProjectionEnabled()).toBe(true);
  });

  it("appends raw messages and is idempotent", () => {
    const msgs = makeMsgs(5, 100);
    const a1 = hp.appendToArchive(tmp, "topic1", msgs);
    expect(a1.ok).toBe(true);
    expect(a1.appended).toBe(5);
    const a2 = hp.appendToArchive(tmp, "topic1", msgs);
    expect(a2.appended).toBe(0);
    expect(a2.skipped).toBe(5);
    expect(hp.readArchive(tmp, "topic1").length).toBe(5);
  });

  it("keeps BOTH user and assistant turns", () => {
    hp.appendToArchive(tmp, "t2", makeMsgs(6, 50));
    const rows = hp.readArchive(tmp, "t2");
    const roles = new Set(rows.map((r) => r.role));
    expect(roles.has("user")).toBe(true);
    expect(roles.has("assistant")).toBe(true);
  });

  it("strips binary/base64 before it can enter the archive", () => {
    const payload = "data:image/png;base64," + "QUJD".repeat(200);
    hp.appendToArchive(tmp, "t3", [{ role: "user", timestamp: 1, content: "look at this " + payload }]);
    const rows = hp.readArchive(tmp, "t3");
    expect(rows[0].text).toContain("[binary attachment omitted]");
    expect(rows[0].text).not.toContain("QUJDQUJD");
  });

  it("project() is pure and never exceeds the granted budget", () => {
    const recs = hp.readArchive(tmp, "none") || [];
    hp.appendToArchive(tmp, "t4", makeMsgs(40, 400));
    const rows = hp.readArchive(tmp, "t4");
    const a = hp.project(rows, 20_000);
    const b = hp.project(rows, 20_000);
    expect(JSON.stringify(a)).toBe(JSON.stringify(b));
    const spent = a.totals.spent;
    expect(spent).toBeLessThanOrEqual(20_000);
  });

  it("BIGGER budget yields MORE coverage (the core V6 promise)", () => {
    hp.appendToArchive(tmp, "t5", makeMsgs(300, 400));
    const rows = hp.readArchive(tmp, "t5");
    const small = hp.project(rows, 5_000);
    const big = hp.project(rows, 200_000);
    const covered = (p) =>
      p.tiers.verbatim.length + p.tiers.condensed.length + p.tiers.summary.length + p.tiers.topic.length;
    expect(covered(big)).toBeGreaterThan(covered(small));
    expect(covered(big)).toBe(300); // 200K is enough for every record
  });

  it("P1-4 CRITICAL: 1M -> 200K -> 100K -> 1M loses NOTHING", () => {
    const N = 400;
    // 8,000 chars each => ~640K tokens total, so a 100-200K budget genuinely
    // bites. With tiny messages every budget trivially fits and the assertion
    // would pass for the wrong reason.
    hp.appendToArchive(tmp, "t6", makeMsgs(N, 8000));

    const at1M_first = hp.rehydrate(tmp, "t6", 800_000);
    const at200K = hp.rehydrate(tmp, "t6", 160_000);
    const at100K = hp.rehydrate(tmp, "t6", 80_000);
    const at1M_again = hp.rehydrate(tmp, "t6", 800_000);

    // Shrinking the window must actually give a THINNER view. Depth, not
    // coverage: every archived record keeps a card (so recall_original can
    // reach it), but the rendered volume must shrink with the budget.
    const vol = (r) => r.messages.reduce((n, m) => n + m.content.length, 0);
    expect(vol(at200K)).toBeLessThan(vol(at1M_first));
    expect(vol(at100K)).toBeLessThan(vol(at200K));
    // Coverage is preserved: no record is lost, only compressed harder.
    expect(at200K.messages.length).toBe(at1M_first.messages.length);

    // ...but coming back must restore EXACTLY the original coverage.
    expect(at1M_again.messages.length).toBe(at1M_first.messages.length);
    expect(at1M_again.archiveRecords).toBe(N);
    expect(at1M_again.totals.spent).toBe(at1M_first.totals.spent);

    // And the actual text of the oldest message is still retrievable.
    const firstText = at1M_again.messages[0].content;
    expect(firstText).toContain("msg0");
  });

  it("readArchive supports time windows (recall_original precondition)", () => {
    hp.appendToArchive(tmp, "t7", makeMsgs(10, 60));
    const all = hp.readArchive(tmp, "t7");
    const from = all[3].ts;
    const to = all[6].ts;
    const slice = hp.readArchive(tmp, "t7", { fromTs: from, toTs: to });
    expect(slice.length).toBe(4);
    expect(slice[0].ts).toBe(from);
  });

  it("stats reports a real byte count on disk", () => {
    hp.appendToArchive(tmp, "t8", makeMsgs(20, 200));
    const s = hp.stats(tmp, "t8");
    expect(s.records).toBe(20);
    expect(s.bytes).toBeGreaterThan(1000);
  });
});
