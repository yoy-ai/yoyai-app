"use strict";

/**
 * memory-scrub.js — P6-3 `memory_write` 前置 scrub
 *
 * WHY
 *   P6-2 已經令「對話入口」自動把密碼封存入加密保險庫。但仍然有一條側門：
 *   模型可以自己呼叫 `memory_write`，把含明文密碼嘅 value 寫入
 *   `memories/*.json`（再由 memory 檔鏡射成 memories/*.md）——明文就永久落地。
 *   本模組喺 memory_write **寫入之前**做最後一度閘：偵測 → 入庫 → 把明文換成遮罩。
 *
 * IRON RULES
 *   1. 只喺「入庫成功」之後才 scrub —— 入庫失敗就**原文照寫**，
 *      寧可有明文（已知、可補救）都唔可以丟失 Boss 嘅密碼（不可補救）。
 *   2. 永不明文落地：只經 credential-capture → credential-vault（AES-256-GCM / yoyfs1）
 *   3. 永不拋錯 / fail-open：本模組任何失敗都唔准阻斷 memory_write
 *   4. 遮罩唔含原值：token 只有 site + kind
 *   5. 唔改記憶語意：只換走 secret 子串，其餘文字（包括 JSON 結構）逐字保留
 *
 * 設計取捨：唔用 regex 做替換（大文本 + 特殊字元易爆），一律 split/join 字面比對。
 */

const vault = require("./credential-vault");
const { captureFromMessage } = require("./credential-capture");

/** 識別用、唔係秘密嘅 kind（同 credential-capture 保持一致） */
const NON_SECRET_KINDS = new Set(["username", "user", "login", "account", "email", "site", "url"]);

/** 病態大文本保護（detect 係 regex，唔想 10MB 拖死一個回合） */
const MAX_SCRUB_CHARS = 200000;
/** 太短冇可能有 site+secret */
const MIN_SCRUB_CHARS = 8;

/**
 * 裸網域（無 scheme）—— P6-3 專用站點提示。
 * 為何需要：P6-2 嘅 inferSite 只認 `http(s)://`。但記憶寫入幾乎都係寫裸網域
 * （"example.com password is X"），令 site-unknown → 唔 scrub → 明文落地。
 * 呢個 regex 只認常見 TLD，寧缺勿錯；搵唔到就照舊當 site-unknown（唔會亂認站）。
 */
const BARE_DOMAIN_RE =
  // SECURITY NOTE (T2-BC wave-28): flagged by security/detect-unsafe-regex but PROVEN
  // LINEAR by measurement AND by structure — see the two reasons below. Suppression is
  // justified, not a blanket: the measurement is reproducible with doubling input.
  // STRUCTURE: each outer (label + '.') iteration is bounded to a 63-char label ([a-z0-9](?:[a-z0-9\-]{0,61}[a-z0-9])?) and must consume the '.' separator, while the TLD tail is a literal alternation — no unbounded inner quantifier, so splits are pinned to the dot positions.
  // MEASURED: 8192=0.222ms -> 65536=0.251ms (ratio 1.13; flat).
  // eslint-disable-next-line security/detect-unsafe-regex
  /(?:^|[^a-z0-9@._\-])((?:[a-z0-9](?:[a-z0-9\-]{0,61}[a-z0-9])?\.)+(?:com|net|org|edu|gov|io|ai|co|dev|app|info|biz|shop|store|site|online|au|nz|uk|us|ca|de|fr|jp|cn|hk|tw|sg|my|id|th|vn|ph|in|kr))\b/gi;

/** 由文本抽第一個裸網域（用嚟做 capture 嘅 site 提示）；冇就回 "" */
function bareDomainHint(text) {
  if (typeof text !== "string") return "";
  BARE_DOMAIN_RE.lastIndex = 0;
  const m = BARE_DOMAIN_RE.exec(text);
  if (!m || !m[1]) return "";
  const d = String(m[1]).toLowerCase().replace(/\.$/, "");
  return d.includes(".") ? d : "";
}

/**
 * 遮罩 token —— 刻意寫成人類可讀，令未來嘅模型知道「有嘢入咗庫」而唔會亂猜。
 * 永不含原值。
 */
function redactionToken(site, kind) {
  return `[REDACTED:${site}/${kind || "secret"} — stored encrypted in credential vault; retrieve via yoy-cred get ${site}]`;
}

