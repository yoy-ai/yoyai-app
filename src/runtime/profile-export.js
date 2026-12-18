/**
 * YOY Profile Export/Import — 3-Zone Architecture
 * ─────────────────────────────────────────────────────────────────────────────
 * Implements the canonical three-zone portability design (paths.js):
 *
 *   system/    NEVER exported (machine-specific, encrypted secrets)
 *   profile/   LIGHT package — always exported (memories, knowledge, history,
 *              skills, prompts, tasks, sessions). Copy this = new machine
 *              feels identical.
 *   workspace/ HEAVY package — optional export (attachments, generated,
 *              projects, inbox, research, cases). Copy this = new machine
 *              + ALL files.
 *
 * Uses Node's built-in zlib + a zip writer (no external deps) to produce
 * portable .yoypk (profile) / .yoywk (workspace) packages.
 */
const path = require("path");
const os = require("os");
const zlib = require("zlib");

// fs IO owner — src/runtime/util/boundary-fs.js (queue row 6.0).
// WHY: this module's 18 fs sites are all path arithmetic on directories it
// already owns (the resolved data dir and its profile/ + workspace/ zones) or
// on a package path the IPC layer already resolved; every restore write goes
// through _safeZoneDest() first. Raw `fs.*` here left the module inside the
// eslint scope-down where security/detect-non-literal-fs-filename is off,
// which is precisely the blind spot boundary-fs.js exists to remove: with the
// calls moved to the single owner, a NEW unintended fs site is visible again
// (guarded by w1118-profile-export-fs-owner-sentinel), instead of hiding
// behind a glob. The wrappers are byte-identical pass-throughs to node:fs.
const bfs = require("./util/boundary-fs");

const { getPath, getDataDir } = (() => {
  try {
    return require("../runtime/paths");
  } catch (_) {
    return {
      getPath: (k, d) => path.join(d, k),
      getDataDir: () => path.join(os.homedir(), "Library", "Application Support", "YOY AI"),
    };
  }
})();

const MAGIC = "YOYPK"; // YOY PacKage

/**
 * ── Minimal ZIP writer (store method, no compression to keep it dependency-free
 *    but still single-file and portable). Central dir + local headers. ──────
 */
function _crc32(buf) {
  let c,
    crc = 0xffffffff;
  for (let i = 0; i < buf.length; i++) {
    c = (crc ^ buf[i]) & 0xff;
    for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1;
    crc = (crc >>> 8) ^ c;
  }
  return (crc ^ 0xffffffff) >>> 0;
}

function _buildZip(entries) {
  // entries: [{ name, data(Buffer) }]
  const localParts = [];
  const centralParts = [];
  let offset = 0;
  for (const e of entries) {
    const nameBuf = Buffer.from(e.name, "utf8");
    const crc = _crc32(e.data);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0); // sig
    local.writeUInt16LE(20, 4); // version needed
    local.writeUInt16LE(0x0800, 6); // UTF-8 flag
    local.writeUInt16LE(0, 8); // method (store)
    local.writeUInt16LE(0, 10); // mod time
    local.writeUInt16LE(0, 12); // mod date
    local.writeUInt32LE(crc, 14); // crc-32  ← STANDARD OFFSET
    local.writeUInt32LE(e.data.length, 18); // compressed size
    local.writeUInt32LE(e.data.length, 22); // uncompressed size
    local.writeUInt16LE(nameBuf.length, 26); // name length
    local.writeUInt16LE(0, 28); // extra length
    localParts.push(local, nameBuf, e.data);

    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0); // sig
    central.writeUInt16LE(20, 4); // version made by
    central.writeUInt16LE(20, 6); // version needed
    central.writeUInt16LE(0x0800, 8); // flag
    central.writeUInt16LE(0, 10); // method
    central.writeUInt16LE(0, 12); // time
    central.writeUInt16LE(0, 14); // date
    central.writeUInt32LE(crc, 16); // crc
    central.writeUInt32LE(e.data.length, 20); // csize
    central.writeUInt32LE(e.data.length, 24); // usize
    central.writeUInt16LE(nameBuf.length, 28); // name len
    central.writeUInt16LE(0, 30); // extra len
    central.writeUInt16LE(0, 32); // comment len
    central.writeUInt16LE(0, 34); // disk num
    central.writeUInt16LE(0, 36); // int attrs
    central.writeUInt32LE(0, 38); // ext attrs
    central.writeUInt32LE(offset, 42); // local header offset
    centralParts.push(central, nameBuf);
    offset += local.length + nameBuf.length + e.data.length;
  }
  const centralBuf = Buffer.concat(centralParts);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(0, 4);
  end.writeUInt16LE(0, 6);
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(centralBuf.length, 12);
  end.writeUInt32LE(offset, 16);
  end.writeUInt16LE(0, 20);
  return Buffer.concat([...localParts, centralBuf, end]);
}

