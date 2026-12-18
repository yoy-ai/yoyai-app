/**
 * m6 跨 agent 記憶准入閘 — AdmissionGate 四閘單元測試
 *
 * 覆蓋：
 *   G1 POINTER   : 缺 hint / 全文注入 / 多行 / 超長 / 合法路徑
 *   G2 PROVENANCE: 缺 source / 缺 evidence / 弱 evidence / 合格實證
 *   G3 DEDUP     : key 重複 / 內容指紋重複 / 正常新增
 *   G4 IMMUTABLE : 改原文欄位 / 改非白名單欄位 / 只改 metadata
 *   Legacy 降權  : isLegacy / retrievalWeight 1.0 vs 0.5 / classifyLegacy 不 mutate
 *
 * 硬護欄驗證：模組零 fs side-effect（下面用純物件輸入驗證，不碰任何真實記憶檔）
 */

const { describe, it, expect } = global; // vitest globals:true (repo convention)

const {
  AdmissionGate,
  GATES,
  CODES,
  WEIGHT,
  ADMISSION_SCHEMA_VERSION,
  MAX_HINT_CHARS,
  checkPointer,
  checkProvenance,
  checkDedup,
  checkImmutable,
  isLegacy,
  classifyLegacy,
  retrievalWeight,
  normalize,
  fingerprint,
} = require("../../memory/admission-gate");

/** 合格輸入的基準（每個測試只破壞一項，確保隔離） */
function baseInput(overrides = {}) {
  return {
    key: "test-key-1",
    value: "lesson: 排程任務要用 self-contained prompt",
    hint: "~/YOY/source/tests/memory-admission-gate-test.js",
    source: "david",
    evidence: "tests/memory-admission-gate-test.js 覆蓋 18 cases",
    ...overrides,
  };
}

describe("G1 POINTER — hint 必須 pointer 式", () => {
  it("缺 hint → 拒", () => {
    const r = checkPointer(undefined);
    expect(r.ok).toBe(false);
    expect(r.code).toBe(CODES.HINT_MISSING);
  });

  it("空字串 hint → 拒", () => {
    expect(checkPointer("   ").code).toBe(CODES.HINT_MISSING);
  });

  it("全文注入（超長）→ 拒", () => {
    const r = checkPointer("~/a/" + "x".repeat(MAX_HINT_CHARS));
    expect(r.ok).toBe(false);
    expect(r.code).toBe(CODES.HINT_TOO_LONG);
  });

  it("多行內容 → 拒（疑似全文注入）", () => {
    const r = checkPointer("~/YOY/source/a.js\n另外一大段 lesson 正文");
    expect(r.ok).toBe(false);
    expect(r.code).toBe(CODES.HINT_NOT_POINTER);
  });

  it("純散文（非路徑）→ 拒", () => {
    const r = checkPointer("呢個 lesson 講嘅係記憶系統要 pointer 式");
    expect(r.ok).toBe(false);
    expect(r.code).toBe(CODES.HINT_NOT_POINTER);
  });

  it("絕對路徑 → 過", () => {
    expect(checkPointer("/Users/x/YOY/source/a.js").ok).toBe(true);
  });

  it("~ 開頭路徑 → 過", () => {
    expect(checkPointer("~/YOY/DavidParker/workspace/missions/m-mvji3v4z/mission.json").ok).toBe(true);
  });

  it("相對路徑 → 過", () => {
    expect(checkPointer("src/memory/admission-gate.js").ok).toBe(true);
  });

  it("單一檔名 → 過", () => {
    expect(checkPointer("mission.json").ok).toBe(true);
  });

  it("scheme 引用 → 過", () => {
    expect(checkPointer("kb:project/liteco").ok).toBe(true);
    expect(checkPointer("memory:user_preferences").ok).toBe(true);
  });
});

