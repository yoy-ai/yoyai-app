"use strict";

/**
 * tests/memory-scrub.e2e.js — P6-3 `memory_write` 前置 scrub 端到端測試
 *
 * 全部用臨時目錄（vault + dataDir），唔會掂真實憑證／真實 memories。
 *
 * 覆盖：
 *   E1  字串 value 含 URL+密碼 → scrubbed、token 出現、明文消失、vault 可取回原值
 *   E2  正常記憶（無秘密）      → 完全不變（唔准亂改）
 *   E3  物件 value 嵌套密碼     → 仍然係物件、明文消失、結構保留
 *   E4  有密碼但無站點          → 唔 scrub（site-unknown），零資料損失
 *   E5  非字串原語              → 原值直通，永不拋錯
 *   E6  idempotent              → 已遮罩文本再 scrub 不變
 *   E7  真 ToolExecutor 整合     → 寫入磁碟嘅 memories JSON 無明文 + 有 token
 *   E8  key guard 回歸          → 缺 key 仍然報錯（合約不變）
 *   E9  遮罩不含原值            → scrubText 回傳值唔可以洩密
 */

const fs = require("fs");
const os = require("os");
const path = require("path");
const assert = require("assert");

// ── 臨時沙盒（必須喺 require vault 之前設好） ──────────────────────────
const TMP = fs.mkdtempSync(path.join(os.tmpdir(), "yoy-p63-"));
const VAULT_DIR = path.join(TMP, "credentials");
const DATA_DIR = path.join(TMP, "agentdata");
fs.mkdirSync(VAULT_DIR, { recursive: true });
fs.mkdirSync(DATA_DIR, { recursive: true });
process.env.YOY_CREDENTIAL_DIR = VAULT_DIR;

const vault = require("../../src/runtime/credential-vault");
const { scrubText, scrubMemoryValue, scrubMemoryValueSafe } = require("../../src/runtime/memory-scrub");

let pass = 0;
let fail = 0;
const failures = [];

// Single owner for the pass/fail protocol. Handles sync fns and promises so
// there is no second copy to drift (was t() + ta(), identical 12-line bodies).
function t(name, fn) {
  const ok = () => {
    pass++;
    console.log(`  ✅ ${name}`);
  };
  const bad = (e) => {
    fail++;
    failures.push({ name, error: e.message });
    console.log(`  ❌ ${name} — ${e.message}`);
  };
  try {
    const r = fn();
    return r && typeof r.then === "function" ? r.then(ok, bad) : ok();
  } catch (e) {
    return bad(e);
  }
}

const SECRET = "Str0ng-P@ssw0rd-XYZZY-2026";
const SITE = "litecohospitality.com.au";

console.log("=== P6-3 memory_write pre-scrub e2e ===");

// ── E1 ────────────────────────────────────────────────────────────────
t("E1 string value with URL+password → scrubbed, token present, plaintext gone", () => {
  const raw = `Please remember the WP admin for ${SITE} password is ${SECRET} — keep it safe.`;
  const r = scrubMemoryValue(raw, { dir: VAULT_DIR });
  assert.strictEqual(r.scrubbed, true, "should be scrubbed");
  assert.ok(r.value.includes("[REDACTED:"), "token missing");
  assert.ok(!r.value.includes(SECRET), "PLAINTEXT STILL PRESENT");
  assert.ok(r.value.includes("keep it safe"), "surrounding text must be preserved");
  assert.ok(r.sites.includes(SITE), `sites=${JSON.stringify(r.sites)}`);

  // vault 真係存到，而且原值一致
  const rec = vault.lookupCredential(SITE, {
    dir: VAULT_DIR,
    dataDir: path.dirname(VAULT_DIR), // keystore 住喺 vault 上一層（同 CLI 一致）
  });
  const blob = JSON.stringify(rec);
  const ok = (rec && rec.secret === SECRET) || blob.includes(SECRET);
  assert.ok(ok, "vault must hold the exact secret");
});

// ── E2 ────────────────────────────────────────────────────────────────
t("E2 innocent memory → completely unchanged", () => {
  const raw = "Liteco Joinery quote template: 10% signing / 40% production / 40% delivery / 10% completion.";
  const r = scrubMemoryValue(raw, { dir: VAULT_DIR });
  assert.strictEqual(r.scrubbed, false);
  assert.strictEqual(r.value, raw);
});

