"use strict";

/**
 * credential-vault.js — 加密憑證保險庫（Credential Custody v1）
 *
 * WHY THIS EXISTS
 * Boss 每次喺對話畀 login / password / API token / key，之前只靠：
 *   1. memory_write 明文寫入 profile/memories/*.md（chatroom + 日誌都見到）
 *   2. 或者我「記得」—— 換 instance 就散失
 *   3. 昨日建嘅 vault.json 更加係 PLAINTEXT（自己驗過：密碼直接讀得出）
 * 後果：同一條 WordPress 密碼散落十幾個檔、唔知邊個係最新、隨時漏。
 *
 * DESIGN — 複用已驗證零件，唔重造加密
 *   - 加密：runtime/file-keyring.encryptString()  → AES-256-GCM，輸出 "yoyfs1|…"
 *           keystore 自動建立於 <dataDir>/system/，mode 0600，同機重啟可解密
 *   - 偵測：runtime/sdk/secret-scrubber.RULES（14 類）＋ 本檔補「自由格式密碼」
 *   - 遮罩：runtime/sdk/secret-masking.maskSecrets()（輸出畀人睇時用）
 *
 * IRON RULES（寫死喺 code，唔靠自律）
 *   1. 加密不可用 → 拋錯，**永不**退回明文寫入
 *   2. 每次寫入前備份，保留最近 5 份（防手殘覆寫）
 *   3. 原子寫入（tmp + rename），防中途斷電變半個 JSON
 *   4. listCredentials() **永不**回傳 secret，只回布林 hasSecret
 *   5. lookup 必須顯式呼叫，並且唔會寫入任何 log
 */

const fs = require("fs");
const path = require("path");
const keyring = require("./file-keyring");
const logger = require("./logger");
const { writeFileAtomicSync } = require("./util/atomic-write");
const { RULES } = require("./sdk/secret-scrubber");
const { maskSecrets } = require("./sdk/secret-masking");

const VAULT_NAME = "vault.enc.json";
const BACKUP_KEEP = 5;

/* ── 路徑 ─────────────────────────────────────────────────────────────────── */

function vaultDir(opts = {}) {
  return opts.dir || process.env.YOY_CREDENTIAL_DIR || path.join(process.cwd(), "credentials");
}

function vaultPath(opts = {}) {
  return path.join(vaultDir(opts), VAULT_NAME);
}

/* ── 讀寫（原子 + 備份） ──────────────────────────────────────────────────── */

function _readVault(opts = {}) {
  const p = vaultPath(opts);
  try {
    if (!fs.existsSync(p)) return { version: 1, records: {} };
    const raw = JSON.parse(fs.readFileSync(p, "utf8"));
    if (!raw || typeof raw !== "object" || !raw.records) return { version: 1, records: {} };
    return raw;
  } catch (e) {
    // vault 損壞 → 返空 vault 會令下一次寫入覆寫掉全部憑證 — 必須留痕
    logger.warn?.(
      "[credential-vault] readVault failed at " +
        p +
        " (" +
        (e && e.code ? e.code : e && e.message) +
        ") — treating as empty vault; next write will REPLACE the unreadable file (backups are kept as vault.enc.json.bak.*)",
    );
    return { version: 1, records: {} };
  }
}

