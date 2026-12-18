/**
 * m6 跨 agent 記憶准入閘 — memory-write-gate（寫入層 / upsert 語意）單元測試
 *
 * 覆蓋：
 *   - 過閘寫入 → status admitted、權重 1.0、帶 schemaVersion 1 印記
 *   - 未提供 source/evidence → status unadmitted、權重 0.5（legacy 降權）但仍寫入
 *   - 同 key + 同值 → idempotent，唔重寫（duplicate）
 *   - 唔同 key + 相同值 → 拒（跨鍵重複入庫）
 *   - 同 key + 唔同值（非受保護）→ 正常更新
 *   - 受保護記錄（lesson/immutable/original）改原文 → 硬拒，原文一吋不改
 *   - hint 全文注入 / 非 pointer → 拒
 *   - key 路徑穿越 → 拒
 *   - 原子寫入：留低嘅 .tmp 唔會殘留成垃圾檔
 *
 * 全部用 os.tmpdir() 沙盒，唔碰真實記憶目錄。
 */

const { describe, it, expect, beforeEach, afterEach } = global;

const fs = require("fs");
const os = require("os");
const path = require("path");

const {
  admitAndWrite,
  evaluateWrite,
  buildEntry,
  checkKey,
  isProtectedRecord,
  readRecord,
  STATUS,
  WRITE_CODES,
} = require("../../memory/memory-write-gate");

const { WEIGHT } = require("../../memory/admission-gate");

let memDir;

beforeEach(() => {
  memDir = fs.mkdtempSync(path.join(os.tmpdir(), "yoy-mwg-"));
});

afterEach(() => {
  // 唔用 rm：遞歸清理沙盒目錄（測試專用，非 repo 檔案）
  try {
    fs.rmSync(memDir, { recursive: true, force: true });
  } catch (_) {
    /* ignore */
  }
});

function seed(key, record) {
  fs.writeFileSync(path.join(memDir, `${key}.json`), JSON.stringify(record, null, 2));
}

const PROVENANCE = {
  source: "david",
  evidence: "src/memory/memory-write-gate.js 45 tests green",
  hint: "~/YOY/source/src/memory/memory-write-gate.js",
};

describe("checkKey — 路徑穿越防護", () => {
  it("空 key → 拒", () => {
    expect(checkKey("").ok).toBe(false);
    expect(checkKey("").code).toBe(WRITE_CODES.KEY_MISSING);
  });
  it("含 / → 拒", () => {
    expect(checkKey("../etc/passwd").ok).toBe(false);
  });
  it("含 .. → 拒", () => {
    expect(checkKey("a..b").ok).toBe(false);
  });
  it("正常 key → 過", () => {
    expect(checkKey("user_preferences").ok).toBe(true);
  });
});

describe("過閘寫入 — admitted 權重 1.0", () => {
  it("齊 provenance → admitted + schemaVersion 1", () => {
    const r = admitAndWrite({ memDir, key: "k-admitted", value: "hello", ...PROVENANCE });
    expect(r.ok).toBe(true);
    expect(r.status).toBe(STATUS.ADMITTED);
    expect(r.weight).toBe(1.0);

    const onDisk = readRecord(memDir, "k-admitted");
    expect(onDisk.admission.schemaVersion).toBe(1);
    expect(onDisk.admission.source).toBe("david");
    expect(onDisk.value).toBe("hello");
  });

  it("印記含四閘清單", () => {
    const r = admitAndWrite({ memDir, key: "k-gates", value: "v1", ...PROVENANCE });
    expect(r.entry.admission.gates).toHaveLength(4);
  });
});

