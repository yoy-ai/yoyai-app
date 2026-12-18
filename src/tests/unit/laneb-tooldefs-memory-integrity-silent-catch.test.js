/**
 * Lane B b25 pin — tool-defs memory-integrity silent-catch visibility
 * 契約: recall_context / memory_write 嘅 fail-open 語義零改變（pin 死回傳值），
 *       但 corrupt/skip 事件必定計數 + warn-once 見光（唔再靜靜吞）。
 */
"use strict";
const fs = require("fs");
const os = require("os");
const path = require("path");
// [2026-11-11] vi is a global (vitest globals:true) — same as describe/beforeEach below
const logger = require("../../runtime/logger");

const {
  setExecutor,
  laneBRecallErrors,
  laneBMemoryWriteErrors,
  __laneBResetMemoryIntegrityStatsForTest,
} = require("../../runtime/sdk/tool-state");
const packs = require("../../runtime/sdk/tool-defs"); // aggregator

function mkDataDir() {
  const d = fs.mkdtempSync(path.join(os.tmpdir(), "laneb-b25-"));
  fs.mkdirSync(path.join(d, "profile", "memories"), { recursive: true });
  fs.mkdirSync(path.join(d, "dci-corpus"), { recursive: true });
  return d;
}

let dataDir;
let warnSpy;
beforeEach(() => {
  dataDir = mkDataDir();
  setExecutor(null, dataDir);
  __laneBResetMemoryIntegrityStatsForTest();
  logger.warn = vi.fn(); // silence + capture
});
afterEach(() => {
  setExecutor(null, null);
  fs.rmSync(dataDir, { recursive: true, force: true });
  if (warnSpy) warnSpy.mockRestore();
});

describe("b25 recall_context fail-open visibility", () => {
  test("corrupt memory JSON body → raw-prefix fallback preserved + counted + warn-once", async () => {
    fs.writeFileSync(path.join(dataDir, "profile/memories/preference.json"), '{"key": "broken preference json body');
    const r1 = await packs.recallContext.execute({ query: "preference", limit: 5 });
    expect(r1).toContain("preference"); // fail-open: raw-prefix fallback as value (pinned)
    expect(laneBRecallErrors.corruptFiles).toBe(1);
    expect(logger.warn).toHaveBeenCalledTimes(1);
    expect(logger.warn.mock.calls[0][0]).toContain("recall_context degraded");
    // second degraded call: counter grows, warn stays single-flight
    fs.writeFileSync(path.join(dataDir, "profile/memories/preference2.json"), '{"also": "broken');
    await packs.recallContext.execute({ query: "preference", limit: 5 });
    expect(laneBRecallErrors.corruptFiles).toBe(2);
    expect(logger.warn).toHaveBeenCalledTimes(1);
  });

  test("corrupt DCI corpus line → skipped, counted, search never breaks", async () => {
    fs.writeFileSync(
      path.join(dataDir, "dci-corpus/2026-11-09.jsonl"),
      '{"not json\n{"user":"preference question","assistant":"preference answer"}\n',
    );
    const r = await packs.recallContext.execute({ query: "preference", limit: 5 });
    expect(laneBRecallErrors.dciCorruptLines).toBe(1);
    expect(r).toContain("preference"); // healthy line still surfaced (fail-open pinned)
  });

  test("healthy memories → zero visibility tax", async () => {
    fs.writeFileSync(
      path.join(dataDir, "profile/memories/clean.json"),
      JSON.stringify({ value: "relay bug fixes insight" }),
    );
    const r = await packs.recallContext.execute({ query: "relay", limit: 5 });
    expect(r).toContain("relay");
    expect(laneBRecallErrors.corruptFiles + laneBRecallErrors.skippedFiles + laneBRecallErrors.dciCorruptLines).toBe(0);
    expect(logger.warn).not.toHaveBeenCalled();
  });
});

describe("b25 memory_write createdAt rescue visibility", () => {
  test("corrupt prior entry → write proceeds, createdAt re-seeded, warn-once", async () => {
    warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {}); // [2026-11-11] jest.spyOn → vi.spyOn
    warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    fs.writeFileSync(path.join(dataDir, "profile/memories/prefs.json"), "not json at all");
    const r = await packs.memoryWrite.execute({ key: "prefs", value: "v2" });
    expect(r).toBe("Memory saved: prefs [personal/normal]"); // fail-open success string pinned
    const saved = JSON.parse(fs.readFileSync(path.join(dataDir, "profile/memories/prefs.json"), "utf8"));
    expect(saved.createdAt).toBe(saved.updatedAt); // re-seed pinned
    expect(laneBMemoryWriteErrors.createdAtRescueFailures).toBe(1);
    expect(warnSpy).toHaveBeenCalledTimes(1); // console.warn (perception pack)
    // second write, same key (prior now valid): counter holds at 1, warn stays single-flight
    await packs.memoryWrite.execute({ key: "prefs", value: "v3" });
    expect(laneBMemoryWriteErrors.createdAtRescueFailures).toBe(1);
    expect(warnSpy).toHaveBeenCalledTimes(1);
  });

  test("healthy prior entry → createdAt preserved, no warn", async () => {
    const t0 = "2020-01-01T00:00:00.000Z";
    fs.writeFileSync(path.join(dataDir, "profile/memories/k.json"), JSON.stringify({ key: "k", createdAt: t0 }));
    await packs.memoryWrite.execute({ key: "k", value: "v2" });
    const saved = JSON.parse(fs.readFileSync(path.join(dataDir, "profile/memories/k.json"), "utf8"));
    expect(saved.createdAt).toBe(t0); // preservation pinned
    expect(laneBMemoryWriteErrors.createdAtRescueFailures).toBe(0);
    expect(logger.warn).not.toHaveBeenCalled();
  });
});
