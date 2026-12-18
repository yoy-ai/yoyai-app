/**
 * AdmissionGate — m6 跨 agent 記憶准入閘
 *
 * 目的：任何 agent（David / Brian / Charles / Fay …）寫入記憶前，必先過四閘。
 * 未過閘嘅寫入一律 fail-closed 拒絕，唔會靜默寫入。
 *
 * 四閘（依序，第一個失敗即回）：
 *   G1 POINTER   — hint 必須係 pointer 式：只准給路徑／鍵，禁止把全文注入 prompt
 *   G2 PROVENANCE— 必須有 source agent + 實證（檔案路徑或含數字嘅 note）
 *   G3 DEDUP     — 唔准重複寫入：normalized value 撞現有記錄即拒
 *   G4 IMMUTABLE — 舊記錄（尤其 lesson）原文一吋不改；只准動 metadata 欄位
 *
 * Legacy 降權：
 *   冇准入印記（schemaVersion）嘅舊檔一律標 'legacy'，檢索權重 0.5，
 *   新寫入（過閘）權重 1.0。舊檔永不改寫，只降權 — 滿足「零改動現有 lesson 原文」。
 *
 * 硬護欄：
 *   - 純函數、零 fs side-effect（可完全單元測試）
 *   - 零刪除、零覆寫；所有判斷只讀
 *
 * @module memory/admission-gate
 */

"use strict";

const crypto = require("crypto");

/** 准入 schema 版本；有印記 = 過閘新寫入 */
const ADMISSION_SCHEMA_VERSION = 1;

/** 准入印記欄位名 */
const ADMISSION_STAMP_FIELD = "admission";

/** 檢索權重 */
const WEIGHT = Object.freeze({
  ADMITTED: 1.0,
  LEGACY: 0.5,
  REJECTED: 0,
});

/** pointer 式 hint 上限（字符）。超過即視為全文注入。 */
const MAX_HINT_CHARS = 240;

/** 允許被更新的 metadata-only 欄位白名單（原文欄位永不在此列） */
const MUTABLE_METADATA_FIELDS = Object.freeze([
  "tags",
  "priority",
  "accessCount",
  "lastAccessed",
  "weight",
  "admission",
]);

/** 四個閘門代號 */
const GATES = Object.freeze({
  POINTER: "G1_POINTER",
  PROVENANCE: "G2_PROVENANCE",
  DEDUP: "G3_DEDUP",
  IMMUTABLE: "G4_IMMUTABLE",
});

/** 失敗原因碼 */
const CODES = Object.freeze({
  HINT_MISSING: "HINT_MISSING",
  HINT_NOT_POINTER: "HINT_NOT_POINTER",
  HINT_TOO_LONG: "HINT_TOO_LONG",
  SOURCE_MISSING: "SOURCE_MISSING",
  EVIDENCE_MISSING: "EVIDENCE_MISSING",
  DUPLICATE_VALUE: "DUPLICATE_VALUE",
  DUPLICATE_KEY: "DUPLICATE_KEY",
  LESSON_TEXT_MUTATION: "LESSON_TEXT_MUTATION",
  FIELD_NOT_MUTABLE: "FIELD_NOT_MUTABLE",
});

/** pointer 式 hint 合法樣式：路徑、文件引用、或 ~/ 開頭 */
const POINTER_PATTERNS = Object.freeze([
  /^~?\/[\w./\-*]+$/, // /abs/path 或 ~/path
  /^[\w.\-]+\/[\w./\-*]+$/, // rel/path
  /^[\w.\-]+\.(md|json|jsonl|js|ts|txt|docx|pdf)$/i, // 單一檔名
  /^[\w.\-]+#[\w.\-:]+$/, // file#anchor
  /^(kb|memory|lesson|file|path|case):[\w./\-:]+$/i, // 帶 scheme 引用
]);

/**
 * 正規化字串（去空白、大小寫、標點差異）用於 dedup 比對
 * @param {string} s
 * @returns {string}
 */
