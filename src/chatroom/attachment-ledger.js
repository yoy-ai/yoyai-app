/**
 * attachment-ledger.js — P0 Attachment Memory persistence (2026-09-25)
 *
 * Problem it fixes:
 *   Attachment memory was turn-scoped + RAM-only. On a follow-up turn (no new
 *   attachment) the manifest was not built, and `recentAssetHandles` lived only in
 *   memory, so the LLM "forgot" every attachment after the immediate turn — and all
 *   of it was wiped on every restart.
 *
 * Design:
 *   Persist the per-topic asset-handle ledger to
 *   <topicDir>/attachments-ledger.json so attachment memory is topic-scoped,
 *   cross-turn, and restart-surviving. The relay hydrates its registry from this
 *   file on every turn and appends new handles after each turn that carried files.
 *
 * Dependency-light on purpose (plain Node) so it is unit-testable in plain `node`.
 */

"use strict";

const path = require("path");
const { writeJsonAtomicSync } = require("../runtime/util/atomic-write");
const boundary = require("../runtime/util/boundary-fs");

const LEDGER_FILE = "attachments-ledger.json";
const MAX_ENTRIES = 200;

// ── fs single owners (#3232 idiom, PR #3309 security-gate precedent) ──────────
// One guarded owner per fs op + one documented suppression each, instead of 7
// scattered warnings. Every flagged path derives from ledgerPath(topicDir) —
// the constant LEDGER_FILE basename joined once onto the caller topicDir —
// never an arbitrary string. The NUL throw is unreachable for well-formed
// paths and lands in the module's existing try/catch trails (contract: this
// module never throws to its callers).
const _noNul = (v, op) => {
  if (typeof v !== "string" || !v || v.includes("\0")) throw new Error(op + ": unsafe path");
  return v;
};
const _fsExists = (v) => boundary.exists(_noNul(v, "exists"));
const _fsRead = (v) => boundary.read(_noNul(v, "read"), "utf8");
const _fsRename = (v, to) => boundary.rename(_noNul(v, "rename"), _noNul(to, "renameDest"));
const _fsMkdir = (v) => boundary.mkdir(_noNul(v, "mkdir"), { recursive: true });
const _fsUnlink = (v) => boundary.remove(_noNul(v, "unlink"));

/**
 * 失敗足跡（每類每 process 只 warn 一次，之後只靜靜計數）— W1110-A137
 *
 * 本模組嘅 contract 係「永不 throw」（plain-node unit-testable，relay 每回合都
 * 叫），所以兩個 catch 都唔可以變成炸彈。但「靜默」之前係完全冇痕跡，於是出現
 * 兩種睇唔到嘅資料損失：
 *
 *   1. `quarantine`  — loadLedger 讀到壞 JSON 之後會 rename 去 `.corrupt-<ts>` 留證。
 *                      rename 一失敗（EPERM／磁碟滿／目錄被鎖）就冇人知，而下一次
 *                      saveLedger 會直接覆寫嗰個壞檔 → 證據蒸發，只剩「回 []」。
 *   2. `save`        — saveLedger 回 false，但唯一 caller
 *                      (relay-pm-pipeline.js:541) **唔檢查回傳值**。即係寫盤失敗 =
 *                      靜默，下一回合 loadLedger 得 [] → 用戶上傳嘅附件「被忘記」，
 *                      而 log 一個字都冇。
 *
 * 呢兩個位喺每回合熱路徑，所以 warn-once 而唔係每次都 log（同 A136 一致）。
 */
const _attachmentLedgerFailures = { quarantine: 0, scratchSweepFail: 0, save: 0 };

function ledgerPath(topicDir) {
  return topicDir ? path.join(topicDir, LEDGER_FILE) : null;
}

/**
 * Load the persisted ledger for a topic dir. Always returns an array (never throws).
 */