describe("未過閘寫入 — unadmitted 降權 0.5 但仍寫入", () => {
  it("冇 source/evidence → unadmitted + 0.5", () => {
    const r = admitAndWrite({ memDir, key: "k-plain", value: "plain value" });
    expect(r.ok).toBe(true);
    expect(r.status).toBe(STATUS.UNADMITTED);
    expect(r.weight).toBe(WEIGHT.LEGACY);

    const onDisk = readRecord(memDir, "k-plain");
    expect(onDisk.admission.schemaVersion).toBe(0);
    expect(onDisk.admission.status).toBe("unadmitted");
  });

  it("有 hint 但冇 source → 拒（provenance 不完整）", () => {
    const r = admitAndWrite({ memDir, key: "k-half", value: "v", hint: "~/a/b.js" });
    expect(r.ok).toBe(false);
    // 缺 source → checkProvenance 回 SOURCE_MISSING（比籠統的 PROVENANCE_WEAK 更精確）
    expect(r.code).toBe("SOURCE_MISSING");
    expect(fs.existsSync(path.join(memDir, "k-half.json"))).toBe(false);
  });
});

describe("G1 — hint 必須 pointer 式", () => {
  it("全文注入（超長）→ 拒", () => {
    const r = admitAndWrite({
      memDir,
      key: "k-inject",
      value: "v",
      source: "david",
      evidence: "note 123",
      hint: "x".repeat(400),
    });
    expect(r.ok).toBe(false);
  });

  it("多行 hint → 拒", () => {
    const r = admitAndWrite({
      memDir,
      key: "k-multiline",
      value: "v",
      source: "david",
      evidence: "note 123",
      hint: "~/a/b.js\n~/c/d.js",
    });
    expect(r.ok).toBe(false);
  });

  it("純散文 hint → 拒", () => {
    const r = admitAndWrite({
      memDir,
      key: "k-prose",
      value: "v",
      source: "david",
      evidence: "note 123",
      hint: "今日天氣好好所以我地去左飲茶",
    });
    expect(r.ok).toBe(false);
  });
});

describe("G3 — dedup 只擋真正重複", () => {
  it("同 key + 同值 → idempotent，唔重寫", () => {
    const first = admitAndWrite({ memDir, key: "k-dup", value: "same value", ...PROVENANCE });
    expect(first.ok).toBe(true);
    const stampAt = readRecord(memDir, "k-dup").updatedAt;

    const second = admitAndWrite({ memDir, key: "k-dup", value: "same value", ...PROVENANCE });
    expect(second.ok).toBe(true);
    expect(second.duplicate).toBe(true);
    expect(second.status).toBe(STATUS.DUPLICATE);
    // updatedAt 冇被改寫 = 真係冇重寫
    expect(readRecord(memDir, "k-dup").updatedAt).toBe(stampAt);
  });

  it("同 key + 唔同值（非受保護）→ 正常更新", () => {
    admitAndWrite({ memDir, key: "k-upd", value: "v1", ...PROVENANCE });
    const r = admitAndWrite({ memDir, key: "k-upd", value: "v2", ...PROVENANCE });
    expect(r.ok).toBe(true);
    expect(r.duplicate).toBeUndefined();
    expect(readRecord(memDir, "k-upd").value).toBe("v2");
  });

  it("唔同 key + 相同值 → 拒 DUPLICATE_VALUE", () => {
    seed("existing-key", { key: "existing-key", value: "duplicated payload" });
    const r = evaluateWrite({
      key: "new-key",
      value: "duplicated payload",
      existing: [readRecord(memDir, "existing-key")],
    });
    expect(r.ok).toBe(false);
    expect(r.code).toBe(WRITE_CODES.DUPLICATE_VALUE);
  });

  it("空白/標點差異仍算重複", () => {
    const r = evaluateWrite({
      key: "new-key-2",
      value: "duplicated   payload!!",
      existing: [{ key: "e2", value: "duplicated payload" }],
    });
    expect(r.ok).toBe(false);
  });
});

