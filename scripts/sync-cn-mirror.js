#!/usr/bin/env node
/**
 * Mirror the ONLY-TRUTH registry (and optionally app-update artifacts) to the
 * China mirror bucket, so users behind the Great Firewall receive updates
 * without touching GitHub.
 *
 * The China surface is a separate Alibaba Cloud OSS bucket fronted by
 * nindeai.cn (the China brand / 您的AI). Chinese installs fall back to
 * https://nindeai.cn/registry/ai-model-registry.json and
 * https://nindeai.cn/updates/latest when GitHub is unreachable.
 *
 * Credentials are NEVER hardcoded — pass them through the environment:
 *   OSS_ACCESS_KEY_ID       (required)
 *   OSS_ACCESS_KEY_SECRET   (required)
 *   OSS_BUCKET              (required, e.g. nindeai-site)
 *   OSS_REGION              (optional, default cn-hongkong)
 *   OSS_ENDPOINT            (optional, default https://<bucket>.<region>.aliyuncs.com)
 *   OSS_VERIFY_BASE         (optional, default https://nindeai.cn)
 *
 * Usage:
 *   node scripts/sync-cn-mirror.js                                   # registry JSON
 *   node scripts/sync-cn-mirror.js --dry-run                         # validate only
 *   node scripts/sync-cn-mirror.js --file out/latest-mac.yml --key updates/latest-mac.yml
 *   node scripts/sync-cn-mirror.js --file out/YOY-1.7.0.dmg --key updates/YOY-1.7.0.dmg --no-verify
 */
"use strict";

const fs = require("fs");
const path = require("path");
const os = require("os");
const https = require("https");
const http = require("http");
const crypto = require("crypto");

const DEFAULTS = {
  file: path.join(__dirname, "..", "src", "ai", "ai-model-registry.json"),
  key: "registry/ai-model-registry.json",
  contentType: "application/json; charset=utf-8",
};

function parseArgs(argv) {
  const out = { file: DEFAULTS.file, key: DEFAULTS.key, type: null, dryRun: false, verify: true };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--file") out.file = argv[++i];
    else if (a === "--key") out.key = argv[++i];
    else if (a === "--type") out.type = argv[++i];
    else if (a === "--dry-run") out.dryRun = true;
    else if (a === "--no-verify") out.verify = false;
  }
  if (out.key.endsWith(".yml") || out.key.endsWith(".yaml")) out.defaultType = "text/yaml; charset=utf-8";
  if (out.key.endsWith(".dmg")) out.defaultType = "application/x-apple-diskimage";
  if (out.key.endsWith(".exe")) out.defaultType = "application/octet-stream";
  if (out.key.endsWith(".json")) out.defaultType = "application/json; charset=utf-8";
  return out;
}

function rfc1123Now() {
  return new Date().toUTCString();
}

function sign(secret, stringToSign) {
  return crypto.createHmac("sha1", secret).update(stringToSign, "utf8").digest("base64");
}

