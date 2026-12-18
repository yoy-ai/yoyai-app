#!/usr/bin/env node
"use strict";

/**
 * yoy-cred — 憑證保險庫 CLI（任何 script / agent / production code 嘅唯一取用入口）
 *
 * 為何必有：清剿明文之後，登入腳本唔可以再讀 *_wp_credentials.json（已封存）。
 * 所有自動化一律經呢個 CLI 取憑證，唔准再把密碼寫入檔案或硬編碼。
 *
 * 用法：
 *   node yoy-cred.js list                     列出所有站點（永不顯示密碼）
 *   node yoy-cred.js get <site>               印出密碼（供腳本用，輸出唔會寫 log）
 *   node yoy-cred.js get <site> --json        連 account/url 一齊出 JSON
 *   node yoy-cred.js set <site> --secret X --account Y --url Z --platform wordpress
 *   node yoy-cred.js detect "<text>"          掃描文字內有無憑證（唔儲存）
 *   node yoy-cred.js audit                    驗證加密檔內無任何明文密碼
 *   node yoy-cred.js rm <site>
 *
 * 環境變數：
 *   YOY_CREDENTIAL_DIR   vault 目錄（預設 $YOY_DATA_ROOT/profile/credentials，冇 data root 時 ~/YOY/profile/credentials）
 *   YOY_CRED_KEYSTORE_DIR keystore 所在 dataDir（預設同上層 profile）
 */

const path = require("path");
const fs = require("fs");
const os = require("os");

function loadVault() {
  // Resolve next to this script only — no workstation path is compiled in.
  const candidates = [path.join(__dirname, "..", "src", "runtime", "credential-vault.js")];
  for (const c of candidates) {
    if (fs.existsSync(c)) return require(c);
  }
  throw new Error("credential-vault module not found");
}

const vault = loadVault();

// Same rule as src/runtime/credential-capture.js resolveVaultDir() — change both together.
function defaultDir() {
  if (process.env.YOY_CREDENTIAL_DIR) return process.env.YOY_CREDENTIAL_DIR;
  const home = process.env.HOME || os.homedir();
  const dataRoot = process.env.YOY_DATA_ROOT;
  return dataRoot
    ? path.join(dataRoot, "profile", "credentials")
    : path.join(home, "YOY", "profile", "credentials");
}

function opts() {
  const dir = defaultDir();
  return { dir, dataDir: process.env.YOY_CRED_KEYSTORE_DIR || path.dirname(dir) };
}

function usage(code) {
  console.log(
    [
      "yoy-cred — 憑證保險庫 CLI",
      "",
      "  list                        列出站點（永不顯示密碼）",
      "  get <site> [--json]         取回憑證",
      "  set <site> --secret X [...] 存入／更新",
      "  detect <text>               掃描文字內憑證",
      "  audit                       驗證無明文洩漏",
      "  rm <site>                   刪除",
      "",
      "vault:",
      vault.vaultPath(opts()),
      "",
    ].join("\n")
  );
  process.exit(code || 0);
}

function parseFlags(argv) {
  const out = { _: [] };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith("--")) {
      const k = a.slice(2);
      const next = argv[i + 1];
      if (next && !next.startsWith("--")) {
        out[k] = next;
        i++;
      } else out[k] = true;
    } else out._.push(a);
  }
  return out;
}

const args = process.argv.slice(2);
const cmd = args[0];

if (!cmd || cmd === "-h" || cmd === "--help") usage(0);

const f = parseFlags(args.slice(1));
const site = f._[0];

switch (cmd) {
  case "list": {
    const rows = vault.listCredentials(opts());
    if (!rows.length) {
      console.log("(empty vault)");
      break;
    }
    for (const r of rows) {
      console.log(
        [
          r.site,
          r.account || "-",
          r.platform || "-",
          r.encrypted ? "sealed" : "PLAINTEXT!",
          r.updatedAt || "",
        ].join("  |  ")
      );
    }
    break;
  }

  case "get": {
    if (!site) usage(2);
    const r = vault.lookupCredential(site, opts());
    if (!r.ok) {
      console.error(`ERROR: ${r.error}`);
      process.exit(1);
    }
    if (f.json) {
      console.log(JSON.stringify({ site: r.site, account: r.account, secret: r.secret, url: r.url, platform: r.platform }, null, 2));
    } else {
      // bare value — for shell substitution: PW=$(node yoy-cred.js get site)
      process.stdout.write(r.secret);
    }
    break;
  }

  case "set": {
    if (!site || !f.secret) usage(2);
    const r = vault.captureCredential(
      {
        site,
        secret: f.secret,
        account: f.account,
        url: f.url,
        platform: f.platform,
        secretType: f.type || "password",
        notes: f.notes,
      },
      opts()
    );
    if (!r.ok) {
      console.error(`ERROR: ${r.error}`);
      process.exit(1);
    }
    console.log(`SEALED: ${r.site} → ${r.path}`);
    break;
  }

  case "detect": {
    const text = f._.join(" ");
    const found = vault.detectCredentials(text);
    if (!found.length) {
      console.log("no credentials detected");
      break;
    }
    for (const m of found) console.log(`${m.kind}: ${m.value.slice(0, 4)}***`);
    break;
  }

  case "audit": {
    const rows = vault.listCredentials(opts());
    const secrets = [];
    for (const r of rows) {
      const g = vault.lookupCredential(r.site, opts());
      if (g.ok && g.secret) secrets.push(g.secret);
    }
    const v = vault.verifyNoPlaintext(secrets, opts());
    console.log(`vault: ${vault.vaultPath(opts())}`);
    console.log(`records: ${rows.length}`);
    console.log(v.ok ? "✅ no plaintext secret in vault file" : `❌ LEAKS: ${v.leaks.join(",")}`);
    process.exit(v.ok ? 0 : 1);
  }

  case "rm": {
    if (!site) usage(2);
    const r = vault.deleteCredential(site, opts());
    console.log(r.ok ? `removed: ${r.site}` : `ERROR: ${r.error}`);
    break;
  }

  default:
    usage(2);
}