function _walkDir(dir, base, out) {
  if (!bfs.existsSync(dir)) return;
  for (const f of bfs.readdirSync(dir)) {
    const full = path.join(dir, f);
    const rel = path.relative(base, full).split(path.sep).join("/");
    let st;
    try {
      st = bfs.statSync(full);
    } catch (_) {
      continue;
    }
    if (st.isDirectory()) {
      // Skip empty dirs
      _walkDir(full, base, out);
    } else {
      out.push({ name: rel, data: bfs.readFileSync(full) });
    }
  }
}

/**
 * Export profile/ zone → lightweight portable package (.yoypk)
 * Includes: memories, knowledge, chat_history, sessions, tasks, skills,
 *           prompts, memory-context. Excludes system/ (secrets) entirely.
 * @returns {Promise<{success, packagePath, fileCount, sizeBytes}>}
 */
async function exportProfile({ dataDir, destPath } = {}) {
  const dd = dataDir || getDataDir();
  const profileDir = path.join(dd, "profile");
  const outPath =
    destPath ||
    path.join(dd, "system", "backups", `YOY-profile-${new Date().toISOString().replace(/[:.]/g, "-")}.yoypk`);
  bfs.mkdirSync(path.dirname(outPath), { recursive: true });

  const entries = [];
  // MANIFEST first
  const manifest = {
    magic: MAGIC,
    kind: "profile",
    version: 1,
    createdAt: new Date().toISOString(),
    app: "YOY AI",
    zones: ["profile"],
    contents: {
      memories: "profile/memories",
      knowledge: "profile/knowledge",
      chatHistory: "profile/chat_history.json",
      sessions: "profile/sessions",
      tasks: "profile/tasks",
      skills: "profile/skills",
      prompts: "profile/prompts",
      memoryContext: "profile/memory-context",
    },
  };
  entries.push({ name: "MANIFEST.json", data: Buffer.from(JSON.stringify(manifest, null, 2), "utf8") });

  // Walk profile zone subfolders + files
  const includeSubdirs = ["memories", "knowledge", "sessions", "tasks", "skills", "prompts", "memory-context"];
  for (const sub of includeSubdirs) {
    _walkDir(path.join(profileDir, sub), dd, entries);
  }
  // chat_history.json (root of profile)
  const chatHist = path.join(profileDir, "chat_history.json");
  if (bfs.existsSync(chatHist)) entries.push({ name: "profile/chat_history.json", data: bfs.readFileSync(chatHist) });

  const zip = _buildZip(entries);
  bfs.writeFileSync(outPath, zip);
  return { success: true, packagePath: outPath, fileCount: entries.length, sizeBytes: zip.length };
}

/**
 * Export workspace/ zone → heavy optional package (.yoywk)
 * Includes: attachments, generated, projects, inbox, research, cases.
 */
async function exportWorkspace({ dataDir, destPath } = {}) {
  const dd = dataDir || getDataDir();
  const wsDir = path.join(dd, "workspace");
  const outPath =
    destPath ||
    path.join(dd, "system", "backups", `YOY-workspace-${new Date().toISOString().replace(/[:.]/g, "-")}.yoywk`);
  bfs.mkdirSync(path.dirname(outPath), { recursive: true });

  const entries = [];
  const manifest = {
    magic: MAGIC,
    kind: "workspace",
    version: 1,
    createdAt: new Date().toISOString(),
    zones: ["workspace"],
    contents: ["attachments", "generated", "projects", "inbox", "research", "cases"],
  };
  entries.push({ name: "MANIFEST.json", data: Buffer.from(JSON.stringify(manifest, null, 2), "utf8") });

  for (const sub of ["attachments", "generated", "projects", "inbox", "research", "cases"]) {
    _walkDir(path.join(wsDir, sub), dd, entries);
  }
  const zip = _buildZip(entries);
  bfs.writeFileSync(outPath, zip);
  return { success: true, packagePath: outPath, fileCount: entries.length, sizeBytes: zip.length };
}

/**
 * Validate a package manifest without extracting.
 */
function validatePackage(pkgPath) {
  if (!bfs.existsSync(pkgPath)) return { success: false, error: "File not found" };
  const buf = bfs.readFileSync(pkgPath);
  // Find central dir end record (EOCD) to locate MANIFEST
  // Simple check: does it contain our MANIFEST.json local header?
  const idx = buf.indexOf(Buffer.from("MANIFEST.json"));
  if (idx === -1) return { success: false, error: "Not a valid YOY package (missing MANIFEST)" };
  return {
    success: true,
    kind: buf.includes(Buffer.from('"kind": "profile"'))
      ? "profile"
      : buf.includes(Buffer.from('"kind": "workspace"'))
        ? "workspace"
        : "unknown",
  };
}