describe("G2 PROVENANCE — 必須有 source + 實證", () => {
  it("缺 source → 拒", () => {
    const r = checkProvenance({ evidence: "x 10" });
    expect(r.ok).toBe(false);
    expect(r.code).toBe(CODES.SOURCE_MISSING);
  });

  it("缺 evidence → 拒", () => {
    const r = checkProvenance({ source: "david" });
    expect(r.ok).toBe(false);
    expect(r.code).toBe(CODES.EVIDENCE_MISSING);
  });

  it("evidence 空物件 → 拒", () => {
    expect(checkProvenance({ source: "david", evidence: {} }).code).toBe(CODES.EVIDENCE_MISSING);
  });

  it("弱實證（無路徑無數字）→ 拒", () => {
    const r = checkProvenance({ source: "david", evidence: "做咗啦" });
    expect(r.ok).toBe(false);
    expect(r.code).toBe(CODES.EVIDENCE_MISSING);
  });

  it("含檔案路徑 → 過", () => {
    expect(checkProvenance({ source: "david", evidence: "src/memory/admission-gate.js" }).ok).toBe(true);
  });

  it("含數字 → 過", () => {
    expect(checkProvenance({ source: "david", evidence: "18 cases 全綠" }).ok).toBe(true);
  });

  it("物件型 evidence 序列化後合格 → 過", () => {
    expect(checkProvenance({ source: "david", evidence: { tests: 18 } }).ok).toBe(true);
  });
});

describe("G3 DEDUP — 唔准重複寫入", () => {
  const existing = [
    { key: "old-key", value: "lesson: 舊嘅內容" },
    { key: "fp-key", fingerprint: fingerprint("lesson: 另一條內容") },
  ];

  it("key 已存在 → 拒 DUPLICATE_KEY", () => {
    const r = checkDedup({ key: "old-key", value: "全新內容", existing });
    expect(r.ok).toBe(false);
    expect(r.code).toBe(CODES.DUPLICATE_KEY);
  });

  it("內容指紋重複（忽略空白/標點）→ 拒 DUPLICATE_VALUE", () => {
    const r = checkDedup({ key: "brand-new", value: "lesson:  另一條內容！", existing });
    expect(r.ok).toBe(false);
    expect(r.code).toBe(CODES.DUPLICATE_VALUE);
  });

  it("全新 key + 全新內容 → 過", () => {
    expect(checkDedup({ key: "brand-new", value: "完全唔同嘅內容", existing }).ok).toBe(true);
  });

  it("現有清單為空 → 過", () => {
    expect(checkDedup({ key: "k", value: "v", existing: [] }).ok).toBe(true);
  });
});

describe("G4 IMMUTABLE — 零改動現有 lesson 原文", () => {
  it("無舊記錄（純新增）→ 過", () => {
    expect(checkImmutable({ target: null, patch: { value: "x" } }).ok).toBe(true);
  });

  it("改 value → 拒 LESSON_TEXT_MUTATION", () => {
    const r = checkImmutable({ target: { key: "k" }, patch: { value: "新內容" } });
    expect(r.ok).toBe(false);
    expect(r.code).toBe(CODES.LESSON_TEXT_MUTATION);
  });

  it("改 content 欄位 → 拒", () => {
    expect(checkImmutable({ target: {}, patch: { content: "x" } }).code).toBe(CODES.LESSON_TEXT_MUTATION);
  });

  it("改非白名單欄位 → 拒 FIELD_NOT_MUTABLE", () => {
    const r = checkImmutable({ target: {}, patch: { created: "2020-01-01" } });
    expect(r.ok).toBe(false);
    expect(r.code).toBe(CODES.FIELD_NOT_MUTABLE);
  });

  it("只改 metadata（tags/priority）→ 過", () => {
    expect(checkImmutable({ target: {}, patch: { tags: ["a"], priority: "high" } }).ok).toBe(true);
  });

  it("空 patch → 過", () => {
    expect(checkImmutable({ target: {}, patch: {} }).ok).toBe(true);
  });
});

