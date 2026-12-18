"use strict";

/**
 * credential-capture.js — P6-2 憑證自動捕獲接線（訊息入口）
 *
 * WHY
 *   Custody v2 已經有加密保險庫（credential-vault.js，selftest 26/26），
 *   但佢係「被動」嘅：要有人記得叫 `yoy-cred set` 才會入庫。
 *   Boss 喺對話直接畀密碼嘅時候，仍然靠「自律記得」——呢個就係漏洞。
 *   本模組把「偵測 → 入庫」變成入口自動行為：訊息一到就掃、有就封存入庫。
 *
 * IRON RULES（同 vault 一致，寫死喺 code）
 *   1. 永不明文：只經 captureCredential()（AES-256-GCM / yoyfs1）
 *   2. 永不拋錯：本模組任何失敗只回報，唔准阻斷一個對話回合
 *   3. 永不複述密碼：回傳只有遮罩（describeMatch），唔會回 secret
 *   4. 唔會亂認站：搵唔到可辨識站點 → 跳過（site-unknown），寧缺勿錯
 *   5. 可重複呼叫：同一站再畀新密碼 = 輪替（captureCredential 本身 latest-wins）
 *
 * 設計取捨：站點判定順序 ＝ opts.site → 訊息內 URL → 已知保險庫站點名 → 跳過
 */

const fs = require("fs");
const os = require("os");
const path = require("path");

const vault = require("./credential-vault");

/** 呢啲 kind 係「識別用」唔係秘密，唔應該當 secret 入庫 */
const NON_SECRET_KINDS = new Set(["username", "user", "login", "account", "email", "site", "url"]);

/** 訊息太長唔掃（避免每回合成本爆炸；正常人唔會貼 20K 密碼） */
const MAX_SCAN_CHARS = 20000;
/** 太短唔掃（少於 8 字不可能有 site+secret） */
const MIN_SCAN_CHARS = 8;

let _cachedDir = null;

/**
 * 失敗足跡（每類每 process 只 warn 一次，之後只靜靜計數）。
 *
 * IRON RULE 2 不變：本模組仍然永不 throw、永不阻斷對話回合。
 * 但「為何冇入庫」必須留痕 —— 本模組有兩個會靜默吞掉因果嘅位：
 *   1. vault 目錄探測失敗   → 探測失敗都係回同一條預設路徑（唔會跳去第二個位），
 *                             憑證唔會寫錯地方；條 warn 保留咗「點解睇唔到」嘅足跡
 *   2. 已知站點查詢失敗     → 只剩 URL 判定，明明有密碼都會當 site-unknown 跳過
 * 呢兩個位喺熱路徑（每回合），所以用 warn-once 而唔係每次都 log。
 */
const _credCaptureFailures = { vaultDirProbe: 0, knownSiteLookup: 0 };

/**
 * 預設 vault 目錄 —— 必須同 CLI (scripts/yoy-cred.js defaultDir) 用完全同一條規則，
 * 否則入口會寫去第二個檔案，變成「入咗庫但搵唔到」。
 *
 * 規則（兩邊一模一樣，唔好單邊改）：
 *   1. opts.dir / $YOY_CREDENTIAL_DIR —— 明確指定優先
 *   2. $YOY_DATA_ROOT/profile/credentials —— per-instance data root（得 HQ build 先有）
 *   3. $HOME/YOY/profile/credentials —— 冇 data root 時嘅唯一預設
 *
 * 出貨 code 唔寫死任何 agent／機器名：用戶機唔會因為搵唔到某個內部目錄
 * 而被整一個內部目錄出嚟。
 */
function resolveVaultDir(opts = {}) {
  if (opts.dir) return opts.dir;
  if (process.env.YOY_CREDENTIAL_DIR) return process.env.YOY_CREDENTIAL_DIR;
  if (_cachedDir && fs.existsSync(_cachedDir)) return _cachedDir;

  const home = process.env.HOME || os.homedir();
  const dataRoot = process.env.YOY_DATA_ROOT;
  const p = dataRoot ? path.join(dataRoot, "profile", "credentials") : path.join(home, "YOY", "profile", "credentials");
  try {
    if (fs.existsSync(p)) {
      _cachedDir = p;
      return p;
    }
  } catch (_) {
    // 唔讀 caught error 任何欄位（hostile getter 會喺 handler 內再 throw）
    _credCaptureFailures.vaultDirProbe += 1;
    if (_credCaptureFailures.vaultDirProbe === 1) {
      console.warn(
        `[credential-capture] vault 目錄探測失敗（${p}）— ` +
          "回同一條預設路徑。同類失敗本 process 只 warn 一次，之後僅計數。",
      );
    }
  }
  return p;
}

function vaultOpts(opts = {}) {
  const dir = resolveVaultDir(opts);
  // keystore 放喺 profile/ 上層，同 CLI 完全一致
  return { dir, dataDir: opts.dataDir || process.env.YOY_CRED_KEYSTORE_DIR || path.dirname(dir) };
}

