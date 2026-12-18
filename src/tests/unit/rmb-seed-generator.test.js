/**
 * m9 (2026-10-23) — RMB method-card seed generator for the project corpus.
 *
 * WHY THIS FILE EXISTS
 * --------------------
 * 3535 lessons exist, only 44 have a Reusable Method Block sidecar — every
 * pre-RMB lesson "remembers that" but not "how". m9 backfills seeds for the
 * liteco / marble / hospitality project corpus so future recall surfaces a
 * method, not just a hit.
 *
 * The red lines are pinned here so they cannot rot:
 *   1. the .md is byte-identical after seeding (hash asserted in code AND test)
 *   2. an extractor-authored sidecar is NEVER overwritten, even with opts.overwrite
 *   3. a seed is honest: reuse.verified === false + meta.generator === "rmb-seed"
 *   4. a seed with no method is noise → skipped, never written
 */

const { describe, it, expect } = global;
const fs = require("fs");
const os = require("os");
const path = require("path");
const crypto = require("crypto");

const { RmbSeedGenerator, SIZE_CAP } = require("../../runtime/sdk/memory/rmb-seed-generator");

const tmpDir = () => fs.mkdtempSync(path.join(os.tmpdir(), "m9-rmb-seed-"));
const md5 = (s) => crypto.createHash("md5").update(s).digest("hex");

const NARRATIVE_LESSON = `# Liteco joinery 報價單自動化

收到，Boss。即刻開工：① 先讀現有報價單範本 ② 然後抽出共用物料表 ③ 最後用 create_spreadsheet 生成新報價單。

即刻搵到範本位置 ~/Liteco/quotes/template.xlsx。然後抽出 12 種共用物料。最後生成新報價單，搞掂。

**Resolution:** 報價單生成完成，3 個項目報價全部出口。`;

const CHAT_NOISE = `# Failure: error (high)

Connection interrupted.`;

describe("m9 — buildSeedFromContent (pure extraction)", () => {
  it("extracts the five rmb/v1 fields from a narrative lesson", () => {
    const gen = new RmbSeedGenerator(tmpDir());
    const seed = gen.buildSeedFromContent(NARRATIVE_LESSON, "lesson_1.md");
    expect(seed).toBeTruthy();
    expect(seed.schema).toBe("rmb/v1");
    expect(seed.trigger).toContain("Liteco");
    expect(seed.context.domain).toBe("liteco");
    expect(Array.isArray(seed.method)).toBe(true);
    expect(seed.method.length).toBeGreaterThan(0);
    expect(seed.method[0]).toMatchObject({ step: 1 });
    expect(seed.method[0].action).toBeTruthy();
    expect(seed.evidence.length).toBeGreaterThan(0);
  });

  it("is honest: seeds are inferred, not runtime-verified", () => {
    const gen = new RmbSeedGenerator(tmpDir());
    const seed = gen.buildSeedFromContent(NARRATIVE_LESSON, "lesson_1.md");
    expect(seed.reuse.verified).toBe(false);
    expect(seed.meta.generator).toBe("rmb-seed");
    expect(seed.meta.author).toBe("rmb_seed_generator");
  });

  it("rejects content with no step markers — a seed without method is noise", () => {
    const gen = new RmbSeedGenerator(tmpDir());
    const flat = "Liteco joinery 一句過冇任何步驟 marker 嘅長描述內容總共超過八十字元至會通過最低門檻測試。";
    expect(gen.buildSeedFromContent(flat, "lesson_2.md")).toBe(null);
  });

  it("rejects auto-generated noise titles (Failure: error style)", () => {
    const gen = new RmbSeedGenerator(tmpDir());
    expect(gen.buildSeedFromContent(CHAT_NOISE, "failure_error_1.md")).toBe(null);
  });

  it("scrubs secrets from every field", () => {
    const gen = new RmbSeedGenerator(tmpDir());
    const dirty = NARRATIVE_LESSON + "\n\napi_key = sk-SECRET12345678 而家即刻測試。";
    const seed = gen.buildSeedFromContent(dirty, "lesson_3.md");
    const flat = JSON.stringify(seed);
    expect(flat).not.toContain("sk-SECRET12345678");
    expect(flat).toContain("[REDACTED]");
  });

  it("enforces the 4096 size cap — a seed is a note, not a transcript", () => {
    const gen = new RmbSeedGenerator(tmpDir());
    const huge = Array.from({ length: 80 }, (_, i) => `然後 step ${i} ` + "Z".repeat(300)).join("\n");
    const seed = gen.buildSeedFromContent("# Marble project " + huge, "lesson_4.md");
    if (seed !== null) {
      expect(JSON.stringify(seed).length).toBeLessThanOrEqual(SIZE_CAP);
    }
  });
});