describe("AdmissionGate.admit — 四閘串連", () => {
  it("合格輸入 → ok，權重 1.0，帶 schemaVersion 印記", () => {
    const gate = new AdmissionGate();
    const v = gate.admit(baseInput());
    expect(v.ok).toBe(true);
    expect(v.weight).toBe(WEIGHT.ADMITTED);
    expect(v.admission.schemaVersion).toBe(ADMISSION_SCHEMA_VERSION);
    expect(v.admission.source).toBe("david");
    expect(v.admission.gates).toEqual(Object.values(GATES));
    expect(v.fingerprint).toMatch(/^[0-9a-f]{16}$/);
  });

  it("G1 最先觸發（hint 壞 + source 都壞 → 報 G1）", () => {
    const gate = new AdmissionGate();
    const v = gate.admit(baseInput({ hint: undefined, source: undefined }));
    expect(v.ok).toBe(false);
    expect(v.gate).toBe(GATES.POINTER);
  });

  it("G1 過但 G2 壞 → 報 G2", () => {
    const gate = new AdmissionGate();
    const v = gate.admit(baseInput({ source: "" }));
    expect(v.gate).toBe(GATES.PROVENANCE);
  });

  it("G3 撞現有記錄 → 報 G3", () => {
    const gate = new AdmissionGate({ existing: [{ key: "test-key-1", value: "other" }] });
    const v = gate.admit(baseInput());
    expect(v.gate).toBe(GATES.DEDUP);
    expect(v.code).toBe(CODES.DUPLICATE_KEY);
  });

  it("G4 改原文 → 報 G4，權重 0", () => {
    const gate = new AdmissionGate();
    const v = gate.admit(baseInput({ target: { key: "x" }, patch: { value: "偷改" } }));
    expect(v.gate).toBe(GATES.IMMUTABLE);
    expect(v.weight).toBe(WEIGHT.REJECTED);
  });

  it("per-call existing 覆寫 gate.existing", () => {
    const gate = new AdmissionGate({ existing: [] });
    const v = gate.admit(baseInput({ existing: [{ key: "test-key-1" }] }));
    expect(v.ok).toBe(false);
    expect(v.gate).toBe(GATES.DEDUP);
  });

  it("setExisting 更新快照", () => {
    const gate = new AdmissionGate();
    expect(gate.admit(baseInput()).ok).toBe(true);
    gate.setExisting([{ key: "test-key-1" }]);
    expect(gate.admit(baseInput()).ok).toBe(false);
  });

  it("fail-closed：所有拒絕都唔會回傳 admission 印記", () => {
    const gate = new AdmissionGate();
    const bad = [
      baseInput({ hint: null }),
      baseInput({ source: null }),
      baseInput({ evidence: null }),
      baseInput({ target: {}, patch: { content: "x" } }),
    ];
    bad.forEach((input) => {
      const v = gate.admit(input);
      expect(v.ok).toBe(false);
      expect(v.admission).toBeUndefined();
    });
  });
});

describe("Legacy 降權 — 舊檔標 legacy 0.5，新寫入 1.0", () => {
  it("無 admission 印記 → legacy", () => {
    expect(isLegacy({ key: "old", value: "舊 lesson" })).toBe(true);
  });

  it("null / 非物件 → legacy（保守 fail-closed）", () => {
    expect(isLegacy(null)).toBe(true);
    expect(isLegacy("字串")).toBe(true);
  });

  it("有正確 schemaVersion → 非 legacy", () => {
    expect(isLegacy({ admission: { schemaVersion: ADMISSION_SCHEMA_VERSION } })).toBe(false);
  });

  it("有但 schemaVersion 唔對 → 仍然 legacy", () => {
    expect(isLegacy({ admission: { schemaVersion: 999 } })).toBe(true);
  });

  it("retrievalWeight：legacy 0.5 / admitted 1.0", () => {
    expect(retrievalWeight({ value: "舊" })).toBe(WEIGHT.LEGACY);
    expect(retrievalWeight({ admission: { schemaVersion: ADMISSION_SCHEMA_VERSION } })).toBe(WEIGHT.ADMITTED);
  });

  it("classifyLegacy 唔 mutate 傳入物件（零改動原文）", () => {
    const rec = { key: "old", value: "原文一吋不改" };
    const frozen = JSON.stringify(rec);
    const out = classifyLegacy(rec);
    expect(JSON.stringify(rec)).toBe(frozen);
    expect(out.classification).toBe("legacy");
    expect(out.weight).toBe(WEIGHT.LEGACY);
    expect(out.value).toBe("原文一吋不改");
  });

  it("applyRetrievalWeights 對陣列逐筆降權", () => {
    const gate = new AdmissionGate();
    const out = gate.applyRetrievalWeights([
      { key: "a", value: "舊" },
      { key: "b", value: "新", admission: { schemaVersion: ADMISSION_SCHEMA_VERSION } },
    ]);
    expect(out[0].weight).toBe(WEIGHT.LEGACY);
    expect(out[1].weight).toBe(WEIGHT.ADMITTED);
  });
});

describe("工具函數", () => {
  it("normalize 去空白/大小寫/標點", () => {
    expect(normalize(" A b, C。")).toBe("abc");
  });

  it("fingerprint 穩定且 16 hex", () => {
    const a = fingerprint("同一段內容");
    expect(a).toBe(fingerprint("  同一段內容  "));
    expect(a).toMatch(/^[0-9a-f]{16}$/);
  });

  it("不同內容指紋不同", () => {
    expect(fingerprint("甲")).not.toBe(fingerprint("乙"));
  });
});
