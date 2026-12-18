import { describe, it, expect, beforeEach, afterEach } from "vitest";
import fs from "fs";
import os from "os";
import path from "path";
import { freshHistoryProjection as freshRequire } from "../helpers/history-projection-fresh.js";

const ACO = path.join(process.cwd(), "src/runtime/sdk/aco.js");

let tmpWarned = false;
// Single owner for temp-archive teardown: a failed removal warns once (bounded),
// instead of vanishing inside an empty catch in every afterEach.
function cleanupTmp(dir) {
  try {
    fs.rmSync(dir, { recursive: true, force: true });
  } catch (e) {
    if (!tmpWarned) console.warn("[v6-zone] temp removal failed:", e && e.message);
    tmpWarned = true;
  }
  delete process.env.YOY_HISTORY_PROJECTION;
}

function padProse(lead, len) {
  let s = lead;
  let k = 0;
  while (s.length < len) s += "word" + k++ + " ";
  return s.slice(0, len);
}

function makeMsgs(n, textLen, baseTs = 1_700_000_000_000) {
  const out = [];
  for (let i = 0; i < n; i++) {
    out.push({
      role: i % 2 === 0 ? "user" : "assistant",
      timestamp: baseTs + i * 60_000, // one minute apart
      content: padProse("m" + i + " ", textLen),
    });
  }
  return out;
}

describe("ACO V6 — zone policy (Boss directive)", () => {
  let tmp, hp;

  beforeEach(() => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), "v6-zone-"));
    hp = freshRequire();
  });

  afterEach(() => cleanupTmp(tmp));

  it("verbatim is SHORT: capped by record count AND by a 90-minute wall clock", () => {
    const msgs = makeMsgs(400, 300);
    const arc = hp.appendToArchive(tmp, "home", msgs);
    expect(arc.ok).toBe(true);
    const rows = hp.readArchive(tmp, "home");
    const p = hp.project(rows, 826_500, { topicId: "home" });

    // hard record cap first
    expect(p.tiers.verbatim.length).toBeLessThanOrEqual(hp.ZONE.maxRecords.verbatim);
    // and the wall-clock cap: no verbatim record older than 90 minutes
    const newest = p.tiers.verbatim[p.tiers.verbatim.length - 1].ts;
    for (const r of p.tiers.verbatim) {
      expect(newest - r.ts).toBeLessThanOrEqual(hp.ZONE.verbatimMaxMs);
    }
  });

  it("far history reaches summary/topic instead of being swallowed by condensed", () => {
    const msgs = makeMsgs(4000, 600);
    hp.appendToArchive(tmp, "home", msgs);
    const rows = hp.readArchive(tmp, "home");
    const p = hp.project(rows, 826_500, { topicId: "home" });

    expect(p.tiers.condensed.length).toBeLessThanOrEqual(hp.ZONE.maxRecords.condensed);
    expect(p.tiers.summary.length).toBeGreaterThan(0);
    expect(p.tiers.topic.length).toBeGreaterThan(0);
    // coverage: everything fits at 1M heavy
    expect(p.totals.dropped).toBe(0);
  });

  it("every projected card carries a ref anchor and an honest token cost", () => {
    const msgs = makeMsgs(500, 400);
    hp.appendToArchive(tmp, "home", msgs);
    const rows = hp.readArchive(tmp, "home");
    const p = hp.project(rows, 200_000, { topicId: "home" });

    const all = [...p.tiers.verbatim, ...p.tiers.condensed, ...p.tiers.summary, ...p.tiers.topic];
    expect(all.length).toBeGreaterThan(0);
    for (const c of all) expect(c.ref).toContain("⟦ref: arc home@");
    // honest accounting: rendered text can never cost more than its tier cap
    const rawTokensOfRendered = all.reduce((s, c) => s + Math.ceil(c.text.length / 5), 0);
    expect(rawTokensOfRendered).toBe(p.totals.spent);
  });

  it("topic cards keep enough characters to be findable again (not one or two words)", () => {
    const msgs = makeMsgs(3000, 600);
    hp.appendToArchive(tmp, "home", msgs);
    const rows = hp.readArchive(tmp, "home");
    const p = hp.project(rows, 826_500, { topicId: "home" });
    expect(p.tiers.topic.length).toBeGreaterThan(0);
    for (const c of p.tiers.topic) expect(c.text.length).toBeGreaterThanOrEqual(hp.ZONE.minChars.topic);
  });
});

describe("ACO V6 — window roundtrip is lossless (Boss requirement)", () => {
  let tmp, hp, aco;

  beforeEach(() => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), "v6-round-"));
    hp = freshRequire();
    aco = require(ACO);
    process.env.YOY_HISTORY_PROJECTION = "on";
  });

  afterEach(() => cleanupTmp(tmp));

  it("1M -> 128K -> 1M returns EXACTLY the first 1M view (no memory lost)", () => {
    const msgs = makeMsgs(1500, 900); // ~1500 * 900 chars
    const w1m = hp.appendToArchive(tmp, "home", msgs);
    expect(w1m.ok).toBe(true);

    const b1m = aco.calculateBudget(1_000_000, "heavy");
    const b128 = aco.calculateBudget(128_000, "heavy");

    const first = hp.rehydrate(tmp, "home", b1m);
    expect(first.messages.length).toBeGreaterThan(0);

    // shrink to 128K — must be a THINNER view, never empty
    const small = hp.rehydrate(tmp, "home", b128);
    expect(small.messages.length).toBeGreaterThan(0);
    expect(small.messages.length).toBeLessThanOrEqual(first.messages.length);

    // back to 1M — must be byte-identical to the first 1M view
    const back = hp.rehydrate(tmp, "home", b1m);
    expect(back.messages.length).toBe(first.messages.length);
    expect(back.messages.map((m) => m.content)).toEqual(first.messages.map((m) => m.content));
    expect(back.totals.spent).toBe(first.totals.spent);
  });

  it("the archive itself is never modified by projection (append-only truth)", () => {
    const msgs = makeMsgs(300, 500);
    hp.appendToArchive(tmp, "home", msgs);
    const before = fs.readFileSync(path.join(tmp, "home", "archive.jsonl"), "utf8");

    hp.rehydrate(tmp, "home", aco.calculateBudget(128_000, "light"));
    hp.rehydrate(tmp, "home", aco.calculateBudget(1_000_000, "heavy"));

    const after = fs.readFileSync(path.join(tmp, "home", "archive.jsonl"), "utf8");
    expect(after).toBe(before);
  });

  it("appending is idempotent (same messages twice never duplicate)", () => {
    const msgs = makeMsgs(50, 200);
    const a = hp.appendToArchive(tmp, "home", msgs);
    const b = hp.appendToArchive(tmp, "home", msgs);
    expect(a.ok).toBe(true);
    expect(b.appended).toBe(0);
    expect(hp.stats(tmp, "home").records).toBe(50);
  });

  it("binary/base64 never enters the archive", () => {
    const junk = [
      { role: "user", timestamp: 1_700_000_000_000, content: "look " + "A".repeat(2500) + "==" },
      { role: "user", timestamp: 1_700_000_001_000, content: "data:image/png;base64," + "iVBORw0KGgo".repeat(200) },
      { role: "user", timestamp: 1_700_000_002_000, content: "real question" },
    ];
    hp.appendToArchive(tmp, "home", junk);
    const rows = hp.readArchive(tmp, "home");
    for (const r of rows) {
      expect(r.text).not.toContain("data:image");
      expect(r.text.length).toBeLessThan(2000);
    }
    expect(rows.some((r) => r.text === "real question")).toBe(true);
  });
});
