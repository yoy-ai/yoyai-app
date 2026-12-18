#!/usr/bin/env node
/**
 * Publish the ONLY-TRUTH registry to the official public repo (yoy-ai/registry).
 *
 * Why this exists: the schema doc tells agents to "publish the registry to
 * yoy-ai/registry" but nothing automated it, so releases depended on someone
 * remembering the manual step. This script makes publishing deterministic:
 *
 *   validate -> push to yoy-ai/registry -> verify raw URL serves the version
 *
 * Pushing to the official repo also triggers the "Sync China mirror" Action
 * (when its OSS secrets are configured), so the China surface follows.
 *
 * Env:
 *   GH_TOKEN   GitHub token with `contents: write` on yoy-ai/registry
 *              (falls back to GITHUB_TOKEN)
 *
 * Usage:
 *   node scripts/publish-registry.js --dry-run
 *   node scripts/publish-registry.js
 */
"use strict";

const fs = require("fs");
const path = require("path");
const https = require("https");
const { execFileSync } = require("child_process");

const LOCAL = path.join(__dirname, "..", "src", "ai", "ai-model-registry.json");
const OWNER = "yoy-ai";
const REPO = "registry";
const FILE_PATH = "ai-model-registry.json";
const BRANCH = "main";

function api(method, urlPath, token, body) {
  return new Promise((resolve, reject) => {
    const payload = body ? JSON.stringify(body) : null;
    const req = https.request(
      {
        method,
        hostname: "api.github.com",
        path: urlPath,
        headers: Object.assign(
          {
            "user-agent": "yoy-registry-publish/1",
            accept: "application/vnd.github+json",
            authorization: "Bearer " + token,
          },
          payload ? { "content-type": "application/json", "content-length": Buffer.byteLength(payload) } : {}
        ),
        timeout: 30000,
      },
      (res) => {
        let data = "";
        res.setEncoding("utf8");
        res.on("data", (c) => (data += c));
        res.on("end", () => {
          let parsed = null;
          try {
            parsed = JSON.parse(data);
          } catch (e) {
            /* non-json */
          }
          resolve({ status: res.statusCode, body: parsed, raw: data });
        });
      }
    );
    req.on("timeout", () => req.destroy(new Error("timeout after 30s")));
    req.on("error", reject);
    if (payload) req.write(payload);
    req.end();
  });
}

function fetchText(url, depth) {
  depth = depth || 0;
  return new Promise((resolve, reject) => {
    if (depth > 4) return reject(new Error("too many redirects"));
    https
      .get(url, { timeout: 20000, headers: { "user-agent": "yoy-registry-publish/1" } }, (res) => {
        if (res.statusCode >= 300 && res.statusCode < 400 && res.headers.location) {
          res.resume();
          return resolve(fetchText(new URL(res.headers.location, url).href, depth + 1));
        }
        let data = "";
        res.setEncoding("utf8");
        res.on("data", (c) => (data += c));
        res.on("end", () => resolve({ status: res.statusCode, body: data }));
      })
      .on("error", reject);
  });
}

function countModels(reg) {
  if (reg.models && Object.keys(reg.models).length) return Object.keys(reg.models).length;
  const provs = reg.providers || {};
  return Object.keys(provs).reduce(
    (n, k) => n + Object.keys((provs[k] && provs[k].models) || {}).length,
    0
  );
}

async function main() {
  const dryRun = process.argv.includes("--dry-run");

  if (!fs.existsSync(LOCAL)) {
    console.error("FATAL registry not found: " + LOCAL);
    process.exit(2);
  }
  const local = JSON.parse(fs.readFileSync(LOCAL, "utf8"));
  const version = (local._meta && local._meta.version) || "unknown";
  const models = countModels(local);
  console.log("Publishing registry v" + version + " (" + models + " models)");

  // 1. GATE — never publish a registry that fails the locked schema.
  console.log("  gate    : validate-registry.js");
  try {
    const out = execFileSync("node", [path.join(__dirname, "validate-registry.js"), LOCAL], {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
    });
    const passed = /RESULT:\s*PASS/i.test(out);
    if (!passed) {
      console.error("GATE FAIL — refusing to publish:");
      console.error(out.split("\n").slice(-25).join("\n"));
      process.exit(1);
    }
    console.log("  gate    : PASS");
  } catch (e) {
    console.error("GATE FAIL — validator errored, refusing to publish:");
    console.error((e.stdout || "") + (e.stderr || "") + e.message);
    process.exit(1);
  }

  const rawUrl = "https://raw.githubusercontent.com/" + OWNER + "/" + REPO + "/" + BRANCH + "/" + FILE_PATH;
  const current = await fetchText(rawUrl + "?cb=" + Date.now());
  let remoteVersion = "absent";
  if (current.status === 200) {
    try {
      remoteVersion = JSON.parse(current.body)._meta.version;
    } catch (e) {
      remoteVersion = "unparseable";
    }
  }
  console.log("  remote  : " + remoteVersion);

  if (remoteVersion === version) {
    console.log("  result  : already published (v" + version + ") — nothing to do");
    process.exit(0);
  }

  if (dryRun) {
    console.log("  mode    : DRY-RUN — would publish v" + version);
    process.exit(0);
  }

  const token = process.env.GH_TOKEN || process.env.GITHUB_TOKEN;
  if (!token) {
    console.error("FATAL GH_TOKEN not set (needs contents:write on " + OWNER + "/" + REPO + ")");
    process.exit(2);
  }

  const contentsPath = "/repos/" + OWNER + "/" + REPO + "/contents/" + FILE_PATH;
  const existing = await api("GET", contentsPath + "?ref=" + BRANCH, token);
  if (existing.status !== 200) {
    console.error("FATAL cannot read existing file: HTTP " + existing.status);
    process.exit(1);
  }

  const body = {
    message: "registry: publish v" + version,
    content: fs.readFileSync(LOCAL).toString("base64"),
    sha: existing.body.sha,
    branch: BRANCH,
  };
  const put = await api("PUT", contentsPath, token, body);
  if (put.status !== 200 && put.status !== 201) {
    console.error("FATAL publish failed: HTTP " + put.status);
    console.error(JSON.stringify(put.body).slice(0, 400));
    process.exit(1);
  }
  console.log("  pushed  : v" + version + " -> " + OWNER + "/" + REPO);

  // 2. VERIFY the world can actually see it (raw CDN lags a few seconds).
  for (let i = 1; i <= 5; i++) {
    await new Promise((r) => setTimeout(r, 6000));
    const v = await fetchText(rawUrl + "?cb=" + Date.now());
    let got = "unparseable";
    if (v.status === 200) {
      try {
        got = JSON.parse(v.body)._meta.version;
      } catch (e) {
        /* keep */
      }
    }
    console.log("  verify " + i + ": HTTP " + v.status + " serves v" + got);
    if (got === version) {
      console.log("");
      console.log("Published and verified: " + rawUrl);
      console.log("China mirror: the sync Action now runs; confirm with npm run registry:check-feeds");
      process.exit(0);
    }
  }
  console.error("VERIFY FAIL — pushed, but the raw URL never served v" + version);
  process.exit(1);
}

main();
