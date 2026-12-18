/**
 * memory-write-gate — m6 跨 agent 記憶准入閘的「寫入層」適配器
 *
 * admission-gate.js 係純 append 語意的四閘判定器（key 存在即拒）。
 * 但真實的記憶寫入（memory_write / 跨 agent 同步 / 記憶卡）係 **upsert** 語意：
 * 同一個 key 會被正常更新。直接把 append 判定器接上寫入路徑會擋死所有更新，
 * 所以本模組提供 upsert 語意的 `evaluateWrite()`：
 *
 *   - G1 POINTER    : 有提供 hint 時強制 pointer 式（禁全文注入）
 *   - G2 PROVENANCE : 有提供 source/evidence 時強制有效實證
 *   - G3 DEDUP      : 只擋「真正重複」——
 *                       (a) 同 key + 同值 → 視為 idempotent，唔重寫
 *                       (b) 唔同 key 但值 fingerprint 相同 → 拒（跨鍵重複入庫）
 *                     同 key + 唔同值 = 正常更新，唔算重複。
 *   - G4 IMMUTABLE  : 受保護記錄（immutable/lesson/original）原文一吋不改 → 硬拒
 *
 * 未提供 hint/source/evidence 的寫入 → 標 'unadmitted'（schemaVersion 0），
 * 檢索權重 0.5（legacy 降權），但仍然寫入，唔會靜默貶值成失敗。
 * 有提供並過閘 → schemaVersion 1，權重 1.0。
 *
 * 硬護欄：
 *   - 零改動現有 lesson 原文：受保護記錄只准寫 metadata，原文欄位永不覆寫
 *   - 原子寫入：先寫 .tmp 再 rename，避免半寫入損壞記憶檔
 *   - 零刪除：本模組冇任何 unlink / rm 路徑
 *
 * @module memory/memory-write-gate
 */

"use strict";

const fs = require("fs");
const path = require("path");
const { writeJsonAtomicSync } = require("../runtime/util/atomic-write"); // batch158: shared bounded-retry atomic write (inline scratch removed)

const {
  checkPointer,
  checkProvenance,
  checkImmutable,
  isLegacy,
  retrievalWeight,
  fingerprint,
  normalize,
  WEIGHT,
  ADMISSION_SCHEMA_VERSION,
  ADMISSION_STAMP_FIELD,
  MUTABLE_METADATA_FIELDS,
} = require("./admission-gate");

/** 寫入層額外錯誤碼（沿用 admission-gate 的語意命名） */
const WRITE_CODES = Object.freeze({
  KEY_MISSING: "KEY_MISSING",
  VALUE_MISSING: "VALUE_MISSING",
  KEY_UNSAFE: "KEY_UNSAFE",
  DUPLICATE_VALUE: "DUPLICATE_VALUE",
  LESSON_TEXT_MUTATION: "LESSON_TEXT_MUTATION",
  HINT_NOT_POINTER: "HINT_NOT_POINTER",
  PROVENANCE_WEAK: "PROVENANCE_WEAK",
});

/** 受保護（原文不可改）的欄位 */
const PROTECTED_TEXT_FIELDS = Object.freeze(["value", "content", "text", "body", "original", "lesson"]);

/** 記錄的分類狀態 */
const STATUS = Object.freeze({
  ADMITTED: "admitted",
  UNADMITTED: "unadmitted",
  DUPLICATE: "duplicate",
  REJECTED: "rejected",
});

/**
 * key 安全檢查：防止路徑穿越（key 會直接用來做檔名）
 * @param {string} key
 * @returns {{ok: boolean, code?: string, reason?: string}}
 */
function checkKey(key) {
  const k = String(key == null ? "" : key).trim();
  if (k === "") return { ok: false, code: WRITE_CODES.KEY_MISSING, reason: "key 必須存在" };
  if (k.length > 200) return { ok: false, code: WRITE_CODES.KEY_UNSAFE, reason: "key 過長（>200）" };
  if (/[/\\]|\.\./.test(k)) {
    return { ok: false, code: WRITE_CODES.KEY_UNSAFE, reason: "key 不准含路徑分隔符或 .." };
  }
  return { ok: true };
}

/**
 * 判斷記錄是否受保護（原文一吋不改）
 * @param {object|null} rec
 * @returns {boolean}
 */