function _backup(opts = {}) {
  const p = vaultPath(opts);
  if (!fs.existsSync(p)) return null;
  const dir = path.dirname(p);
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  const dest = path.join(dir, `${VAULT_NAME}.bak.${stamp}`);
  try {
    fs.copyFileSync(p, dest);
    // rotate: keep newest BACKUP_KEEP
    const baks = fs
      .readdirSync(dir)
      .filter((f) => f.startsWith(`${VAULT_NAME}.bak.`))
      .sort()
      .reverse();
    // [debt beat 2026-11-14T05:29] rotation failure used to vanish: an
    // undeletable .bak.* meant pruning silently stalled while the vault kept
    // writing new backups — dir growth with zero trail. Bounded: one warn per
    // backup call, code-only (no err.message, paths are already in the log).
    let _rotFailLogged = false;
    for (const old of baks.slice(BACKUP_KEEP)) {
      try {
        fs.unlinkSync(path.join(dir, old));
      } catch (e) {
        if (!_rotFailLogged) {
          _rotFailLogged = true;
          logger.warn?.(
            "[credential-vault] backup rotation could not delete " +
              old +
              " (" +
              (e && e.code ? e.code : "error") +
              ") — pruning stalled past BACKUP_KEEP=" +
              BACKUP_KEEP +
              "; stale .bak.* remain on disk",
          );
        }
      }
    }
    return dest;
  } catch (e) {
    // IRON RULE 2（寫入前備份）失敗 — 照樣繼續寫，但要留痕，唔係靜默跳過保護
    logger.warn?.(
      "[credential-vault] pre-write backup FAILED for " +
        p +
        " (" +
        (e && e.code ? e.code : e && e.message) +
        ") — proceeding with write anyway; previous vault only recoverable if a .bak.* still exists",
    );
    return null;
  }
}

function _writeVault(vault, opts = {}) {
  const p = vaultPath(opts);
  fs.mkdirSync(path.dirname(p), { recursive: true });
  _backup(opts);
  // Owner names the temp uniquely (pid+ts+random) and applies 0o600 at creation,
  // so the rename target is already 0600 and a follow-up chmod is redundant.
  writeFileAtomicSync(p, JSON.stringify(vault, null, 2), "utf8", { mode: 0o600 });
  return p;
}

/* ── 核心：捕獲 ───────────────────────────────────────────────────────────── */

/**
 * Seal one credential into the vault.
 *
 * @param {object} rec
 * @param {string} rec.site      e.g. "example.com" (normalised to lowercase, no scheme)
 * @param {string} [rec.account] username / email
 * @param {string} rec.secret    password / token / api key  ← 唯一會被加密嘅欄位
 * @param {string} [rec.url]     login URL
 * @param {string} [rec.platform] wordpress | shopify | cloudflare | api | other
 * @param {string} [rec.notes]   非機密備註（明文可讀）
 * @param {string} [rec.secretType] password | api_key | token
 * @param {object} [opts]        { dir }
 * @returns {{ok:boolean, site:string, path:string, encrypted:boolean, error?:string}}
 */
function captureCredential(rec, opts = {}) {
  if (!rec || typeof rec !== "object") return { ok: false, error: "record required" };
  const secret = rec.secret == null ? "" : String(rec.secret);
  if (!secret) return { ok: false, error: "secret required" };

  const site = normaliseSite(rec.site || rec.url || "");
  if (!site) return { ok: false, error: "site required" };

  const dataDir = opts.dataDir || vaultDir(opts);
  const blob = keyring.encryptString(secret, dataDir);

  // IRON RULE 1 — never fall back to plaintext
  if (!blob || !keyring.isFallbackBlob(blob)) {
    return { ok: false, site, error: "encryption-unavailable: refusing to store plaintext" };
  }

  const vault = _readVault(opts);
  const prev = vault.records[site] || {};
  const now = new Date().toISOString();

  vault.records[site] = {
    site,
    account: rec.account || prev.account || "",
    secret: blob, // ← 唯一加密欄位
    secretType: rec.secretType || prev.secretType || "password",
    url: rec.url || prev.url || "",
    platform: rec.platform || prev.platform || "other",
    notes: rec.notes || prev.notes || "",
    tags: Array.isArray(rec.tags) ? rec.tags : prev.tags || [],
    createdAt: prev.createdAt || now,
    updatedAt: now,
    rotatedFrom: prev.secret ? prev.updatedAt || null : null,
  };

  const p = _writeVault(vault, opts);
  return { ok: true, site, path: p, encrypted: true };
}

/* ── 核心：取回 ───────────────────────────────────────────────────────────── */

/**
 * Decrypt one credential. Never logs the secret.
 * @returns {{ok:boolean, site?:string, account?:string, secret?:string, url?:string, platform?:string, updatedAt?:string, error?:string}}
 */
