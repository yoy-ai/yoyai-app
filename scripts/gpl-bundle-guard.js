#!/usr/bin/env node
/**
 * gpl-bundle-guard.js — fail the pack if any known-copyleft package ships.
 *
 * WHY (Boss dispatch 2026-11-30): a GPL-3.0-or-later ffmpeg-static build with
 * --enable-nonfree was redistributed inside the signed arm64 DMG
 * (/node_modules/ffmpeg-static/ffmpeg in app.asar). Boss's 2026-09-18
 * directive (quoted in src/ipc/ffmpeg-resolver.js) says a nonfree build MUST
 * NOT be redistributed. This guard makes re-adding it impossible to ship by
 * accident: prebuild:mac + build:mac + pack + release:* all exit non-zero if
 * any banned package is a declared dependency OR physically present in
 * node_modules.
 *
 * Design: allow-list deny, checked at THREE layers (dependency declared,
 * physical copy installed, and optionally inside the built app.asar) so no
 * single miss lets a GPL binary through.
 *
 * Usage:
 *   node scripts/gpl-bundle-guard.js                  # scan repo root
 *   node scripts/gpl-bundle-guard.js <path/to/app.asar>   # + scan an asar
 * Env:
 *   YOY_GPL_GUARD_ROOT     override repo root (tests use this)
 *   YOY_GPL_GUARD_NO_ASAR=1  skip auto-discovery of dist/ app.asar (tests)
 */
const fs = require("fs");
const path = require("path");

// Known-copyleft / nonfree packages that must never ship inside the app.
// Extend with the name+reason as new candidates appear (see
// docs/refactor/COMPLEXITY-PLAN or ops/installer-licence-decisions.md).
const BANNED = [
  { name: "ffmpeg-static", why: "GPL-3.0-or-later WITH --enable-nonfree — Boss directive 2026-09-18 forbids redistribution" },
  { name: "GPL-3.0", why: "placeholder-name catch for the GPL family" },
  { name: "canvas", why: "node-canvas statically embeds Cairo (LGPL-2.1) — static LGPL obliges relinkable object files/source (dispatch 2026-11-30)" },
  { name: "chartjs-node-canvas", why: "depends on node-canvas (Cairo LGPL-2.1 static build) — same LGPL exposure (dispatch 2026-11-30)" },
];

// asar path fragments that must never appear in the packaged archive.
const BANNED_ASAR_FRAGMENTS = ["node_modules/ffmpeg-static/", "node_modules/canvas/", "node_modules/chartjs-node-canvas/"];

function fail(msg) {
  process.stderr.write(`[gpl-bundle-guard] FAIL: ${msg}\n`);
  process.exitCode = 1;
}

function ok(msg) {
  process.stdout.write(`[gpl-bundle-guard] ${msg}\n`);
}

function repoRoot() {
  if (process.env.YOY_GPL_GUARD_ROOT) return path.resolve(process.env.YOY_GPL_GUARD_ROOT);
  return path.resolve(__dirname, "..");
}

// ─── 1. declared dependencies ───────────────────────────────────────────────
function checkPackageDeps(root) {
  const pkgPath = path.join(root, "package.json");
  if (!fs.existsSync(pkgPath)) return false; // let package-specific tests supply their own
  const pkg = JSON.parse(fs.readFileSync(pkgPath, "utf8"));
  let clean = true;
  for (const depTable of ["dependencies", "devDependencies", "optionalDependencies", "peerDependencies"]) {
    const table = pkg[depTable] || {};
    for (const banned of BANNED) {
      if (table[banned.name]) {
        fail(`${depTable}.${banned.name} declared (${table[banned.name]}) — ${banned.why}`);
        clean = false;
      }
    }
  }
  return clean;
}

// ─── 2. physical node_modules presence (only meaningful for prod deps) ──────
function checkNodeModules(root) {
  const nm = path.join(root, "node_modules");
  if (!fs.existsSync(nm)) return true;
  let clean = true;
  for (const banned of BANNED) {
    const p = path.join(nm, banned.name);
    if (fs.existsSync(p)) {
      fail(`node_modules/${banned.name} is physically installed — ${banned.why}`);
      clean = false;
    }
  }
  return clean;
}

// ─── 3. asar content (when a build exists) ─────────────────────────────────
function findAsar(arg) {
  if (arg && fs.existsSync(arg) && fs.statSync(arg).isFile()) return path.resolve(arg);
  const dist = path.resolve(repoRoot(), "dist");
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
  // asar container: 16-byte prefix (4B header size @ offset 12) + JSON table.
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
        else out.push(p);
      }
    };
    walk(header, "");
    return out;
  } finally {
    fs.closeSync(fd);
  }
}

function checkAsar(asarPath) {
  if (!asarPath) return true;
  const entries = listAsar(asarPath);
  let clean = true;
  for (const fragment of BANNED_ASAR_FRAGMENTS) {
    const hits = entries.filter((e) => e.includes(fragment));
    if (hits.length) {
      fail(`app.asar contains ${fragment} (${hits.length} entries, e.g. ${hits[0]}) — GPL binary shipped`);
      clean = false;
    }
  }
  return clean;
}

// ─── main ──────────────────────────────────────────────────────────────────
function main() {
  const root = repoRoot();
  const noAsar = process.env.YOY_GPL_GUARD_NO_ASAR === "1";
  const arg = process.argv[2];

  let clean = true;
  clean = checkPackageDeps(root) && clean;
  clean = checkNodeModules(root) && clean;
  if (!noAsar) {
    const asar = findAsar(arg);
    if (asar) clean = checkAsar(asar) && clean;
  }
  if (clean) ok("clean — no banned copyleft package in deps/node_modules" + (noAsar ? "" : "/asar"));
  else process.stderr.write("[gpl-bundle-guard] BANNED content found — build must not ship.\n");
  process.exitCode = clean ? 0 : 1;
}

main();