function normalize(s) {
  return String(s == null ? "" : s)
    .toLowerCase()
    .replace(/\s+/g, "")
    .replace(/[，。、；：！？,.;:!?'"`()（）\[\]{}]/g, "");
}

/**
 * 內容指紋（SHA-256 前 16 hex）
 * @param {string} s
 * @returns {string}
 */
function fingerprint(s) {
  return crypto.createHash("sha256").update(normalize(s), "utf8").digest("hex").slice(0, 16);
}

/**
 * G1：hint 是否為 pointer 式（只給路徑，禁止全文注入）
 * @param {string} hint
 * @returns {{ok: boolean, code?: string, reason?: string}}
 */
function checkPointer(hint) {
  if (hint == null || String(hint).trim() === "") {
    return { ok: false, code: CODES.HINT_MISSING, reason: "hint 必須存在（pointer 式：只給路徑）" };
  }
  const h = String(hint).trim();
  if (h.length > MAX_HINT_CHARS) {
    return {
      ok: false,
      code: CODES.HINT_TOO_LONG,
      reason: `hint ${h.length} chars > ${MAX_HINT_CHARS} — 疑似全文注入，只准給路徑`,
    };
  }
  // 多行 = 明顯係內容而非 pointer
  if (/\r|\n/.test(h)) {
    return {
      ok: false,
      code: CODES.HINT_NOT_POINTER,
      reason: "hint 含換行 — 疑似全文注入，只准單一路徑",
    };
  }
  const isPointer = POINTER_PATTERNS.some((re) => re.test(h));
  if (!isPointer) {
    return {
      ok: false,
      code: CODES.HINT_NOT_POINTER,
      reason: `hint 唔似 pointer（唔係路徑／檔名／scheme 引用）: "${h.slice(0, 60)}"`,
    };
  }
  return { ok: true };
}

/**
 * G2：provenance — 必須有 source agent，且 evidence 要有實證
 * evidence 合格條件：非空，且（含檔案路徑 或 含數字）
 * @param {{source?: string, evidence?: string|object}} input
 * @returns {{ok: boolean, code?: string, reason?: string}}
 */
function checkProvenance({ source, evidence } = {}) {
  if (!source || String(source).trim() === "") {
    return { ok: false, code: CODES.SOURCE_MISSING, reason: "缺少 source agent 標識" };
  }
  const ev = typeof evidence === "object" && evidence !== null ? JSON.stringify(evidence) : String(evidence ?? "");
  if (ev.trim() === "" || ev === "{}" || ev === "null") {
    return { ok: false, code: CODES.EVIDENCE_MISSING, reason: "缺少實證（note 需含檔案路徑或數字）" };
  }
  const hasPath = /[/~][\w.\-]+/.test(ev) || /[\w\-]+\.(md|json|js|ts|log)/i.test(ev);
  const hasNumber = /\d/.test(ev);
  if (!hasPath && !hasNumber) {
    return {
      ok: false,
      code: CODES.EVIDENCE_MISSING,
      reason: "實證太弱 — 需含檔案路徑或可驗證數字",
    };
  }
  return { ok: true };
}

/**
 * G3：dedup — 內容指紋撞現有記錄即拒（避免同一個 lesson 重複入庫）
 * @param {{value: string, key: string, existing?: Array<{key: string, value?: string, fingerprint?: string}>}} input
 * @returns {{ok: boolean, code?: string, reason?: string}}
 */
function checkDedup({ value, key, existing = [] } = {}) {
  const fp = fingerprint(value);
  for (const rec of existing) {
    if (key && rec.key === key) {
      return { ok: false, code: CODES.DUPLICATE_KEY, reason: `key 已存在: ${key}` };
    }
    const recFp = rec.fingerprint || (rec.value != null ? fingerprint(rec.value) : null);
    if (recFp && recFp === fp) {
      return {
        ok: false,
        code: CODES.DUPLICATE_VALUE,
        reason: `內容與現有記錄 ${rec.key || "(unknown)"} 重複（fingerprint ${fp}）`,
      };
    }
  }
  return { ok: true };
}

/**
 * G4：immutability — 舊記錄（尤其 lesson）原文一吋不改
 * @param {{target?: object, patch?: object}} input
 * @returns {{ok: boolean, code?: string, reason?: string}}
 */
function checkImmutable({ target, patch } = {}) {
  if (!target) return { ok: true }; // 純新增，無舊記錄
  if (!patch || typeof patch !== "object") return { ok: true };

  const keys = Object.keys(patch);
  if (keys.length === 0) return { ok: true };

  // lesson 原文欄位一律禁止改動
  const textFields = ["value", "content", "text", "body", "original", "lesson"];
  for (const f of textFields) {
    if (keys.includes(f)) {
      return {
        ok: false,
        code: CODES.LESSON_TEXT_MUTATION,
        reason: `禁止改動原文欄位 "${f}"（零改動現有 lesson 原文）`,
      };
    }
  }

  const illegal = keys.filter((k) => !MUTABLE_METADATA_FIELDS.includes(k));
  if (illegal.length > 0) {
    return {
      ok: false,
      code: CODES.FIELD_NOT_MUTABLE,
      reason: `只准更新 metadata 欄位；不允許: ${illegal.join(", ")}`,
    };
  }
  return { ok: true };
}

/**
 * 判斷記錄是否為 legacy（冇准入印記 = 舊檔）
 * @param {object} record
 * @returns {boolean}
 */
function isLegacy(record) {
  if (!record || typeof record !== "object") return true;
  const stamp = record[ADMISSION_STAMP_FIELD];
  if (!stamp || typeof stamp !== "object") return true;
  return stamp.schemaVersion !== ADMISSION_SCHEMA_VERSION;
}

/**
 * 檢索權重：過閘新寫入 1.0；legacy 舊檔 0.5
 * @param {object} record
 * @returns {number}
 */
function retrievalWeight(record) {
  return isLegacy(record) ? WEIGHT.LEGACY : WEIGHT.ADMITTED;
}

/**
 * 標記 legacy（不改內容，只加分類標籤 — 純回傳新物件，不 mutate 傳入值）
 * @param {object} record
 * @returns {object}
 */
function classifyLegacy(record) {
  const base = record && typeof record === "object" ? record : {};
  if (!isLegacy(base)) {
    return { ...base, classification: "admitted", weight: WEIGHT.ADMITTED };
  }
  return { ...base, classification: "legacy", weight: WEIGHT.LEGACY };
}

/**
 * AdmissionGate — 四閘判定器
 */
class AdmissionGate {
  /**
   * @param {{existing?: Array<object>}} [opts]
   */
  constructor(opts = {}) {
    this.existing = Array.isArray(opts.existing) ? opts.existing : [];
  }

  /** 更新現有記錄快照（例如寫入後重新載入索引） */
  setExisting(list) {
    this.existing = Array.isArray(list) ? list : [];
    return this;
  }

  /**
   * 逐閘判定。fail-closed：任何一閘失敗即拒絕。
   * @param {{
   *   key: string,
   *   value?: string,
   *   hint?: string,
   *   source?: string,
   *   evidence?: string|object,
   *   target?: object,
   *   patch?: object,
   *   existing?: Array<object>
   * }} input
   * @returns {{ok: boolean, gate?: string, code?: string, reason?: string, weight: number,
   *            fingerprint?: string, admission?: object}}
   */
  admit(input = {}) {
    const { key, value = "", hint, source, evidence, target, patch } = input;
    const existing = Array.isArray(input.existing) ? input.existing : this.existing;

    const checks = [
      [GATES.POINTER, () => checkPointer(hint)],
      [GATES.PROVENANCE, () => checkProvenance({ source, evidence })],
      [GATES.DEDUP, () => checkDedup({ value, key, existing })],
      [GATES.IMMUTABLE, () => checkImmutable({ target, patch })],
    ];

    for (const [gate, run] of checks) {
      const res = run();
      if (!res.ok) {
        return { ok: false, gate, code: res.code, reason: res.reason, weight: WEIGHT.REJECTED };
      }
    }

    return {
      ok: true,
      weight: WEIGHT.ADMITTED,
      fingerprint: fingerprint(value),
      admission: {
        schemaVersion: ADMISSION_SCHEMA_VERSION,
        source,
        hint: String(hint).trim(),
        admittedAt: new Date().toISOString(),
        gates: Object.values(GATES),
      },
    };
  }

  /**
   * 給檢索結果排序／降權：legacy 舊檔權重 0.5
   * @param {Array<object>} records
   * @returns {Array<object>}
   */
  applyRetrievalWeights(records = []) {
    return records.map((r) => classifyLegacy(r));
  }
}

module.exports = {
  AdmissionGate,
  GATES,
  CODES,
  WEIGHT,
  ADMISSION_SCHEMA_VERSION,
  ADMISSION_STAMP_FIELD,
  MAX_HINT_CHARS,
  MUTABLE_METADATA_FIELDS,
  checkPointer,
  checkProvenance,
  checkDedup,
  checkImmutable,
  isLegacy,
  classifyLegacy,
  retrievalWeight,
  normalize,
  fingerprint,
};