function lookupCredential(siteOrUrl, opts = {}) {
  const site = normaliseSite(siteOrUrl);
  if (!site) return { ok: false, error: "site required" };

  const vault = _readVault(opts);
  const rec = vault.records[site];
  if (!rec) return { ok: false, site, error: "not-found" };

  const dataDir = opts.dataDir || vaultDir(opts);
  const secret = keyring.decryptString(rec.secret, dataDir);
  if (secret == null) {
    return { ok: false, site, error: "decrypt-failed: keystore unavailable or rotated" };
  }
  return {
    ok: true,
    site: rec.site,
    account: rec.account,
    secret,
    secretType: rec.secretType,
    url: rec.url,
    platform: rec.platform,
    notes: rec.notes,
    updatedAt: rec.updatedAt,
  };
}

/** Index only — NEVER returns secrets. Safe to show in chat. */
function listCredentials(opts = {}) {
  const vault = _readVault(opts);
  return Object.keys(vault.records)
    .map((k) => {
      const r = vault.records[k];
      return {
        site: r.site,
        account: r.account || "",
        platform: r.platform || "",
        secretType: r.secretType || "",
        hasSecret: !!r.secret && keyring.isFallbackBlob(r.secret),
        encrypted: !!r.secret && keyring.isFallbackBlob(r.secret),
        updatedAt: r.updatedAt || "",
      };
    })
    .sort((a, b) => String(b.updatedAt).localeCompare(String(a.updatedAt)));
}

function deleteCredential(siteOrUrl, opts = {}) {
  const site = normaliseSite(siteOrUrl);
  const vault = _readVault(opts);
  if (!vault.records[site]) return { ok: false, error: "not-found" };
  delete vault.records[site];
  _writeVault(vault, opts);
  return { ok: true, site };
}

/* ── 偵測：用戶訊息內嘅憑證 ───────────────────────────────────────────────── */