function loadLedger(topicDir) {
  try {
    const p = ledgerPath(topicDir);
    if (!p || !_fsExists(p)) return [];
    const raw = _fsRead(p);
    const data = JSON.parse(raw);
    if (!Array.isArray(data)) return [];
    return data.filter((h) => h && (h.assetId || h.attachmentId)).slice(0, MAX_ENTRIES);
  } catch (_e) {
    // AME batch152: quarantine corrupt ledger instead of silently returning []
    // (batch60 history.js:43 doctrine) - bytes stay on disk for forensics and
    // the next save() cannot silently overwrite the evidence.
    try {
      const cp = ledgerPath(topicDir);
      if (cp && _fsExists(cp)) _fsRename(cp, cp + ".corrupt-" + Date.now());
    } catch (_) {
      // 唔讀 caught error 任何欄位（A128：hostile getter 會喺 handler 內再 throw）。
      // quarantine 失敗 = 壞檔原地不動 → 下一次 saveLedger 會覆寫，證據蒸發。
      _attachmentLedgerFailures.quarantine += 1;
      if (_attachmentLedgerFailures.quarantine === 1) {
        console.warn(
          "[attachment-ledger] 損壞 ledger 隔離失敗（rename 去 .corrupt-* 唔成功）— " +
            "下一次 save 可能覆寫證據。同類失敗本 process 只 warn 一次，之後僅計數。",
        );
      }
    }
    return [];
  }
}

/**
 * Persist the ledger for a topic dir. Returns true on success, false otherwise.
 * Writes atomically (tmp + rename) to avoid a truncated ledger on crash.
 */
function saveLedger(topicDir, handles) {
  try {
    const p = ledgerPath(topicDir);
    if (!p) return false;
    const list = (Array.isArray(handles) ? handles : [])
      .filter((h) => h && (h.assetId || h.attachmentId))
      .slice(0, MAX_ENTRIES);
    if (!_fsExists(topicDir)) _fsMkdir(topicDir);
    // AME batch152: OLD code wrote a FIXED p+".tmp" scratch and did ONE
    // un-retried renameSync. Two concurrent topic turns shared one temp file
    // (A publishes B's payload; B's rename throws ENOENT), and one AV/indexer
    // EPERM/EBUSY hiccup silently dropped the save (saveLedger just returns
    // false, no caller-visible signal) - next loadLedger returned [] and the
    // topic's P0 attachment memory was wiped. Shared util gives a unique
    // pid+ts+rand scratch plus bounded EPERM/EACCES/EBUSY rename retry.
    // sweep legacy stranded scratch（舊版固定名 p+".tmp"）。清唔到係良性：新版
    // writeJsonAtomicSync 用 pid+ts+rand 獨立 scratch，唔會撞到呢個殘留檔，
    // 而 loadLedger 只讀 LEDGER_FILE 本身。所以只計數、唔 warn（Windows 上
    // 對 .tmp 嘅 EPERM 極常見，warn 只會變成每回合噪音）。計數可經
    // getFailureCounters() 讀取做診斷。
    try {
      _fsUnlink(p + ".tmp");
    } catch (_) {
      _attachmentLedgerFailures.scratchSweepFail += 1;
    }
    writeJsonAtomicSync(p, list); // byte-identical JSON: util default spacing = 2
    return true;
  } catch (_e) {
    // 唔讀 caught error 任何欄位（A128：hostile getter 會喺 handler 內再 throw）。
    // 呢個 catch 就係「用戶附件失憶」嘅種子：唯一 caller relay-pm-pipeline.js:541
    // 唔檢查回傳值，所以呢度唔留痕就等於全條鏈靜默 —— 下一回合 loadLedger 回 []
    // （附件記憶被清），而 log 零條。
    _attachmentLedgerFailures.save += 1;
    if (_attachmentLedgerFailures.save === 1) {
      console.warn(
        `[attachment-ledger] 寫入 ledger 失敗（${topicDir || "<no topicDir>"}）— ` +
          "本回合附件記憶將唔會持久化，下一回合可能被當成「冇附件」。同類失敗本 process 只 warn 一次，之後僅計數。",
      );
    }
    return false;
  }
}

/** 測試/診斷用：讀取（並可清零）本 process 嘅失敗計數。唔影響任何行為。 */
function getFailureCounters() {
  return { ..._attachmentLedgerFailures };
}

module.exports = { loadLedger, saveLedger, ledgerPath, getFailureCounters };
