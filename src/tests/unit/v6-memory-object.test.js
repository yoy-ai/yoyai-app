import { describe, it, expect, beforeEach, afterEach } from "vitest";
import fs from "fs";
import os from "os";
import path from "path";

const MOD = path.join(process.cwd(), "src/runtime/sdk/history-projection.js");
const MO = path.join(process.cwd(), "src/runtime/sdk/memory-object.js");
const HOUR = 60 * 60 * 1000;

function freshRequire() {
  delete require.cache[require.resolve(MOD)];
  delete require.cache[require.resolve(MO)];
  return require(MOD);
}

function rec(role, ts, text) {
  return { role, ts, text };
}

describe("V6 P4 — structured memory objects", () => {
  let tmp, hp, mo;

  beforeEach(() => {
    tmp = fs.mkdtempSync(path.join(os.tmpdir(), "hp-p4-"));
    process.env.YOY_HISTORY_PROJECTION = "on";
    hp = freshRequire();
    mo = require(MO);
  });

  afterEach(() => {
    try {
      fs.rmSync(tmp, { recursive: true, force: true });
    } catch (e) {
      // Best-effort temp-dir cleanup: a leftover dir must not fail the suite.
      console.warn("[v6-memory-object] tmp cleanup failed:", e.message);
    }
    delete process.env.YOY_HISTORY_PROJECTION;
  });

  it("buildSegment separates goal / decisions / facts / files / open", () => {
    const rows = [
      rec("user", 1_700_000_000_000, "我哋要修好 shopfitter 個 ABN 驗證，預算 AUD $4,500"),
      rec("assistant", 1_700_000_060_000, "決定改用新的 ABN lookup，唔用舊 API。已修改 src/tools/abn.js"),
      rec("assistant", 1_700_000_120_000, "完成咗第一版，之後要跟進 sitemap 1877 條 URL"),
    ];
    const obj = mo.buildSegment(rows, { topicId: "home" });

    expect(obj.records).toBe(3);
    expect(obj.goal).toContain("ABN");
    expect(obj.decisions.join(" ")).toContain("決定改用");
    expect(obj.facts.join(" ")).toContain("$4,500");
    expect(obj.facts.join(" ")).toContain("1877");
    expect(obj.files.join(" ")).toContain("src/tools/abn.js");
    expect(obj.open.join(" ")).toContain("要跟進");
    expect(obj.ref).toContain("arc home@");
  });

  it("renderSegment is pure and shrinks monotonically tiny < mid < full", () => {
    const rows = [];
    for (let i = 0; i < 12; i++) {
      rows.push(
        rec(
          i % 2 ? "assistant" : "user",
          1_700_000_000_000 + i * 60_000,
          `第 ${i} 步：預算 AUD $${1000 + i}00，修改 file${i}.js，完成咗，之後要跟進第 ${i + 1} 項`,
        ),
      );
    }
    const obj = mo.buildSegment(rows, { topicId: "home" });
    const a = mo.renderSegment(obj, "mid");
    const b = mo.renderSegment(obj, "mid");
    expect(a).toBe(b); // pure

    const tiny = mo.renderSegment(obj, "tiny");
    const full = mo.renderSegment(obj, "full");
    expect(tiny.length).toBeLessThanOrEqual(520);
    expect(full.length).toBeGreaterThan(tiny.length);
    // hard facts survive even the smallest render
    expect(tiny).toContain("$");
    expect(tiny).toContain("arc home@");
  });

  it("key facts survive 95% at topic-card size (the point of the object)", () => {
    // 20 segments × 1 distinct money fact + 1 decision each
    const rows = [];
    for (let s = 0; s < 20; s++) {
      const base = 1_700_000_000_000 + s * 6 * HOUR;
      rows.push(rec("user", base, `第${s}輪要處理 ABN 查詢，預算 AUD $${2000 + s * 100}`));
      rows.push(rec("assistant", base + 60_000, `決定採用方案 ${s}，已完成，之後要跟進第 ${s} 項`));
    }
    const segs = mo.buildSegments(rows, { topicId: "home" });
    expect(segs.length).toBe(20);

    let kept = 0;
    for (const seg of segs) {
      const card = mo.renderSegment(seg, "tiny");
      if (/\$/.test(card) && /決定|DECIDED/.test(card)) kept++;
    }
    expect(kept / segs.length).toBeGreaterThanOrEqual(0.95);
  });

  it("structured projection uses fewer, richer cards than the flat projector", () => {
    const rows = [];
    for (let i = 0; i < 200; i++) {
      const base = 1_700_000_000_000 + i * 3 * 60_000; // 3 min apart
      rows.push(
        rec(i % 2 ? "assistant" : "user", base, `步驟 ${i}：預算 $${i}000，已完成 file${i}.js，下一步跟進 ${i}`),
      );
    }
    hp.appendToArchive(tmp, "home", rows);
    const arc = hp.readArchive(tmp, "home");

    const flat = hp.project(arc, 160_000, { topicId: "home" });
    const struct = hp.projectStructured(arc, 160_000, { topicId: "home" });
    const count = (p) =>
      p.tiers.verbatim.length + p.tiers.condensed.length + p.tiers.summary.length + p.tiers.topic.length;

    expect(struct.structured).toBe(true);
    expect(count(struct)).toBeLessThan(count(flat));
    expect(struct.totals.spent).toBeLessThanOrEqual(160_000);
    // and the cards still carry the hard facts
    const all = [...struct.tiers.topic, ...struct.tiers.summary, ...struct.tiers.condensed]
      .map((c) => c.text)
      .join("\n");
    expect(all).toContain("$");
    expect(all).toContain("arc home@");
  });

  it("newest 90 minutes stay verbatim per record (nothing re-written)", () => {
    const rows = [];
    const now = 1_700_000_000_000;
    for (let i = 0; i < 10; i++) rows.push(rec(i % 2 ? "assistant" : "user", now + i * 60_000, `live turn ${i} 內容`));
    for (let i = 0; i < 40; i++) rows.push(rec("user", now - (i + 1) * 3 * HOUR, `old turn ${i} 預算 $${i}00`));
    hp.appendToArchive(tmp, "home", rows);
    const arc = hp.readArchive(tmp, "home");
    const p = hp.projectStructured(arc, 826_500, { topicId: "home" });

    const verbatim = p.tiers.verbatim.map((r) => r.text).join("\n");
    expect(verbatim).toContain("live turn 0");
    expect(verbatim).toContain("live turn 9");
    expect(verbatim).not.toContain("old turn");
  });

  it("rehydrate(structured) still returns the archive's oldest facts", () => {
    const rows = [];
    for (let i = 0; i < 120; i++) {
      rows.push(
        rec(
          i % 2 ? "assistant" : "user",
          1_700_000_000_000 + i * 60 * 60_000,
          `week ${i} 預算 $${i}000 決定採用方案${i}`,
        ),
      );
    }
    hp.appendToArchive(tmp, "home", rows);
    const r = hp.rehydrate(tmp, "home", 826_500, { structured: true });
    expect(r.archiveRecords).toBe(120);
    expect(r.messages.length).toBeGreaterThan(0);
    expect(r.messages.map((m) => m.content).join("\n")).toContain("arc home@");
  });
});