function isProtectedRecord(rec) {
  if (!rec || typeof rec !== "object") return false;
  if (rec.immutable === true) return true;
  if (rec.lesson === true) return true;
  if (String(rec.type || "").toLowerCase() === "lesson") return true;
  // 有 original 原文快照 = 由 lesson 衍生，原文不可改
  if (rec.original != null) return true;
  return false;
}

/**
 * 寫入前判定（upsert 語意）
 *
 * @param {object} input
 * @param {string} input.key           記憶鍵
 * @param {*} input.value              要寫入的值
 * @param {string} [input.hint]        pointer 式路徑（提供即強制 G1）
 * @param {string} [input.source]      來源 agent（提供即強制 G2）
 * @param {string|object} [input.evidence] 實證（含路徑或數字）
 * @param {object|null} [input.target] 同 key 的現有記錄（無 = 純新增）
 * @param {Array<object>} [input.existing] 其他現有記錄（用於跨鍵 dedup，可選）
 * @returns {{
 *   ok: boolean,
 *   status: string,
 *   weight: number,
 *   code?: string,
 *   reason?: string,
 *   duplicate?: boolean,
 *   admission?: object,
 *   fingerprint?: string,
 * }}
 */
function evaluateWrite({ key, value, hint, source, evidence, target = null, existing = [] } = {}) {
  const basic = _rejectBasic({ key, value });
  if (basic) return basic;

  const immutable = _rejectImmutable({ value, target });
  if (immutable) return immutable;

  const pointer = _rejectPointer({ hint });
  if (pointer) return pointer;

  const provenance = _gateProvenance({ hint, source, evidence });
  if (provenance.verdict) return provenance.verdict;

  const dup = _gateDuplicate({ key, value, target, existing });
  if (dup.verdict) return dup.verdict;

  return {
    ok: true,
    status: provenance.admitted ? STATUS.ADMITTED : STATUS.UNADMITTED,
    weight: provenance.admitted ? WEIGHT.ADMITTED : WEIGHT.LEGACY,
    admission: _buildAdmission({ admitted: provenance.admitted, hint, source, evidence }),
    fingerprint: dup.fp,
  };
}

// ── band owners（由 evaluateWrite 機械抽取；函數體 verbatim 搬遷，行為不變）────────

// 基本檢查 band：key 合法 + value 存在
function _rejectBasic({ key, value }) {
  const keyCheck = checkKey(key);
  if (!keyCheck.ok) {
    return { ok: false, status: STATUS.REJECTED, weight: WEIGHT.REJECTED, code: keyCheck.code, reason: keyCheck.reason };
  }
  if (value === undefined) {
    return {
      ok: false,
      status: STATUS.REJECTED,
      weight: WEIGHT.REJECTED,
      code: WRITE_CODES.VALUE_MISSING,
      reason: "value 必須存在",
    };
  }
  return null;
}

// G4 IMMUTABLE band（最先做：受保護記錄連值都唔准碰）
function _rejectImmutable({ value, target }) {
  if (target && isProtectedRecord(target)) {
    const sameValue = normalize(target.value !== undefined ? target.value : target.content) === normalize(value);
    if (!sameValue) {
      return {
        ok: false,
        status: STATUS.REJECTED,
        weight: WEIGHT.REJECTED,
        code: WRITE_CODES.LESSON_TEXT_MUTATION,
        reason: "目標記錄受保護（lesson/immutable/original）——原文一吋不改，只准改 metadata",
      };
    }
    // 同值 → 唔重寫原文，視為 idempotent
    return {
      ok: true,
      status: STATUS.DUPLICATE,
      weight: retrievalWeight(target),
      duplicate: true,
      reason: "內容與現有受保護記錄相同，跳過原文寫入",
      fingerprint: fingerprint(value),
    };
  }
  return null;
}

// G1 POINTER band（有提供 hint 就必須係 pointer 式）
function _rejectPointer({ hint }) {
  if (hint !== undefined && hint !== null && String(hint).trim() !== "") {
    const p = checkPointer(hint);
    if (!p.ok) {
      return {
        ok: false,
        status: STATUS.REJECTED,
        weight: WEIGHT.REJECTED,
        code: p.code || WRITE_CODES.HINT_NOT_POINTER,
        reason: p.reason,
      };
    }
  }
  return null;
}