/**
 * Extract a .yoypk / .yoywk package into the target data dir.
 * Safe: only restores known zones, never system/.
 *
 * D33-F001: "safe" now means it. Every entry name is resolved through
 * _safeZoneDest() before any write, so a crafted package cannot use ".."
 * segments to escape its zone — including into system/ (the secrets zone).
 */

/**
 * D33-F001 — resolve a package entry's relative name under its zone directory.
 * Returns the absolute destination, or null when the entry must be refused:
 *   - empty / absolute name, or a Windows drive prefix
 *   - any ".." segment (zip-slip)
 *   - a resolved path that falls outside the zone root
 * @param {string} dataDir resolved data dir
 * @param {string} zone    "profile" | "workspace"
 * @param {string} rel     entry name with the zone prefix already stripped
 * @returns {string|null}
 */
function _safeZoneDest(dataDir, zone, rel) {
  if (typeof rel !== "string" || rel.length === 0) return null;
  const norm = rel.replace(/\\/g, "/");
  if (norm.startsWith("/")) return null; // absolute
  if (/^[a-zA-Z]:/.test(norm)) return null; // Windows drive
  if (norm.split("/").includes("..")) return null; // parent traversal
  const zoneRoot = path.resolve(dataDir, zone);
  const target = path.resolve(zoneRoot, norm);
  if (target !== zoneRoot && !target.startsWith(zoneRoot + path.sep)) return null;
  return target;
}

async function importPackage(pkgPath, { dataDir } = {}) {
  const dd = dataDir || getDataDir();
  if (!bfs.existsSync(pkgPath)) return { success: false, error: "Package not found" };
  const buf = bfs.readFileSync(pkgPath);
  // Parse zip local headers
  const restored = [];
  const skipped = [];
  let pos = 0;
  let manifest = null;
  while (pos < buf.length - 4) {
    if (buf.readUInt32LE(pos) !== 0x04034b50) break;
    const nameLen = buf.readUInt16LE(pos + 26);
    const extraLen = buf.readUInt16LE(pos + 28);
    const dataLen = buf.readUInt32LE(pos + 18);
    const entryCrc = buf.readUInt32LE(pos + 14);
    const name = buf.slice(pos + 30, pos + 30 + nameLen).toString("utf8");
    const dataStart = pos + 30 + nameLen + extraLen;
    const data = buf.slice(dataStart, dataStart + dataLen);
    // FIX DEEP-141a: verify the CRC before writing. A truncated or corrupt
    // package used to overwrite the user’s profile with garbage.
    // CRC is only checked when the header carries a real value (streamed zips
    // store 0 + a data descriptor).
    if (entryCrc !== 0 && _crc32(data) !== entryCrc) {
      skipped.push(name + " (crc-mismatch)");
      pos = dataStart + dataLen;
      continue;
    }
    if (name === "MANIFEST.json") {
      // FIX DEEP-141b: a corrupt MANIFEST used to throw out of
      // importPackage() instead of returning {success:false}.
      try {
        manifest = JSON.parse(data.toString("utf8"));
      } catch (e) {
        return { success: false, error: "Corrupt MANIFEST.json in package: " + e.message };
      }
    } else if (name.startsWith("profile/")) {
      // Only restore known profile zone — map back to data dir.
      // D33-F001: containment guard — a crafted entry name must never escape
      // its zone (nor reach system/, which holds secrets).
      const rel = name.slice("profile/".length);
      const dest = _safeZoneDest(dd, "profile", rel);
      if (dest) {
        bfs.mkdirSync(path.dirname(dest), { recursive: true });
        bfs.writeFileSync(dest, data);
        restored.push(dest);
      } else {
        skipped.push(name);
      }
    } else if (name.startsWith("workspace/") || name.startsWith("workspace\\")) {
      const rel = name.replace(/^workspace[\\/]/, "");
      // D33-F001: same containment guard as the profile branch.
      const dest = _safeZoneDest(dd, "workspace", rel);
      if (dest) {
        bfs.mkdirSync(path.dirname(dest), { recursive: true });
        bfs.writeFileSync(dest, data);
        restored.push(dest);
      } else {
        skipped.push(name);
      }
    }
    pos = dataStart + dataLen;
  }
  return { success: true, manifest, restoredCount: restored.length, skippedCount: skipped.length, skipped };
}

module.exports = { exportProfile, exportWorkspace, validatePackage, importPackage, getPath };