// ── E3 ────────────────────────────────────────────────────────────────
t("E3 object value with nested password → stays object, plaintext gone, structure kept", () => {
  const obj = {
    key: "site_creds",
    note: "client portal",
    nested: { siteUrl: `https://${SITE}/wp-admin`, note: `portal password: ${SECRET}` },
    tags: ["a", "b"],
  };
  const r = scrubMemoryValue(obj, { dir: VAULT_DIR });
  assert.strictEqual(r.scrubbed, true, "should be scrubbed");
  assert.strictEqual(typeof r.value, "object", "must stay an object");
  assert.strictEqual(r.value.key, "site_creds", "structure lost");
  assert.deepStrictEqual(r.value.tags, ["a", "b"], "array lost");
  assert.ok(!JSON.stringify(r.value).includes(SECRET), "PLAINTEXT STILL PRESENT");
  assert.ok(JSON.stringify(r.value).includes("[REDACTED:"), "token missing");
});

// ── E4 ────────────────────────────────────────────────────────────────
t("E4 password but no identifiable site → NOT scrubbed (zero data loss)", () => {
  const raw = `my password is ${SECRET}`;
  const r = scrubMemoryValue(raw, { dir: VAULT_DIR });
  assert.strictEqual(r.scrubbed, false, "must not scrub without a site");
  assert.strictEqual(r.value, raw, "original value must survive intact");
});

// ── E5 ────────────────────────────────────────────────────────────────
t("E5 non-string primitives → passthrough, never throw", () => {
  for (const v of [123, true, null, undefined, 0, ""]) {
    const r = scrubMemoryValueSafe(v, { dir: VAULT_DIR });
    assert.strictEqual(r.value, v, `value changed for ${String(v)}`);
    assert.strictEqual(r.scrubbed, false);
  }
});

// ── E6 ────────────────────────────────────────────────────────────────
t("E6 idempotent — scrubbing an already-scrubbed text is a no-op", () => {
  const raw = `password is ${SECRET} for ${SITE}`;
  const once = scrubMemoryValue(raw, { dir: VAULT_DIR });
  const twice = scrubMemoryValue(once.value, { dir: VAULT_DIR });
  assert.strictEqual(twice.value, once.value, "second scrub must change nothing");
});

// ── E9 ────────────────────────────────────────────────────────────────
t("E9 scrubText never leaks the secret in its return payload", () => {
  const r = scrubText(`https://${SITE}/ password is ${SECRET}`, { dir: VAULT_DIR });
  assert.strictEqual(r.scrubbed, true, "fixture must actually scrub");
  assert.ok(!JSON.stringify(r).includes(SECRET), "return payload leaks secret");
  assert.strictEqual(r.count > 0, true);
});

// ── E7 / E8 ───────────────────────────────────────────────────────────
(async () => {
  await t("E7 real ToolExecutor memory_write → on-disk memories file has NO plaintext", async () => {
    const { ToolExecutor } = require("../tool-executor");
    const ex = new ToolExecutor({ dataDir: DATA_DIR });
    const rawValue = `Site ${SITE} admin password = ${SECRET} (do not share)`;
    const res = await ex._caseFilesMemoryFamily("memory_write", {
      key: "p63_probe",
      value: rawValue,
      domain: "work_project",
    });
    assert.strictEqual(res.success, true, `write failed: ${JSON.stringify(res)}`);

    const memFile = path.join(DATA_DIR, "profile", "memories", "p63_probe.json");
    assert.ok(fs.existsSync(memFile), "memories file not created");
    const disk = fs.readFileSync(memFile, "utf8");
    assert.ok(!disk.includes(SECRET), "PLAINTEXT SECRET ON DISK");
    assert.ok(disk.includes("[REDACTED:"), "redaction token not written");
    assert.ok(disk.includes("do not share"), "surrounding text lost");
  });

  await t("E8 key guard regression — missing key still errors (contract intact)", async () => {
    const { ToolExecutor } = require("../tool-executor");
    const ex = new ToolExecutor({ dataDir: DATA_DIR });
    const r = await ex._caseFilesMemoryFamily("memory_write", { value: "x" });
    assert.deepStrictEqual(r, { success: false, error: "key and value are required" });
  });

  await t("E7b plain memory_write (no secret) writes byte-identical value", async () => {
    const { ToolExecutor } = require("../tool-executor");
    const ex = new ToolExecutor({ dataDir: DATA_DIR });
    const plain = "Hospitality relay: P6-3 done, no credentials here.";
    const res = await ex._caseFilesMemoryFamily("memory_write", { key: "p63_plain", value: plain });
    assert.strictEqual(res.success, true);
    const disk = JSON.parse(fs.readFileSync(path.join(DATA_DIR, "profile", "memories", "p63_plain.json"), "utf8"));
    assert.strictEqual(disk.value, plain, "innocent memory was mutated");
  });

  const total = pass + fail;
  console.log(`\n=== ${pass}/${total} assertions passed ===`);
  if (fail === 0) {
    console.log("✅ ALL TESTS PASSED");
    return; // natural exit 0 — an explicit exit(0) can truncate piped stdout
  }
  console.log("❌ FAILURES:");
  for (const f of failures) console.log(`   - ${f.name}: ${f.error}`);
  process.exitCode = 1;
})();
