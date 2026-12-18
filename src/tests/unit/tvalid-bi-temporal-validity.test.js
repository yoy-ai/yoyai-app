/**
 * T-VALID 2026-11-08 — bi-temporal validity (Zep-style valid_at/invalid_at) 單元測試
 *
 * 覆蓋（全部 os.tmpdir() 沙盒，唔碰真實記憶目錄）：
 *   W1  新 key 寫入 → validFrom 釘上、無 history、superseded 0
 *   W2  同 key 唔同值 → 舊值入 history[] 帶 invalidAt、新值 validFrom 更新、superseded=1
 *   W3  同 key 同值重寫 → history 唔增長（idempotent），validFrom 保留
 *   W4  第三次更新 → history 疊加、superseded=2
 *   R1  recall args.asOf 命中歷史版本 → historical:true + validity interval
 *   R2  recall 無 asOf → 現值、無 historical flag（零回歸）
 *   R3  legacy entry（無新 field）asOf → 冇 history 可撈 → 照返現值（fail-open）
 *   R4  asOf 喺 validFrom 之前 → 現值未生效，無 interval 命中 → 返現值（fail-open）
 *   L1  legacy 檔案更新 → 由 createdAt 建鏈，照樣工作
 */

const { describe, it, expect, beforeEach, afterEach } = global;

const fs = require("fs");
const os = require("os");
const path = require("path");

const { applyFilesMemoryFamily } = require("../../tool-handlers/executor-files-memory-family.js");

let dataDir;
let memDir;

function makeExecutor(dir) {
  class TE {
    constructor() {
      this.dataDir = dir;
    }
  }
  applyFilesMemoryFamily(TE, { _safeIntentName: (s) => String(s || "note").toLowerCase() });
  return new TE();
}

const readEntry = (key) => JSON.parse(fs.readFileSync(path.join(memDir, `${key}.json`), "utf8"));

beforeEach(() => {
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), "yoy-tvalid-"));
  memDir = path.join(dataDir, "profile", "memories");
});

afterEach(() => {
  fs.rmSync(dataDir, { recursive: true, force: true });
});

describe("T-VALID: bi-temporal validity (memory_write supersede chain)", () => {
  it("W1: new key → validFrom pinned, no history", async () => {
    const te = makeExecutor(dataDir);
    const r = await te._caseFilesMemoryFamily("memory_write", { key: "tv-phone", value: "91234567" });
    expect(r.success).toBe(true);
    const e = readEntry("tv-phone");
    expect(e.validFrom).toBe(e.updatedAt);
    expect(e.history).toBeUndefined();
    expect(e.superseded).toBe(0);
  });

  it("W2: same key different value → old value superseded into history", async () => {
    const te = makeExecutor(dataDir);
    await te._caseFilesMemoryFamily("memory_write", { key: "tv-phone", value: "91234567" });
    await new Promise((r) => setTimeout(r, 15)); // distinct timestamps
    const r2 = await te._caseFilesMemoryFamily("memory_write", { key: "tv-phone", value: "99887766" });
    expect(r2.success).toBe(true);
    const e = readEntry("tv-phone");
    expect(e.value).toBe("99887766");
    expect(e.superseded).toBe(1);
    expect(e.history).toHaveLength(1);
    expect(e.history[0].value).toBe("91234567");
    expect(e.history[0].invalidAt).toBe(e.updatedAt);
    expect(Date.parse(e.history[0].validFrom)).toBeLessThan(Date.parse(e.history[0].invalidAt));
    expect(Date.parse(e.validFrom)).toBeGreaterThan(Date.parse(e.history[0].validFrom));
  });

  it("W3: same value rewrite → idempotent, chain intact", async () => {
    const te = makeExecutor(dataDir);
    await te._caseFilesMemoryFamily("memory_write", { key: "tv-city", value: "Sydney" });
    await new Promise((r) => setTimeout(r, 15));
    await te._caseFilesMemoryFamily("memory_write", { key: "tv-city", value: "Sydney" });
    const e = readEntry("tv-city");
    expect(e.superseded).toBe(0);
    expect(e.history).toBeUndefined();
  });

  it("W4: third update → history accumulates, superseded=2", async () => {
    const te = makeExecutor(dataDir);
    await te._caseFilesMemoryFamily("memory_write", { key: "tv-car", value: "Civic" });
    await new Promise((r) => setTimeout(r, 15));
    await te._caseFilesMemoryFamily("memory_write", { key: "tv-car", value: "Model 3" });
    await new Promise((r) => setTimeout(r, 15));
    await te._caseFilesMemoryFamily("memory_write", { key: "tv-car", value: "Model Y" });
    const e = readEntry("tv-car");
    expect(e.superseded).toBe(2);
    expect(e.history).toHaveLength(2);
    expect(e.history[0].value).toBe("Civic");
    expect(e.history[1].value).toBe("Model 3");
  });
});

