/**
 * _lineage-amendments.js — declared-amendment lineage records (W61, 2026-10-18)
 *
 * 問題: R23 (index-tail byte-equal tail) 同 R27 (channel-save zone sha256) 用
 *   「byte-verbatim / sha256」釘死一段由 pinned commit 抽出嘅血統區段。呢個 pin
 *   係好嘅 — 佢證明 split 冇偷偷改語義。但佢同時令區段入面嘅真 bug 改唔到:
 *   一改 byte 就唔等於 pin，守衛紅，於是 bug 被「合法地」留低。
 *
 * 解法: 唔係放鬆守衛，而係**把修改變成可審計嘅血統修改記錄**。
 *   守衛仍然係硬 pin — 任何**未宣告**嘅改動照樣 fail。只有明文列出、逐條對得上
 *   嘅 amendment 才被接受，而且:
 *     - `from` 必須在 pinned 原文**恰好出現一次**（否則 fail: 錨點歧義）
 *     - `to` 必須同 `from` 唔同（否則 fail: 空 amendment 想刷存在感）
 *     - `to` 嘅 sha256 會被記錄，令「今次改咗咩」有 stable digest
 *   即係: 由「唔准改」變成「改咗要簽名」。呢個就係 deferred-site 嘅遷移路徑。
 *
 * 無外部依賴（只用 crypto），可以被 CJS test 檔 require。
 */
const { createHash } = require("crypto");

function sha256(text) {
  return createHash("sha256").update(text).digest("hex");
}

/**
 * @param {string} pinned      pinned source (already sliced to the zone)
 * @param {Array<{id:string, from:string, to:string, why:string}>} amendments
 * @returns {{ok:boolean, text:string, errors:string[], applied:Array}}
 */
function applyAmendments(pinned, amendments) {
  let text = pinned;
  const errors = [];
  const applied = [];

  if (!Array.isArray(amendments)) {
    return { ok: false, text, errors: ["amendments must be an array"], applied };
  }

  for (const a of amendments) {
    if (!a || typeof a.from !== "string" || typeof a.to !== "string") {
      errors.push("amendment missing string from/to");
      continue;
    }
    if (!a.id) errors.push("amendment missing id (audit trail requires one)");
    if (a.from === a.to) {
      errors.push(`amendment ${a.id}: 'to' identical to 'from' (no-op amendment)`);
      continue;
    }
    const first = text.indexOf(a.from);
    if (first < 0) {
      errors.push(`amendment ${a.id}: 'from' text not found in pinned source (anchor drifted)`);
      continue;
    }
    const second = text.indexOf(a.from, first + 1);
    if (second >= 0) {
      errors.push(`amendment ${a.id}: 'from' text occurs more than once (ambiguous anchor)`);
      continue;
    }
    text = text.slice(0, first) + a.to + text.slice(first + a.from.length);
    applied.push({ id: a.id, sha256: sha256(a.to), why: a.why || "" });
  }

  return { ok: errors.length === 0, text, errors, applied };
}

module.exports = { applyAmendments, sha256 };