describe("m9 — seedFile (red lines on disk)", () => {
  it("writes the sidecar and leaves the .md byte-identical", () => {
    const dir = tmpDir();
    const md = path.join(dir, "lesson_liteco_1.md");
    fs.writeFileSync(md, NARRATIVE_LESSON, "utf8");
    const before = md5(fs.readFileSync(md));

    const gen = new RmbSeedGenerator(dir);
    const r = gen.seedFile(md);

    expect(r.status).toBe("seeded");
    const sidecar = path.join(dir, "lesson_liteco_1.rmb.json");
    expect(fs.existsSync(sidecar)).toBe(true);
    const parsed = JSON.parse(fs.readFileSync(sidecar, "utf8"));
    expect(parsed.schema).toBe("rmb/v1");
    expect(md5(fs.readFileSync(md))).toBe(before); // RED LINE #1
  });

  it("is idempotent — a second run reports exists and does not rewrite", () => {
    const dir = tmpDir();
    const md = path.join(dir, "lesson_liteco_2.md");
    fs.writeFileSync(md, NARRATIVE_LESSON, "utf8");
    const gen = new RmbSeedGenerator(dir);
    expect(gen.seedFile(md).status).toBe("seeded");
    const sidecar = path.join(dir, "lesson_liteco_2.rmb.json");
    const first = fs.readFileSync(sidecar, "utf8");
    expect(gen.seedFile(md).status).toBe("exists");
    expect(fs.readFileSync(sidecar, "utf8")).toBe(first);
  });

  it("NEVER overwrites an extractor-authored sidecar, even with overwrite:true", () => {
    const dir = tmpDir();
    const md = path.join(dir, "lesson_liteco_3.md");
    fs.writeFileSync(md, NARRATIVE_LESSON, "utf8");
    const sidecar = path.join(dir, "lesson_liteco_3.rmb.json");
    const extractorAuthored = JSON.stringify({
      schema: "rmb/v1",
      meta: { generator: "lesson_extractor", author: "lesson_extractor" },
      trigger: "original",
    });
    fs.writeFileSync(sidecar, extractorAuthored, "utf8");

    const gen = new RmbSeedGenerator(dir);
    const r = gen.seedFile(md, { overwrite: true });
    expect(r.status).toBe("protected"); // RED LINE #2
    expect(fs.readFileSync(sidecar, "utf8")).toBe(extractorAuthored);
  });

  it("overwrite:true DOES replace our own rmb-seed sidecars (self-heal path)", () => {
    const dir = tmpDir();
    const md = path.join(dir, "lesson_liteco_4.md");
    fs.writeFileSync(md, NARRATIVE_LESSON, "utf8");
    const gen = new RmbSeedGenerator(dir);
    expect(gen.seedFile(md).status).toBe("seeded");
    // re-seed with overwrite allowed
    const r = gen.seedFile(md, { overwrite: true });
    expect(r.status).toBe("seeded");
  });

  it("leaves no tmp files behind", () => {
    const dir = tmpDir();
    const md = path.join(dir, "lesson_liteco_5.md");
    fs.writeFileSync(md, NARRATIVE_LESSON, "utf8");
    new RmbSeedGenerator(dir).seedFile(md);
    const strays = fs.readdirSync(dir).filter((f) => f.includes(".tmp-"));
    expect(strays).toEqual([]);
  });
});

describe("m9 — seedBatch (one bad file never stops the run)", () => {
  it("summarises seeded/skipped/failed without throwing", () => {
    const dir = tmpDir();
    const good1 = path.join(dir, "lesson_a.md");
    const good2 = path.join(dir, "lesson_b.md");
    const noise = path.join(dir, "failure_error_x.md");
    fs.writeFileSync(good1, NARRATIVE_LESSON, "utf8");
    fs.writeFileSync(good2, NARRATIVE_LESSON.replace("Liteco", "Marble"), "utf8");
    fs.writeFileSync(noise, CHAT_NOISE, "utf8");

    const gen = new RmbSeedGenerator(dir);
    const summary = gen.seedBatch([good1, good2, noise, path.join(dir, "missing.md")]);
    expect(summary.seeded).toBe(2);
    expect(summary.skipped).toBe(1);
    expect(summary.failed).toBe(1);
    expect(summary.details.length).toBe(4);
  });
});

describe("m9 — selectSeedTargets (pure selection, project caps)", () => {
  const mkEntry = (file, body) => ({ file, content: body });

  it("caps per project and ranks method-rich lessons first", () => {
    const rich = mkEntry("rich.md", NARRATIVE_LESSON + "\n然後 extra step。");
    const poor = mkEntry(
      "poor.md",
      "# Marble site measure 現場度尺流程記錄詳盡版\n收到，Boss。即刻開工做一啲嘢。然後完成度量大約需要好詳細嘅記錄同埋現場環境考察等等嘅工作內容確保長度足夠。\n\n**Resolution:** done",
    );
    const picked = RmbSeedGenerator.selectSeedTargets([rich, poor], {
      projects: { liteco: 1, marble: 1 },
      minLen: 100,
    });
    expect(picked.length).toBe(2);
    const liteco = picked.find((p) => p.project === "liteco");
    const marble = picked.find((p) => p.project === "marble");
    expect(liteco.file).toBe("rich.md");
    expect(marble.file).toBe("poor.md");
    expect(liteco.score).toBeGreaterThanOrEqual(marble.score);
  });

  it("excludes entries with no step markers (no method → no seed)", () => {
    const flat = mkEntry("flat.md", "Liteco joinery 冇步驟 marker 嘅長描述。".repeat(10));
    const picked = RmbSeedGenerator.selectSeedTargets([flat], { projects: { liteco: 5 }, minLen: 50 });
    expect(picked.length).toBe(0);
  });

  it("respects the per-project cap", () => {
    const entries = Array.from({ length: 6 }, (_, i) => mkEntry(`l${i}.md`, NARRATIVE_LESSON + ` 然後 step ${i}。`));
    const picked = RmbSeedGenerator.selectSeedTargets(entries, { projects: { liteco: 2 }, minLen: 100 });
    expect(picked.length).toBe(2);
    expect(picked.every((p) => p.project === "liteco")).toBe(true);
  });
});

describe("m9 — constructor injection (no implicit production hub)", () => {
  it("throws without an explicit learningDir", () => {
    expect(() => new RmbSeedGenerator()).toThrow();
    expect(() => new RmbSeedGenerator("")).toThrow();
  });
});