function request(method, url, headers, body, depth) {
  depth = depth || 0;
  return new Promise((resolve, reject) => {
    if (depth > 4) return reject(new Error("too many redirects"));
    const u = new URL(url);
    const mod = u.protocol === "http:" ? http : https;
    const req = mod.request(
      {
        method,
        hostname: u.hostname,
        port: u.port || undefined,
        path: u.pathname + u.search,
        headers,
        timeout: 30000,
      },
      (res) => {
        if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
          res.resume();
          return resolve(request(method, new URL(res.headers.location, url).href, headers, body, depth + 1));
        }
        let data = "";
        res.setEncoding("utf8");
        res.on("data", (c) => (data += c));
        res.on("end", () => resolve({ status: res.statusCode, headers: res.headers, body: data }));
      }
    );
    req.on("timeout", () => req.destroy(new Error("timeout after 30s")));
    req.on("error", reject);
    if (body) req.write(body);
    req.end();
  });
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const id = process.env.OSS_ACCESS_KEY_ID;
  const secret = process.env.OSS_ACCESS_KEY_SECRET;
  const bucket = process.env.OSS_BUCKET;
  const region = process.env.OSS_REGION || "cn-hongkong";
  // Aliyun OSS virtual-hosted endpoint is <bucket>.oss-<region>.aliyuncs.com — the "oss-" segment is part of
  // the hostname. 2026-12-13: the first publish run died on `getaddrinfo ENOTFOUND <bucket>.cn-hongkong.aliyuncs.com`
  // because this default omitted it (the workflow only passed OSS_REGION). OSS_ENDPOINT still overrides.
  const endpoint = process.env.OSS_ENDPOINT || "https://" + bucket + ".oss-" + region + ".aliyuncs.com";
  const verifyBase = process.env.OSS_VERIFY_BASE || "https://nindeai.cn";

  if (!fs.existsSync(args.file)) {
    console.error("FATAL file not found: " + args.file);
    process.exit(2);
  }
  const body = fs.readFileSync(args.file);
  const contentType = args.type || args.defaultType || DEFAULTS.contentType;
  const md5 = crypto.createHash("md5").update(body).digest("base64");

  console.log("CN mirror sync");
  console.log("  file    : " + args.file + " (" + body.length + " bytes)");
  console.log("  object  : " + args.key);
  console.log("  bucket  : " + (bucket || "<unset>") + " @ " + region);

  if (args.dryRun) {
    console.log("  mode    : DRY-RUN (nothing uploaded)");
    process.exit(0);
  }
  if (!id || !secret || !bucket) {
    console.error("");
    console.error("FATAL missing credentials. Need all of:");
    console.error("  OSS_ACCESS_KEY_ID, OSS_ACCESS_KEY_SECRET, OSS_BUCKET");
    console.error("Ask HQ to add them (or use the GitHub Action secrets in yoy-ai/registry).");
    process.exit(2);
  }

  const date = rfc1123Now();
  const canonicalResource = "/" + bucket + "/" + args.key;
  const stringToSign =
    "PUT\n" + md5 + "\n" + contentType + "\n" + date + "\n" + "x-oss-object-acl:public-read\n" + canonicalResource;
  const auth = "OSS " + id + ":" + sign(secret, stringToSign);

  const url = endpoint.replace(/\/$/, "") + "/" + args.key;
  const headers = {
    Date: date,
    "Content-Type": contentType,
    "Content-MD5": md5,
    "Content-Length": body.length,
    "x-oss-object-acl": "public-read",
    Authorization: auth,
  };

  console.log("  upload  : PUT " + endpoint.replace(/\/$/, "") + "/" + args.key);
  let res;
  try {
    res = await request("PUT", url, headers, body);
  } catch (e) {
    console.error("FATAL upload failed: " + e.message);
    process.exit(1);
  }
  if (res.status !== 200) {
    console.error("FATAL upload rejected: HTTP " + res.status);
    console.error(res.body.slice(0, 400));
    process.exit(1);
  }
  console.log("  result  : HTTP 200 uploaded");

  if (!args.verify) {
    console.log("  verify  : skipped (--no-verify)");
    process.exit(0);
  }

  const verifyUrl = verifyBase.replace(/\/$/, "") + "/" + args.key;
  try {
    const v = await request("GET", verifyUrl, { "user-agent": "yoy-registry-sync/1", "cache-control": "no-cache" }, null);
    if (v.status !== 200) {
      console.error("VERIFY FAIL " + verifyUrl + " -> HTTP " + v.status);
      process.exit(1);
    }
    if (args.key.endsWith(".json")) {
      const remote = JSON.parse(v.body);
      const local = JSON.parse(body.toString("utf8"));
      const rv = (remote._meta && remote._meta.version) || "unknown";
      const lv = (local._meta && local._meta.version) || "unknown";
      if (rv !== lv) {
        console.error("VERIFY FAIL mirror serves v" + rv + " but we uploaded v" + lv);
        process.exit(1);
      }
      console.log("  verify  : " + verifyUrl + " serves v" + rv + " (match)");
    } else {
      const remoteMd5 = crypto.createHash("md5").update(v.body).digest("hex");
      const localMd5 = crypto.createHash("md5").update(body).digest("hex");
      if (remoteMd5 !== localMd5) {
        console.error("VERIFY WARN mirror bytes differ from uploaded file (CDN cache may lag)");
      } else {
        console.log("  verify  : " + verifyUrl + " bytes match");
      }
    }
  } catch (e) {
    console.error("VERIFY FAIL could not read back: " + e.message);
    process.exit(1);
  }
  process.exit(0);
}

main();