describe("T-VALID: as-of recall (bi-temporal read)", () => {
  const writeThree = async (te) => {
    await te._caseFilesMemoryFamily("memory_write", { key: "tv-phone", value: "91234567" });
    await new Promise((r) => setTimeout(r, 30));
    await te._caseFilesMemoryFamily("memory_write", { key: "tv-phone", value: "99887766" });
    await new Promise((r) => setTimeout(r, 30));
    await te._caseFilesMemoryFamily("memory_write", { key: "tv-phone", value: "66006600" });
  };

  it("R1: asOf in first interval → historical value served with interval", async () => {
    const te = makeExecutor(dataDir);
    await writeThree(te);
    const e = readEntry("tv-phone");
    const asOf = e.history[0].invalidAt; // moment first value died = second value lived
    const r = await te._caseFilesMemoryFamily("recall_context", { query: "99887766", asOf });
    expect(r.success).toBe(true);
    const hit = (r.results || []).find((x) => x.key === "tv-phone");
    expect(hit).toBeTruthy();
    expect(hit.value).toBe("99887766");
    expect(hit.historical).toBe(true);
    expect(hit.invalidAt).toBeTruthy();
  });

  it("R2: no asOf → current value, no historical flag (zero regression)", async () => {
    const te = makeExecutor(dataDir);
    await writeThree(te);
    const r = await te._caseFilesMemoryFamily("recall_context", { query: "66006600" });
    const hit = (r.results || []).find((x) => x.key === "tv-phone");
    expect(hit).toBeTruthy();
    expect(hit.value).toBe("66006600");
    expect(hit.historical).toBeUndefined();
  });

  it("R3: legacy entry (no fields) + asOf → fail-open returns current", async () => {
    // simulate a pre-T-VALID file on disk
    fs.mkdirSync(memDir, { recursive: true });
    const legacy = {
      key: "tv-legacy",
      value: "old-town",
      createdAt: "2026-01-01T00:00:00.000Z",
      updatedAt: "2026-01-01T00:00:00.000Z",
    };
    fs.writeFileSync(path.join(memDir, "tv-legacy.json"), JSON.stringify(legacy, null, 2));
    const te = makeExecutor(dataDir);
    const r = await te._caseFilesMemoryFamily("recall_context", {
      query: "old-town",
      asOf: "2026-02-01T00:00:00.000Z",
    });
    const hit = (r.results || []).find((x) => x.key === "tv-legacy");
    expect(hit).toBeTruthy();
    expect(hit.value).toBe("old-town");
    expect(hit.historical).toBeUndefined();
  });

  it("R4: asOf before validFrom → no interval hit → current (fail-open)", async () => {
    const te = makeExecutor(dataDir);
    await te._caseFilesMemoryFamily("memory_write", { key: "tv-new", value: "fresh-fact" });
    const r = await te._caseFilesMemoryFamily("recall_context", {
      query: "fresh-fact",
      asOf: "2020-01-01T00:00:00.000Z",
    });
    const hit = (r.results || []).find((x) => x.key === "tv-new");
    // fact did not exist in 2020; no historical chain to serve → current value (fail-open, documented)
    expect(hit).toBeTruthy();
    expect(hit.value).toBe("fresh-fact");
    expect(hit.historical).toBeUndefined();
  });

  it("L1: legacy entry update → chain built from createdAt, still works", async () => {
    fs.mkdirSync(memDir, { recursive: true });
    const legacy = {
      key: "tv-up",
      value: "v1",
      createdAt: "2026-03-01T00:00:00.000Z",
      updatedAt: "2026-03-01T00:00:00.000Z",
    };
    fs.writeFileSync(path.join(memDir, "tv-up.json"), JSON.stringify(legacy, null, 2));
    const te = makeExecutor(dataDir);
    await te._caseFilesMemoryFamily("memory_write", { key: "tv-up", value: "v2" });
    const e = readEntry("tv-up");
    expect(e.superseded).toBe(1);
    expect(e.history[0].validFrom).toBe("2026-03-01T00:00:00.000Z");
    expect(e.value).toBe("v2");
  });
});
