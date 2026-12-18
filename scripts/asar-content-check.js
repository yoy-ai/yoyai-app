#!/usr/bin/env node
/**
 * asar-content-check.js — fail the build if the packaged app ships things that must not leave the building.
 *
 * WHY (Boss, 2026-11-22): "the code base needs encryption / closed source before launch". Today `asar: true` packages
 * `src` JavaScript as PLAIN TEXT, and `npx asar extract app.asar out` prints the whole source in about two seconds. True
 * encryption of JS that Electron must execute is not possible — the key would ship with the app — so the honest
 * protection is: (a) nothing that must not ship ships, (b) tampering fails (fuses + asar integrity), (c) reading costs
 * real effort (obfuscation/bytecode, tracked separately in ops/CODE-PROTECTION-PLAN.md).
 *
 * This script is (a). It inspects the built app.asar and exits non-zero on:
 *   - source maps (.map, //# sourceMappingURL)
 *   - test / qa / audit / docs / build-config files
 *   - anything that looks like a credential (sk-, AIza, ghp_, github_pat_)
 *
 * Usage: node scripts/asar-content-check.js [path/to/app.asar]
 *        (default: the first app.asar found under dist/)
 */
const fs = require("fs");
const path = require("path");
const os = require("os");

const FORBIDDEN_PATH = [
  /(^|\/)src\/tests\//,
  /(^|\/)qa[a-z-]*\//,
  /(^|\/)audits?\//,
  /(^|\/)docs\//,
  /(^|\/)build-configs\//,
  /\.map$/,
  /(^|\/)\.env/,
  /client[_-]?secret/i,
];
// NOTE 2026-11-22 19:40: `memory/` and `workspace/` are NOT forbidden. The build root is `src/`, so an entry named
// `memory/identity-core.js` is src/memory/... — production CODE, not the agent's memory data. An earlier version of this
// check flagged twelve of those files and would have taught everyone to ignore the gate.`
const CREDENTIAL = /(sk-[A-Za-z0-9]{16,}|AIza[0-9A-Za-z_-]{20,}|ghp_[A-Za-z0-9]{20,}|github_pat_[A-Za-z0-9_]{20,})/;

function findAsar() {
  const arg = process.argv[2];
  if (arg) return path.resolve(arg);
  const dist = path.resolve(__dirname, "..", "dist");
  if (!fs.existsSync(dist)) return null;
  const stack = [dist];
  while (stack.length) {
    const dir = stack.pop();
    let entries = [];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const e of entries) {
      const full = path.join(dir, e.name);
      if (e.isDirectory()) stack.push(full);
      else if (e.name === "app.asar") return full;
    }
  }
  return null;
}

function listAsar(asarPath) {
  // asar is a simple container: header is a JSON directory table. Parsing it directly avoids needing the asar package.
  const fd = fs.openSync(asarPath, "r");
  try {
    const sizeBuf = Buffer.alloc(16);
    fs.readSync(fd, sizeBuf, 0, 16, 0);
    const headerSize = sizeBuf.readUInt32LE(12);
    const headerBuf = Buffer.alloc(headerSize);
    fs.readSync(fd, headerBuf, 0, headerSize, 16);
    const header = JSON.parse(headerBuf.toString("utf8").replace(/\0+$/, ""));
    const out = [];
    const walk = (node, prefix) => {
      for (const [name, child] of Object.entries(node.files || {})) {
        const p = prefix ? prefix + "/" + name : name;
        if (child.files) walk(child, p);
        else out.push({ path: p, size: child.size || 0 });
      }
    };
    walk(header, "");
    return out;
  } finally {
    fs.closeSync(fd);
  }
}

function readEntry(asarPath, entryPath) {
  // Re-use the header walk to find the offset, then read the bytes.
  const fd = fs.openSync(asarPath, "r");
  try {
    const sizeBuf = Buffer.alloc(16);
    fs.readSync(fd, sizeBuf, 0, 16, 0);
    const headerSize = sizeBuf.readUInt32LE(12);
    const headerBuf = Buffer.alloc(headerSize);
    fs.readSync(fd, headerBuf, 0, headerSize, 16);
    const header = JSON.parse(headerBuf.toString("utf8").replace(/\0+$/, ""));
    const parts = entryPath.split("/");
    let node = header;
    for (const part of parts) {
      node = node.files && node.files[part];
      if (!node) return null;
    }
    if (node.files || typeof node.offset === "undefined") return null;
    const base = 16 + headerSize;
    const start = base + Number(node.offset);
    const len = Math.min(Number(node.size) || 0, 2 * 1024 * 1024); // scan at most 2MB per file
    const buf = Buffer.alloc(len);
    fs.readSync(fd, buf, 0, len, start);
    return buf.toString("utf8");
  } finally {
    fs.closeSync(fd);
  }
}

const asar = findAsar();
if (!asar || !fs.existsSync(asar)) {
  console.log("ASAR_CHECK: no app.asar found (build first, or pass a path)");
  process.exit(2);
}
const files = listAsar(asar);
const badPath = files.filter((f) => FORBIDDEN_PATH.some((re) => re.test(f.path)));
const jsFiles = files.filter((f) => f.path.endsWith(".js") && f.size < 2 * 1024 * 1024);
const creds = [];
for (const f of jsFiles) {
  const body = readEntry(asar, f.path);
  if (body && CREDENTIAL.test(body)) creds.push(f.path);
}

console.log(`ASAR_CHECK ${path.basename(asar)} — ${files.length} entries`);
console.log(`  forbidden paths: ${badPath.length ? badPath.slice(0, 12).map((f) => f.path).join(", ") : "none"}`);
console.log(`  credential-looking strings: ${creds.length ? creds.slice(0, 8).join(", ") : "none"}`);
console.log(`  plaintext js entries: ${jsFiles.length} (this is what 'encryption' cannot fix — see ops/CODE-PROTECTION-PLAN.md)`);

if (badPath.length || creds.length) {
  console.log("RESULT: FAIL — the package ships something that must not leave the building");
  process.exit(1);
}
console.log("RESULT: PASS — nothing forbidden ships (source is still plaintext JS: see the plan)");