describe("G4 — 受保護記錄原文一吋不改", () => {
  const lessonRec = {
    key: "lesson-1",
    value: "原始 lesson 全文，一吋不改",
    type: "lesson",
    lesson: true,
    immutable: true,
    original: "原始 lesson 全文，一吋不改",
    createdAt: "2026-01-01T00:00:00.000Z",
  };

  it("isProtectedRecord 認得 lesson/immutable/original", () => {
    expect(isProtectedRecord(lessonRec)).toBe(true);
    expect(isProtectedRecord({ key: "x", value: "y" })).toBe(false);
    expect(isProtectedRecord(null)).toBe(false);
  });

  it("改原文 → 硬拒 LESSON_TEXT_MUTATION", () => {
    seed("lesson-1", lessonRec);
    const r = admitAndWrite({ memDir, key: "lesson-1", value: "被篡改的內容", ...PROVENANCE });
    expect(r.ok).toBe(false);
    expect(r.code).toBe(WRITE_CODES.LESSON_TEXT_MUTATION);
    // 原文完全冇變
    expect(readRecord(memDir, "lesson-1").value).toBe(lessonRec.value);
  });

  it("同值重寫 → duplicate，原文仍然不变", () => {
    seed("lesson-1", lessonRec);
    const r = admitAndWrite({ memDir, key: "lesson-1", value: lessonRec.value, ...PROVENANCE });
    expect(r.ok).toBe(true);
    expect(r.duplicate).toBe(true);
    expect(readRecord(memDir, "lesson-1").value).toBe(lessonRec.value);
  });

  it("buildEntry 對受保護記錄永不覆寫原文欄位", () => {
    const entry = buildEntry({
      key: "lesson-1",
      value: "新內容（唔應該出現）",
      target: lessonRec,
      admission: { schemaVersion: 1, status: "admitted" },
    });
    expect(entry.value).toBe(lessonRec.value);
    expect(entry.original).toBe(lessonRec.original);
    expect(entry.immutable).toBe(true);
    expect(entry.createdAt).toBe(lessonRec.createdAt);
  });
});

describe("原子寫入", () => {
  it("寫入後冇殘留 .tmp 檔", () => {
    admitAndWrite({ memDir, key: "k-atomic", value: "v", ...PROVENANCE });
    const leftovers = fs.readdirSync(memDir).filter((f) => f.endsWith(".tmp"));
    expect(leftovers).toHaveLength(0);
  });

  it("目錄唔存在時自動建立", () => {
    const nested = path.join(memDir, "deep", "memories");
    const r = admitAndWrite({ memDir: nested, key: "k-nested", value: "v", ...PROVENANCE });
    expect(r.ok).toBe(true);
    expect(fs.existsSync(path.join(nested, "k-nested.json"))).toBe(true);
  });

  it("memDir 缺失 → 拒", () => {
    const r = admitAndWrite({ key: "k", value: "v" });
    expect(r.ok).toBe(false);
    expect(r.code).toBe("MEMDIR_MISSING");
  });
});

describe("跨 agent 場景", () => {
  it("三個 agent 各自寫入同一 key → 最後一個 source 記錄在印記", () => {
    admitAndWrite({ memDir, key: "shared", value: "v1", ...PROVENANCE, source: "david" });
    admitAndWrite({ memDir, key: "shared", value: "v2", ...PROVENANCE, source: "brian" });
    const r = admitAndWrite({ memDir, key: "shared", value: "v3", ...PROVENANCE, source: "charles" });
    expect(r.entry.admission.source).toBe("charles");
    expect(readRecord(memDir, "shared").value).toBe("v3");
  });

  it("legacy 舊檔（冇印記）檢索權重 0.5", () => {
    seed("legacy-1", { key: "legacy-1", value: "舊記憶，冇准入印記" });
    // 冇 provenance 的新寫入 → unadmitted，維持 legacy 0.5
    const plain = evaluateWrite({ key: "legacy-1", value: "新內容", target: readRecord(memDir, "legacy-1") });
    expect(plain.ok).toBe(true);
    expect(plain.weight).toBe(0.5);

    // 有 provenance → 過閘，升到 1.0
    const admitted = evaluateWrite({
      key: "legacy-1",
      value: "新內容",
      target: readRecord(memDir, "legacy-1"),
      ...PROVENANCE,
    });
    expect(admitted.weight).toBe(1.0);
  });
});