// G2 PROVENANCE band（有提供 source/evidence 就必須有效）；回傳 { admitted, verdict }
function _gateProvenance({ hint, source, evidence }) {
  const wantsProvenance = [hint, source, evidence].some((v) => v !== undefined && v !== null && String(v).trim() !== "");
  if (source !== undefined && source !== null && String(source).trim() !== "") {
    const pv = checkProvenance({ source, evidence });
    if (!pv.ok) {
      return {
        admitted: false,
        verdict: {
          ok: false,
          status: STATUS.REJECTED,
          weight: WEIGHT.REJECTED,
          code: pv.code || WRITE_CODES.PROVENANCE_WEAK,
          reason: pv.reason,
        },
      };
    }
    return { admitted: true, verdict: null };
  }
  if (wantsProvenance) {
    // 提供了 hint/evidence 但冇 source → provenance 不完整
    const pv = checkProvenance({ source, evidence });
    return {
      admitted: false,
      verdict: {
        ok: false,
        status: STATUS.REJECTED,
        weight: WEIGHT.REJECTED,
        code: pv.code || WRITE_CODES.PROVENANCE_WEAK,
        reason: pv.reason,
      },
    };
  }
  return { admitted: false, verdict: null };
}

// G3 DEDUP band：同 key 同值 idempotent；跨鍵 fingerprint 撞 → 拒；回傳 { fp, verdict }
function _gateDuplicate({ key, value, target, existing }) {
  const fp = fingerprint(value);
  if (target) {
    const targetValue = target.value !== undefined ? target.value : target.content;
    if (normalize(targetValue) === normalize(value)) {
      // 同 key + 同值 = idempotent
      return {
        fp,
        verdict: {
          ok: true,
          status: STATUS.DUPLICATE,
          weight: retrievalWeight(target),
          duplicate: true,
          reason: "內容與現有記錄相同，跳過重複寫入",
          fingerprint: fp,
        },
      };
    }
  }
  for (const rec of existing) {
    if (!rec || typeof rec !== "object") continue;
    if (key && rec.key === key) continue; // 同 key 更新已在上方處理
    const recFp = rec.fingerprint || (rec.value != null ? fingerprint(rec.value) : null);
    if (recFp && recFp === fp) {
      return {
        fp,
        verdict: {
          ok: false,
          status: STATUS.REJECTED,
          weight: WEIGHT.REJECTED,
          code: WRITE_CODES.DUPLICATE_VALUE,
          reason: `內容與現有記錄 ${rec.key || "(unknown)"} 重複（fingerprint ${fp}）`,
          fingerprint: fp,
        },
      };
    }
  }
  return { fp, verdict: null };
}

// admission stamp band：admitted 全章 stamp；否則 legacy unadmitted
function _buildAdmission({ admitted, hint, source, evidence }) {
  return admitted
    ? {
        schemaVersion: ADMISSION_SCHEMA_VERSION,
        status: STATUS.ADMITTED,
        source: String(source).trim(),
        hint: hint == null ? undefined : String(hint).trim(),
        evidence: evidence == null ? undefined : typeof evidence === "object" ? evidence : String(evidence).trim(),
        admittedAt: new Date().toISOString(),
        gates: ["G1_POINTER", "G2_PROVENANCE", "G3_DEDUP", "G4_IMMUTABLE"],
      }
    : {
        schemaVersion: 0,
        status: STATUS.UNADMITTED,
        reason: "未提供 source/evidence —— 標為 unadmitted，檢索權重降為 legacy 0.5",
        admittedAt: new Date().toISOString(),
      };
}

/**
 * 由判定結果組成要落盤的記錄（保留 createdAt / 原文欄位）
 * @param {object} input
 * @returns {object}
 */
function buildEntry({ key, value, domain, priority, tags, target = null, admission, updatedAt } = {}) {
  const now = updatedAt || new Date().toISOString();
  const protectedRec = isProtectedRecord(target);

  const entry = {
    key,
    value,
    domain: domain || (target && target.domain) || "personal",
    priority: priority || (target && target.priority) || "normal",
    tags: Array.isArray(tags) ? tags : (target && Array.isArray(target.tags) ? target.tags : []),
    createdAt: (target && target.createdAt) || now,
    updatedAt: now,
    [ADMISSION_STAMP_FIELD]: admission,
  };

  if (protectedRec) {
    // 受保護記錄：原文欄位一律沿用舊值，只准動 metadata
    for (const f of PROTECTED_TEXT_FIELDS) {
      if (target[f] !== undefined) entry[f] = target[f];
    }
    entry.immutable = true;
    if (target.type !== undefined) entry.type = target.type;
    if (target.original !== undefined) entry.original = target.original;
  }

  return entry;
}