// 自由格式密碼（scrubber 只認 "password: xxx"，唔認「密碼係 xxx」）
const FREE_FORM = [
  { kind: "password-zh", re: /(?:密碼|密码)\s*(?:係|是|为|為|=|:|：)\s*([^\s,，。;；"'`]{4,64})/g },
  { kind: "password-en", re: /(?:password|passwd|pwd)\s*(?:is|are|=|:|：)\s*([^\s,;，。"'`]{4,64})/gi },
  {
    kind: "account",
    re: /(?:username|user\s*name|login|user|account|email|用戶名|用户名|帳號|账号|電郵|邮箱)\s*(?:is|係|是|为|為|=|:|：)\s*([^\s,;，。"'`]{3,80})/gi,
  },
];

/**
 * Scan free text for credentials. Returns matches WITHOUT the surrounding text.
 * @param {string} text
 * @returns {Array<{kind:string, value:string}>}
 */
function detectCredentials(text) {
  if (!text || typeof text !== "string") return [];
  const out = [];
  const seen = new Set();

  const push = (kind, value) => {
    const v = String(value || "").trim();
    if (!v || v.length < 4) return;
    const k = `${kind}:${v}`;
    if (seen.has(k)) return;
    seen.add(k);
    out.push({ kind, value: v });
  };

  for (const rule of FREE_FORM) {
    rule.re.lastIndex = 0;
    let m;
    while ((m = rule.re.exec(text)) !== null) push(rule.kind, m[1]);
  }

  // Reuse the proven high-signal rules (API keys, tokens, PEM, JWT, url creds…)
  for (const rule of RULES) {
    if (!rule || !rule.re) continue;
    rule.re.lastIndex = 0;
    let m;
    let scanned = 0;
    while ((m = rule.re.exec(text)) !== null) {
      if (++scanned > 20) break;
      const raw = m[0];
      // last capture group holds the value for kv-secret; else whole match
      const val = m[m.length - 1] && m.length > 1 ? m[m.length - 1] : raw;
      push(rule.kind, typeof val === "string" ? val : raw);
      if (m.index === rule.re.lastIndex) rule.re.lastIndex++;
    }
  }

  return out;
}

/** Masked one-liner suitable for chat output. */
function describeMatch(match) {
  if (!match) return "";
  const v = String(match.value || "");
  const masked = maskSecrets(v).slice(0, 4) + "***";
  return `${match.kind}: ${masked}`;
}

/* ── 遷移：明文 → 加密 ────────────────────────────────────────────────────── */

/**
 * Seal a legacy plaintext vault (the one built 2026-10-27 with raw passwords
 * inside `notes`). Extracts password lines, stores sealed, rewrites notes
 * with the secret redacted.
 *
 * @returns {{ok:boolean, migrated:string[], skipped:string[], error?:string}}
 */
function migratePlaintextVault(opts = {}) {
  const srcPath = opts.srcPath;
  if (!srcPath || !fs.existsSync(srcPath)) return { ok: false, migrated: [], skipped: [], error: "src not found" };

  let legacy;
  try {
    legacy = JSON.parse(fs.readFileSync(srcPath, "utf8"));
  } catch (e) {
    return { ok: false, migrated: [], skipped: [], error: "parse: " + e.message };
  }

  const migrated = [];
  const skipped = [];

  const PW = /(?:密碼|密码|password|pwd|pass)\s*[:：=]\s*([^\n\r`]{4,120})/i;
  const USER = /(?:用戶名|用户名|帳號|账号|username|user|login|account)\s*[:：=]\s*([^\n\r`]{2,120})/i;
  const URL = /(https?:\/\/[^\s`"'）)]+)/i;

  for (const key of Object.keys(legacy || {})) {
    const rec = legacy[key] || {};
    const text = [].concat(rec.notes || []).join("\n");
    const pwM = text.match(PW);
    if (!pwM) {
      skipped.push(key);
      continue;
    }
    const secret = pwM[1].trim().replace(/[）)]+$/, "");
    const userM = text.match(USER);
    const urlM = text.match(URL);

    // DEFECT-2026-10-27: naive capture dragged the rest of the notes line into
    // `account`, which leaked the password into a PLAINTEXT metadata field.
    // Sanitise: cut at any password-ish marker, cap length, strip trailing punctuation.
    let account = userM ? String(userM[1]) : "";
    account = account.split(/\b(?:password|passwd|pwd|pass|密碼|密码)\b|密碼|密码/i)[0];
    account = account.split(/\b(?:login\s*method|登入方式)\b/i)[0];
    account = account
      .replace(/[\s.。;；,，:：\-]+$/, "")
      .trim()
      .slice(0, 80);

    const res = captureCredential(
      {
        site: rec.site || key,
        account,
        secret,
        url: urlM ? urlM[1] : "",
        platform: rec.platform || "other",
        notes: "[migrated from plaintext vault — secret sealed]",
        secretType: "password",
      },
      opts,
    );

    if (res.ok) migrated.push(res.site);
    else skipped.push(key);
  }

  return { ok: true, migrated, skipped };
}

/* ── 自檢 ─────────────────────────────────────────────────────────────────── */

/**
 * Prove the vault file contains no known plaintext secret.
 * @param {string[]} secrets plaintext values that must NOT appear on disk
 */
function verifyNoPlaintext(secrets, opts = {}) {
  const p = vaultPath(opts);
  if (!fs.existsSync(p)) return { ok: false, error: "vault missing" };
  const raw = fs.readFileSync(p, "utf8");
  const leaks = [];
  for (const s of secrets || []) {
    if (!s || String(s).length < 4) continue;
    if (raw.includes(String(s))) leaks.push(String(s).slice(0, 3) + "***");
  }
  return { ok: leaks.length === 0, leaks };
}

/* ── helpers ──────────────────────────────────────────────────────────────── */

function normaliseSite(input) {
  if (!input || typeof input !== "string") return "";
  let s = input.trim().toLowerCase();
  s = s.replace(/^https?:\/\//, "").replace(/^www\./, "");
  s = s.split("/")[0].split("?")[0].split("#")[0];
  return s.replace(/[^a-z0-9.\-:]/g, "");
}

module.exports = {
  captureCredential,
  lookupCredential,
  listCredentials,
  deleteCredential,
  detectCredentials,
  describeMatch,
  migratePlaintextVault,
  verifyNoPlaintext,
  normaliseSite,
  vaultPath,
  vaultDir,
};
