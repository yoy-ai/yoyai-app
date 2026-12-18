"use strict";

/**
 * credential-capture E2E — P6-2 驗收
 *
 * 證明四件事（靠斷言，唔靠聲稱）：
 *   E1 對話畀密碼 + URL → 自動入庫（唔需要人記得叫 CLI）
 *   E2 零明文：vault 檔內冇 secret 原值
 *   E3 listCredentials 永不洩密（可安全貼上對話）
 *   E4 無站點可辨 → 跳過（寧缺勿錯）／ 純閒聊 → 零誤報
 *   E5 再畀新密碼 = 輪替，舊值喺磁碟上消失
 *   E6 入口永不拋錯（畸形輸入 / 非字串）
 */

const assert = require("assert");
const fs = require("fs");
const os = require("os");
const path = require("path");

const vault = require("../../src/runtime/credential-vault");
const capture = require("../../src/runtime/credential-capture");

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), "yoy-cred-capture-e2e-"));
const opts = { dir: TMP, dataDir: TMP };

let pass = 0;
let fail = 0;
function ok(name, cond, extra) {
  if (cond) {
    pass++;
    console.log(`  ✅ ${name}`);
  } else {
    fail++;
    console.log(`  ❌ ${name}${extra ? " — " + extra : ""}`);
    process.exitCode = 1;
  }
}

console.log("=== Credential Capture E2E (P6-2) ===\n");
console.log("vault dir:", TMP, "\n");

const SECRET_1 = "Hosp!tality#2026-abc";
const SECRET_2 = "Rotated#2026-xyz-99";

/* E1 + E2 ─ 訊息入口自動捕獲 ─────────────────────────────────────────── */
console.log("[E1] 對話畀密碼 + URL → 自動入庫");
const msg1 = `幫我登入 https://litecohospitality.com.au/site-admin 帳號 AndyDesign 密碼：${SECRET_1}`;
const r1 = capture.captureFromMessage(msg1, { ...opts, source: "e2e" });
ok("captureFromMessage ok", r1.ok === true, JSON.stringify(r1).slice(0, 200));
ok("捕獲 1 條憑證", r1.captured.length === 1, JSON.stringify(r1.captured));
ok(
  "站點由 URL 推斷正確",
  r1.captured[0] && r1.captured[0].site === "litecohospitality.com.au",
  JSON.stringify(r1.captured[0]),
);
ok("回傳只有遮罩（不含原文）", !JSON.stringify(r1).includes(SECRET_1));

const rec1 = vault.lookupCredential("litecohospitality.com.au", opts);
ok("lookup 取回原值（同機重啟等價）", rec1.ok === true && rec1.secret === SECRET_1);

console.log("\n[E2] 零明文");
const vaultFile = vault.vaultPath(opts);
const disk = fs.readFileSync(vaultFile, "utf8");
ok("vault 檔不含明文 secret", !disk.includes(SECRET_1));
ok("vault 檔含 yoyfs1 密封 blob", disk.includes("yoyfs1|"));
ok(
  "vault 檔 mode 600",
  (fs.statSync(vaultFile).mode & 0o777) === 0o600,
  (fs.statSync(vaultFile).mode & 0o777).toString(8),
);

/* E3 ─ 索引永不洩密 ─────────────────────────────────────────────────── */
console.log("\n[E3] listCredentials 永不洩密");
const rows = vault.listCredentials(opts);
ok("索引有 1 條記錄", rows.length === 1, String(rows.length));
ok("記錄標記 hasSecret", rows[0].hasSecret === true);
ok("索引序列化不含明文", !JSON.stringify(rows).includes(SECRET_1));

/* E4 ─ 誤報 / 亂認站 防護 ────────────────────────────────────────────── */
console.log("\n[E4] 誤報與亂認站防護");
const chat = "你好，今日悉尼天氣好好，記得食早餐。";
const rChat = capture.captureFromMessage(chat, opts);
ok("純閒聊：零捕獲", rChat.ok === true && rChat.captured.length === 0, JSON.stringify(rChat.captured));

const noSite = `密碼：${SECRET_2}`;
const rNoSite = capture.captureFromMessage(noSite, opts);
ok("無站點可辨：零捕獲", rNoSite.captured.length === 0, JSON.stringify(rNoSite.captured));
ok(
  "無站點可辨：標記 site-unknown",
  (rNoSite.skipped || []).some((s) => s.reason === "site-unknown"),
  JSON.stringify(rNoSite.skipped),
);
ok("無站點：唔會污染現有記錄", vault.lookupCredential("litecohospitality.com.au", opts).secret === SECRET_1);

/* E5 ─ 輪替 ─────────────────────────────────────────────────────────── */
console.log("\n[E5] 再畀新密碼 = 輪替");
const msg2 = `litecohospitality 新密碼：${SECRET_2}`;
const r2 = capture.captureFromMessage(msg2, { ...opts, source: "e2e" });
ok(
  "輪替捕獲成功（站點由已知站名推斷）",
  r2.captured.length === 1 && r2.captured[0].site === "litecohospitality.com.au",
  JSON.stringify(r2.captured),
);
const rec2 = vault.lookupCredential("litecohospitality.com.au", opts);
ok("最新密碼生效", rec2.secret === SECRET_2);
const disk2 = fs.readFileSync(vaultFile, "utf8");
ok("舊密碼已從磁碟消失", !disk2.includes(SECRET_1));
ok("新密碼亦不在明文", !disk2.includes(SECRET_2));

/* E6 ─ 入口永不拋錯 ─────────────────────────────────────────────────── */
console.log("\n[E6] 入口永不拋錯");
for (const bad of [null, undefined, 123, {}, [], ""]) {
  let threw = false;
  let res;
  try {
    res = capture.captureFromMessage(bad, opts);
  } catch (e) {
    threw = true;
  }
  ok(`畸形輸入 ${JSON.stringify(bad)} 唔拋錯`, threw === false && res && res.ok === true);
}

/* 收尾 ──────────────────────────────────────────────────────────────── */
console.log(`\n=== ${pass} assertions passed, ${fail} failed ===`);
if (fail === 0) console.log("✅ ALL E2E TESTS PASSED");