/**
 * 讀取單一記憶檔（寬容：壞檔回 null，唔會 throw）
 * @param {string} memDir
 * @param {string} key
 * @returns {object|null}
 */
function readRecord(memDir, key) {
  const file = path.join(memDir, `${key}.json`);
  try {
    if (!fs.existsSync(file)) return null;
    const parsed = JSON.parse(fs.readFileSync(file, "utf8"));
    return parsed && typeof parsed === "object" ? parsed : null;
  } catch (_) {
    return null;
  }
}

/**
 * 原子寫入：先寫 .tmp 再 rename（避免半寫入損壞記憶檔）
 * @param {string} memDir
 * @param {string} key
 * @param {object} entry
 */
function atomicWrite(memDir, key, entry) {
  // batch158 (AME 2026-10-31): migrated to shared writeJsonAtomicSync. OLD body
  // used a unique scratch but ONE un-retried fs.renameSync; one transient
  // EPERM/EACCES/EBUSY on the rename (AV/indexer, batch74..157 lineage) threw
  // and admitAndWrite returned WRITE_FAILED - a dedup-checked, fully-built
  // memory admission lost to a hiccup a bounded retry survives. Shared util:
  // same unique-scratch scheme + bounded 10x retry (~426ms worst) + mkdirs +
  // byte-identical JSON.stringify(entry, null, 2) output.
  writeJsonAtomicSync(path.join(memDir, `${key}.json`), entry);
}

/**
 * 過閘並寫入（單一寫入入口）
 *
 * @param {object} input
 * @param {string} input.memDir    記憶目錄（路徑）
 * @param {string} input.key
 * @param {*} input.value
 * @param {string} [input.domain]
 * @param {string} [input.priority]
 * @param {string[]} [input.tags]
 * @param {string} [input.hint]
 * @param {string} [input.source]
 * @param {string|object} [input.evidence]
 * @param {Array<object>} [input.existing] 其他現有記錄（跨鍵 dedup，可選）
 * @returns {{ok: boolean, status: string, weight: number, code?: string, reason?: string, duplicate?: boolean, entry?: object}}
 */
function admitAndWrite(input = {}) {
  const { memDir, key } = input;
  if (!memDir) {
    return { ok: false, status: STATUS.REJECTED, weight: WEIGHT.REJECTED, code: "MEMDIR_MISSING", reason: "memDir 必須存在" };
  }
  const keyCheck = checkKey(key);
  if (!keyCheck.ok) {
    return { ok: false, status: STATUS.REJECTED, weight: WEIGHT.REJECTED, code: keyCheck.code, reason: keyCheck.reason };
  }

  const target = readRecord(memDir, String(key).trim());
  const verdict = evaluateWrite({ ...input, key: String(key).trim(), target });

  if (!verdict.ok) return verdict;
  if (verdict.duplicate) return verdict;

  const entry = buildEntry({
    key: String(key).trim(),
    value: input.value,
    domain: input.domain,
    priority: input.priority,
    tags: input.tags,
    target,
    admission: verdict.admission,
  });

  try {
    atomicWrite(memDir, String(key).trim(), entry);
  } catch (e) {
    return {
      ok: false,
      status: STATUS.REJECTED,
      weight: WEIGHT.REJECTED,
      code: "WRITE_FAILED",
      reason: `寫入失敗: ${e.message}`,
    };
  }

  return { ...verdict, entry };
}

module.exports = {
  WRITE_CODES,
  STATUS,

  checkKey,
  isProtectedRecord,
  evaluateWrite,
  buildEntry,
  readRecord,
  atomicWrite,
  admitAndWrite,
  // 便利轉出（呼叫方唔需要再 require admission-gate）
  isLegacy,
  retrievalWeight,
  MUTABLE_METADATA_FIELDS,
};