/** 由訊息推斷站點：URL → 已知站點名 → 空 */
function inferSite(text, opts = {}) {
  if (opts.site) {
    const s = vault.normaliseSite(opts.site);
    if (s) return s;
  }

  // 1) 訊息內任何 http(s) URL
  const urlRe = /https?:\/\/([a-z0-9][a-z0-9.\-]{2,80}\.[a-z]{2,20})/gi;
  let m;
  while ((m = urlRe.exec(text)) !== null) {
    const s = vault.normaliseSite(m[1]);
    if (s && s.includes(".")) return s;
  }

  // 2) 已知保險庫站點被「叫名」（例如只寫 example.com）
  try {
    const known = vault.listCredentials(vaultOpts(opts));
    const lower = text.toLowerCase();
    for (const rec of known) {
      const site = String(rec.site || "").toLowerCase();
      if (!site) continue;
      const label = site.split(".")[0];
      if (lower.includes(site) || (label.length >= 4 && lower.includes(label))) return site;
    }
  } catch (_) {
    // 唔讀 caught error 任何欄位（hostile getter 會喺 handler 內再 throw）。
    // 呢個 catch 吞掉嘅係「已知站點」呢條判定線：vault 讀唔到就只剩 URL 判定，
    // 有密碼但只寫站名（例如 example.com）= 靜默 site-unknown 跳過。
    _credCaptureFailures.knownSiteLookup += 1;
    if (_credCaptureFailures.knownSiteLookup === 1) {
      console.warn(
        "[credential-capture] 已知站點查詢失敗（沙盒／vault 未初始化／解密失敗）— " +
          "本回合只靠訊息內 URL 判站。同類失敗本 process 只 warn 一次，之後僅計數。",
      );
    }
  }

  return "";
}

/** kind → secretType（vault schema 用） */
function toSecretType(kind) {
  const k = String(kind || "").toLowerCase();
  if (k.includes("api") || k.includes("key") || k.includes("sk-")) return "api_key";
  if (k.includes("token") || k.includes("jwt") || k.includes("bearer")) return "token";
  if (k.includes("private") || k.includes("pem")) return "private_key";
  return "password";
}

/** 由訊息揀一個帳號（有就用，冇就用空，交返 vault 保留舊值） */
function pickAccount(matches) {
  const ident = matches.find((x) => NON_SECRET_KINDS.has(String(x.kind || "").toLowerCase()));
  if (ident && ident.value) return String(ident.value).trim();
  const email = String((matches.find((x) => String(x.value || "").includes("@")) || {}).value || "");
  return email.trim();
}

/**
 * 訊息入口主函數。
 *
 * @param {string} text  用戶訊息原文
 * @param {object} [opts] { dir, dataDir, site, source }
 * @returns {{ok:boolean, captured:Array, skipped:Array, error?:string}}
 *          永不 throw；captured/skipped 只含遮罩資訊
 */
function captureFromMessage(text, opts = {}) {
  const captured = [];
  const skipped = [];

  try {
    if (typeof text !== "string") return { ok: true, captured, skipped };
    const body = text.trim();
    if (body.length < MIN_SCAN_CHARS || body.length > MAX_SCAN_CHARS) {
      return { ok: true, captured, skipped };
    }

    const matches = vault.detectCredentials(body);
    if (!matches || matches.length === 0) return { ok: true, captured, skipped };

    const secrets = matches.filter((x) => x && x.value && !NON_SECRET_KINDS.has(String(x.kind || "").toLowerCase()));
    if (secrets.length === 0) return { ok: true, captured, skipped };

    const site = inferSite(body, opts);
    if (!site) {
      for (const s of secrets) skipped.push({ kind: s.kind, reason: "site-unknown" });
      return { ok: true, captured, skipped };
    }

    const account = pickAccount(matches);
    for (const s of secrets) {
      const res = vault.captureCredential(
        {
          site,
          account,
          secret: s.value,
          secretType: toSecretType(s.kind),
          notes: "auto-captured at message inlet (P6-2)",
          tags: ["auto-capture", opts.source || "message"],
        },
        vaultOpts(opts),
      );
      if (res && res.ok) {
        captured.push({
          site: res.site,
          kind: s.kind,
          secretType: toSecretType(s.kind),
          masked: vault.describeMatch(s), // 只有遮罩，永不含原值
        });
      } else {
        skipped.push({ kind: s.kind, reason: (res && res.error) || "capture-failed" });
      }
    }

    return { ok: true, captured, skipped };
  } catch (e) {
    // IRON RULE 2：入口永不因為憑證而爆
    return { ok: false, captured, skipped, error: e.message };
  }
}

module.exports = { captureFromMessage, inferSite, toSecretType, resolveVaultDir };
