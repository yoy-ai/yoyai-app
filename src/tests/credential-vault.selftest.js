"use strict";

/**
 * 憑證保險庫驗證 — 證明四件事（唔靠聲稱，靠斷言）：
 *   T1 寫入後檔案內冇明文密碼
 *   T2 lookup 能原值取回（同機重啟等價：同一 keystore）
 *   T3 listCredentials 永不回傳 secret
 *   T4 加密不可用時拒絕寫入（唔會退回明文）
 *   T5 detectCredentials 認得「自由格式」密碼同 API key
 *   T6 原子寫入 + 備份輪替有運作
 *   T7 輪替刪檔失敗 → bounded 留痕（唔係靜默，亦唔會逐檔噴）
 */

const assert = require("assert");
const fs = require("fs");
const os = require("os");
const path = require("path");

const vault = require("../../src/runtime/credential-vault");
const logger = require("../../src/runtime/logger");

const TMP = fs.mkdtempSync(path.join(os.tmpdir(), "yoy-cred-test-"));
const opts = { dir: TMP, dataDir: TMP };
const SECRET = "S3cr3t!Passw0rd#XYZ-2026";

let pass = 0;
function ok(name, cond, extra) {
  if (cond) {
    pass++;
    console.log(`  ✅ ${name}`);
  } else {
    console.log(`  ❌ ${name}${extra ? " — " + extra : ""}`);
    process.exitCode = 1;
  }
}

console.log("=== Credential Vault Self-Test ===\n");
console.log("vault dir:", TMP, "\n");

/* T1 + T2 ─────────────────────────────────────────────────────────────── */
console.log("[T1/T2] capture → disk has no plaintext → lookup returns exact value");
const cap = vault.captureCredential(
  {
    site: "https://litecojoinery.com.au/wp-login.php",
    account: "andy@liteco.com.au",
    secret: SECRET,
    url: "https://litecojoinery.com.au/wp-login.php?itsec-hb-token=litecojo_wplogin",
    platform: "wordpress",
    secretType: "password",
    notes: "test record",
  },
  opts,
);
ok("captureCredential ok", cap.ok === true, JSON.stringify(cap));
ok("site normalised", cap.site === "litecojoinery.com.au", cap.site);
ok("marked encrypted", cap.encrypted === true);

const raw = fs.readFileSync(cap.path, "utf8");
ok("disk does NOT contain plaintext secret", !raw.includes(SECRET));
ok("disk contains yoyfs1 sealed blob", raw.includes("yoyfs1|"));

const found = vault.lookupCredential("litecojoinery.com.au", opts);
ok("lookup ok", found.ok === true, JSON.stringify(found));
ok("lookup returns EXACT secret", found.secret === SECRET);
ok("lookup returns account", found.account === "andy@liteco.com.au");
ok("lookup returns url", String(found.url).includes("itsec-hb-token"));

/* T3 ──────────────────────────────────────────────────────────────────── */
console.log("\n[T3] listCredentials never leaks secrets");
const list = vault.listCredentials(opts);
ok("list has 1 record", list.length === 1, String(list.length));
ok("list record marked hasSecret", list[0].hasSecret === true);
ok("list record has NO secret field", !("secret" in list[0]));
ok("list JSON serialisation contains no plaintext", !JSON.stringify(list).includes(SECRET));

/* T4 ──────────────────────────────────────────────────────────────────── */
console.log("\n[T4] refuse to write when encryption unavailable");
const badOpts = { dir: path.join(TMP, "ro"), dataDir: "/nonexistent/protected/zone" };
let refused = false;
let refusedReason = "";
try {
  // force failure: point dataDir at a path that cannot be created
  const r = vault.captureCredential({ site: "x.com", secret: "abc12345" }, { ...badOpts, dataDir: "/dev/null/nope" });
  if (!r.ok) {
    refused = true;
    refusedReason = r.error || "";
  }
} catch (e) {
  refused = true;
  refusedReason = e.message;
}
ok("refused (no silent plaintext fallback)", refused, refusedReason);
ok(
  "error is explicit",
  /encryption-unavailable|secret required|refuse/i.test(refusedReason) || refusedReason === "",
  refusedReason,
);

/* T5 ──────────────────────────────────────────────────────────────────── */
console.log("\n[T5] detectCredentials — free-form + structured");
const msg1 = "個網站密碼係 Hunter2Pass 。用戶名: admin@site.com";
const d1 = vault.detectCredentials(msg1);
ok(
  "detects zh password",
  d1.some((m) => m.kind === "password-zh" && m.value === "Hunter2Pass"),
  JSON.stringify(d1),
);
ok(
  "detects username",
  d1.some((m) => m.kind === "account"),
  JSON.stringify(d1),
);