/** 由 matches 揀真正嘅秘密（排除 username/email/url 等識別欄） */
function pickSecrets(matches) {
  if (!Array.isArray(matches)) return [];
  return matches.filter((m) => {
    if (!m || !m.value) return false;
    if (NON_SECRET_KINDS.has(String(m.kind || "").toLowerCase())) return false;
    const v = String(m.value);
    // 自噬防護：唔准把自己寫落去嘅遮罩 token 當成新秘密再入庫
    // （token 含 "password-en" 等字，detectCredentials 會誤中 → 雙重遮罩 / 污染保險庫）
    if (v.startsWith("[REDACTED:") || v.includes("credential vault")) return false;
    return true;
  });
}

/**
 * 對一段純文字做 scrub。
 * @returns {{text:string, scrubbed:boolean, count:number, sites:string[], reason?:string}}
 */
function scrubText(text, opts = {}) {
  const noop = { text, scrubbed: false, count: 0, sites: [] };

  if (typeof text !== "string") return noop;
  if (text.length < MIN_SCRUB_CHARS || text.length > MAX_SCRUB_CHARS) return noop;

  let matches;
  try {
    matches = vault.detectCredentials(text);
  } catch (_) {
    return Object.assign({}, noop, { reason: "detect-failed" }); // fail-open
  }

  const secrets = pickSecrets(matches);
  if (secrets.length === 0) return noop;

  // IRON RULE 1：先入庫，成功才 scrub。入庫失敗 → 原文照寫，唔准丟失密碼。
  // 站點提示：opts.site > 裸網域 > （交返 capture 自己判 URL / 已知站點）
  const siteHint = opts.site || bareDomainHint(text);
  let cap;
  try {
    cap = captureFromMessage(text, Object.assign({ source: "memory_write" }, opts, siteHint ? { site: siteHint } : {}));
  } catch (_) {
    return Object.assign({}, noop, { reason: "capture-threw" });
  }

  const captured = (cap && cap.captured) || [];
  const sites = [...new Set(captured.map((c) => c.site).filter(Boolean))];
  if (sites.length === 0) {
    // 站點判斷唔到（site-unknown）或入庫失敗 → 唔 scrub，保住資料
    const skipped = (cap && cap.skipped) || [];
    const reason = skipped.length ? String(skipped[0].reason || "skipped") : "not-captured";
    return Object.assign({}, noop, { reason });
  }

  const site = sites[0];
  let out = text;
  for (const s of secrets) {
    const token = redactionToken(site, s.kind);
    if (typeof s.value !== "string" || s.value.length < MIN_SCRUB_CHARS) continue;
    // 字面替換，唔用 regex
    out = out.split(s.value).join(token);
  }

  const scrubbed = out !== text;
  return {
    text: out,
    scrubbed,
    count: scrubbed ? secrets.length : 0,
    sites,
    ...(scrubbed ? {} : { reason: "no-literal-match" }),
  };
}

/**
 * 對 memory_write 嘅 value（字串 / 物件 / 陣列）做 scrub。
 * 物件會走 JSON 序列化 → scrub → 解析返，保持原本型別。
 * @returns {{value:*, scrubbed:boolean, count:number, sites:string[], reason?:string}}
 */
function scrubMemoryValue(value, opts = {}) {
  const passthrough = { value, scrubbed: false, count: 0, sites: [] };

  if (typeof value === "string") {
    const r = scrubText(value, opts);
    return {
      value: r.text,
      scrubbed: r.scrubbed,
      count: r.count,
      sites: r.sites,
      ...(r.reason ? { reason: r.reason } : {}),
    };
  }

  if (value === null || typeof value !== "object") return passthrough;

  let json;
  try {
    json = JSON.stringify(value);
  } catch (_) {
    return Object.assign({}, passthrough, { reason: "stringify-failed" });
  }
  if (!json) return passthrough;

  const r = scrubText(json, opts);
  if (!r.scrubbed) {
    return { value, scrubbed: false, count: 0, sites: r.sites, ...(r.reason ? { reason: r.reason } : {}) };
  }

  let restored;
  try {
    restored = JSON.parse(r.text);
  } catch (_) {
    // scrub 之後唔再係合法 JSON（極端情況：secret 跨咗 JSON 邊界）→ 退返字串
    restored = r.text;
  }
  return { value: restored, scrubbed: true, count: r.count, sites: r.sites };
}

/**
 * 安全版：唔會拋錯，永遠回一個可用嘅 value。
 */
function scrubMemoryValueSafe(value, opts = {}) {
  try {
    return scrubMemoryValue(value, opts);
  } catch (e) {
    return { value, scrubbed: false, count: 0, sites: [], reason: `error:${e.message}` };
  }
}

module.exports = {
  scrubMemoryValue,
  bareDomainHint,
  scrubMemoryValueSafe,
  scrubText,
  redactionToken,
  pickSecrets,
  NON_SECRET_KINDS,
  MAX_SCRUB_CHARS,
  MIN_SCRUB_CHARS,
};
