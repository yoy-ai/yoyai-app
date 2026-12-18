import { describe, it, expect, beforeEach, afterEach } from "vitest";
import fs from "fs";
import os from "os";
import path from "path";
import { freshHistoryProjection as freshRequire, prose } from "../helpers/history-projection-fresh.js";

describe("V6 P5 — speaker-aware rendering + filler gate", () => {
  let tmp, hp;

  beforeEach(() => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), "hp-p5-"));
    process.env.YOY_HISTORY_PROJECTION = "on";
    hp = freshRequire();
  });

  afterEach(() => {
    try {
      fs.rmSync(tmp, { recursive: true, force: true });
    } catch (err) {
      // [debt 2026-11-14] was silent — a failed temp-tree cleanup left a stray
      // dir with no trace. One bounded line, no retry/guard.
      console.error("[v6-speaker-aware] tmp cleanup failed: " + String((err && err.message) || err).slice(0, 200));
    }
    delete process.env.YOY_HISTORY_PROJECTION;
  });

  it("the same tier renders a user turn wider than an assistant turn", () => {
    const user = hp.lensFor("user", 0.5, 300);
    const asst = hp.lensFor("assistant", 0.5, 300);
    expect(user.ratio).toBeGreaterThan(asst.ratio);
    expect(user.minChars).toBeGreaterThan(asst.minChars);
    // and neither can ever exceed full fidelity
    expect(hp.lensFor("user", 1, 0).ratio).toBe(1);
  });

  it("user instructions keep their exact opening (orders, negations, numbers)", () => {
    const text = "唔好改 CSS，ABN 123456789，budget $4,500，deadline 11-11";
    const body = prose(text + " ", 4000);
    const out = hp.renderText(body, hp.lensFor("user", 0.33, 450).ratio, hp.lensFor("user", 0.33, 450).minChars);
    expect(out.startsWith("唔好改 CSS，ABN 123456789")).toBe(true);
    expect(out.length).toBeGreaterThan(450);
  });

  it("filler detection: acks yes, content no, numbers never", () => {
    expect(hp.isFiller({ text: "ok" })).toBe(true);
    expect(hp.isFiller({ text: "收到" })).toBe(true);
    expect(hp.isFiller({ text: "thanks!" })).toBe(true);
    expect(hp.isFiller({ text: "👍" })).toBe(true);
    expect(hp.isFiller({ text: "ok 20" })).toBe(false);
    expect(hp.isFiller({ text: "收到，但係 ABN 要再核" })).toBe(false);
    expect(hp.isFiller({ text: prose("ok ", 80) })).toBe(false);
  });

  it("acks never occupy a verbatim slot — the real conversation keeps it", () => {
    const rows = [];
    const baseTs = 1_700_000_000_000;
    // 25 bare acks first (they are the OLDEST in the window)
    for (let i = 0; i < 25; i++) rows.push({ role: "assistant", timestamp: baseTs + i * 1000, text: "ok" });
    // then substantive turns, newest
    for (let i = 0; i < 25; i++) {
      rows.push({
        role: i % 2 === 0 ? "user" : "assistant",
        timestamp: baseTs + (100 + i) * 1000,
        content: prose("real" + i + " ", 1200),
      });
    }
    hp.appendToArchive(tmp, "home", rows);
    const arc = hp.readArchive(tmp, "home");
    const p = hp.project(arc, 826_500, { topicId: "home" });

    const verbatimTexts = p.tiers.verbatim.map((r) => r.text.trim());
    expect(verbatimTexts.length).toBeGreaterThan(0);
    expect(verbatimTexts).not.toContain("ok");
    // every verbatim slot is real content
    for (const t of verbatimTexts) expect(t.length).toBeGreaterThan(10);
    // the acks are still in the archive and still reachable (nothing was deleted)
    expect(arc.filter((r) => r.text === "ok").length).toBe(25);
  });

  it("compression is lossless for coverage: every record still gets a card", () => {
    const rows = [];
    for (let i = 0; i < 60; i++) {
      rows.push({
        role: i % 3 === 0 ? "user" : "assistant",
        timestamp: 1_700_000_000_000 + i * 60_000,
        content: prose("m" + i + " ", 900),
      });
    }
    hp.appendToArchive(tmp, "home", rows);
    const arc = hp.readArchive(tmp, "home");
    const p = hp.project(arc, 826_500, { topicId: "home" });
    const covered = p.tiers.verbatim.length + p.tiers.condensed.length + p.tiers.summary.length + p.tiers.topic.length;
    expect(covered).toBe(60);
    expect(p.totals.spent).toBeLessThanOrEqual(p.totals.budget);
  });
});