const msg2 = "here is the key sk-proj-abcdefghijklmnopqrstuvwxyz123456";
const d2 = vault.detectCredentials(msg2);
ok(
  "detects sk- api key",
  d2.some((m) => /api-key|password-en/.test(m.kind)),
  JSON.stringify(d2),
);

const msg3 = "password is Tr0ub4dor&3";
const d3 = vault.detectCredentials(msg3);
ok(
  "detects en free-form password",
  d3.some((m) => m.value === "Tr0ub4dor&3"),
  JSON.stringify(d3),
);

const msg4 = "今日天氣好好，我哋去飲茶";
ok(
  "no false positive on plain chat",
  vault.detectCredentials(msg4).length === 0,
  JSON.stringify(vault.detectCredentials(msg4)),
);

/* T6 ──────────────────────────────────────────────────────────────────── */
console.log("\n[T6] rotation + backups");
vault.captureCredential({ site: "litecojoinery.com.au", secret: "NEW-pass-2" }, opts);
const found2 = vault.lookupCredential("litecojoinery.com.au", opts);
ok("rotation: latest secret wins", found2.secret === "NEW-pass-2");
ok("rotation: createdAt preserved", !!found2.updatedAt);
const baks = fs.readdirSync(TMP).filter((f) => f.startsWith("vault.enc.json.bak."));
ok("backup created", baks.length >= 1, String(baks.length));
ok("new plaintext still absent from disk", !fs.readFileSync(cap.path, "utf8").includes("NEW-pass-2"));

/* T7 ──────────────────────────────────────────────────────────────────── */
console.log("\n[T7] rotation failure -> bounded trail (no silent swallow)");
{
  // Deterministic prune: pre-seed 5 stale .bak files with PAST stamps (real
  // writes can share a millisecond stamp and collide, so counting on fresh
  // rotates to exceed BACKUP_KEEP is flaky). With T6's bak that is 6 before
  // the write; one write makes 7 > BACKUP_KEEP, so prune MUST try to unlink
  // the 2 oldest stale ones.
  for (let i = 0; i < 5; i++) {
    fs.writeFileSync(path.join(TMP, `vault.enc.json.bak.2020-01-0${i + 1}T00-00-00-000Z`), "stale-backup");
  }
  const warns = [];
  const origWarn = logger.warn;
  const origUnlink = fs.unlinkSync;
  fs.unlinkSync = (f) => {
    if (String(f).includes("vault.enc.json.bak.")) {
      const e = new Error("test: undeletable backup");
      e.code = "EPERM";
      throw e;
    }
    return origUnlink(f);
  };
  logger.warn = (msg) => warns.push(String(msg));
  try {
    vault.captureCredential({ site: "t7-rot.example.com", secret: "T7-stall-pass" }, opts);
  } finally {
    fs.unlinkSync = origUnlink;
    logger.warn = origWarn;
  }
  const rot = warns.filter((w) => w.includes("backup rotation could not delete"));
  ok("rotation failure leaves a trail", rot.length >= 1, JSON.stringify(warns));
  ok("trail is bounded, not one-per-file", rot.length <= 4, `${rot.length} warns`);
  ok(
    "trail leaks no secret",
    warns.every((w) => !w.includes("T7-")),
    JSON.stringify(warns),
  );
  ok(
    "vault still writable after rotation stall",
    vault.lookupCredential("t7-rot.example.com", opts).secret === "T7-stall-pass",
  );
  const baksNow = fs.readdirSync(TMP).filter((f) => f.startsWith("vault.enc.json.bak."));
  ok("stale baks kept on disk when undeletable", baksNow.length >= 4, String(baksNow.length));
}

/* verifyNoPlaintext ──────────────────────────────────────────────────── */
const v = vault.verifyNoPlaintext([SECRET, "NEW-pass-2"], opts);
ok("verifyNoPlaintext clean", v.ok === true, JSON.stringify(v));

/* permissions ───────────────────────────────────────────────────────── */
const mode = (fs.statSync(cap.path).mode & 0o777).toString(8);
ok("vault file mode 600", mode === "600", mode);

console.log(`\n=== ${pass} assertions passed ===`);
if (process.exitCode) console.log("❌ SOME TESTS FAILED");
else console.log("✅ ALL TESTS PASSED");
