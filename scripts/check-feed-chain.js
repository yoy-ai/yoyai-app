#!/usr/bin/env node
/**
 * Feed-chain health check — verifies every cloud source of the ONLY-TRUTH
 * registry actually serves the version we ship locally.
 *
 * A silently stale mirror means Chinese users never receive registry updates.
 * That failure mode is invisible in the app, so this script exists to catch it
 * (run by the weekly registry task and by CI).
 *
 * Chain:  official (GitHub raw)  ->  China mirror (nindeai.cn / Alibaba OSS)  ->  bundled
 *
 * Usage:
 *   node scripts/check-feed-chain.js          # human table, exit 1 on failure
 *   node scripts/check-feed-chain.js --json   # machine readable
 */
"use strict";

const fs = require("fs");
const path = require("path");
const https = require("https");

const LOCAL_FILE = path.join(__dirname, "..", "src", "ai", "ai-model-registry.json");

const SOURCES = [
  {
    id: "official",
    label: "Official (GitHub)",
    url: "https://yoy-registry.pages.dev/ai-model-registry.json",
  },
  {
    id: "cn",
    label: "China mirror (nindeai.cn)",
    url: "https://nindeai.cn/registry/ai-model-registry.json",
  },
];

function fetchText(url, depth) {
  depth = depth || 0;
  return new Promise((resolve, reject) => {
    if (depth > 4) return reject(new Error("too many redirects"));
    const req = https.get(
      url,
      { timeout: 20000, headers: { "user-agent": "yoy-registry-check/1" } },
      (res) => {
        if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
          res.resume();
          return resolve(fetchText(new URL(res.headers.location, url).href, depth + 1));
        }
        let data = "";
        res.setEncoding("utf8");
        res.on("data", (c) => (data += c));
        res.on("end", () => resolve({ status: res.statusCode, body: data }));
      }
    );
    req.on("timeout", () => req.destroy(new Error("timeout after 20s")));
    req.on("error", reject);
  });
}

function readLocal() {
  const raw = JSON.parse(fs.readFileSync(LOCAL_FILE, "utf8"));
  return {
    version: (raw._meta && raw._meta.version) || "unknown",
    bytes: fs.statSync(LOCAL_FILE).size,
  };
}

async function main() {
  const asJson = process.argv.includes("--json");
  let local;
  try {
    local = readLocal();
  } catch (e) {
    console.error("FATAL cannot read local registry: " + e.message);
    process.exit(2);
  }

  const rows = [];
  for (const src of SOURCES) {
    const row = { id: src.id, label: src.label, url: src.url, state: "fail", version: null, note: "" };
    try {
      const res = await fetchText(src.url);
      if (res.status !== 200) {
        row.note = "HTTP " + res.status;
      } else {
        const parsed = JSON.parse(res.body);
        row.version = (parsed._meta && parsed._meta.version) || "unknown";
        if (row.version === local.version) {
          row.state = "ok";
        } else {
          row.state = "stale";
          row.note = "serves " + row.version + ", local is " + local.version;
        }
      }
    } catch (e) {
      row.note = e.message;
    }
    rows.push(row);
  }

  const failed = rows.filter((r) => r.state !== "ok");

  if (asJson) {
    console.log(JSON.stringify({ local: local.version, sources: rows, ok: failed.length === 0 }, null, 2));
  } else {
    console.log("Registry feed-chain check — local v" + local.version + " (" + local.bytes + " bytes)");
    console.log("");
    for (const r of rows) {
      const mark = r.state === "ok" ? "OK   " : r.state === "stale" ? "STALE" : "FAIL ";
      console.log("  [" + mark + "] " + r.label + (r.note ? "  -- " + r.note : ""));
    }
    console.log("");
    if (failed.length === 0) {
      console.log("All cloud sources serve v" + local.version + ".");
    } else {
      console.log(failed.length + " source(s) not serving the current version.");
      console.log("Run: npm run registry:sync-cn   (needs OSS_ACCESS_KEY_ID / OSS_ACCESS_KEY_SECRET)");
    }
  }
  process.exit(failed.length === 0 ? 0 : 1);
}

main();
