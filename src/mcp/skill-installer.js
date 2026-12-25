/**
 * Skill Installer — durable, agent-driven MCP skill installation.
 *
 * WHY THIS EXISTS:
 *   Previous skill installs cloned repos into the SHARED ~/YOY/Extensions/
 *   dir but never (a) created yoy-plugin.json manifests, (b) registered the
 *   skills in the per-instance plugin-slots.json, or (c) copied into each
 *   agent's per-instance dataRoot/Extensions dir. The result: skills were
 *   "half-installed" — they worked as hidden MCP servers but NEVER appeared
 *   in the Extensions UI. This module fixes that by making installation a
 *   single, verifiable, UI-visible operation.
 *
 * USAGE (any LLM agent can call this — CLI or IPC):
 *   node skill-installer.js install --instance <dataRoot> --repo owner/repo [--ref main] [--method auto|skills-mcp|node|npx] [--skills-dir skills] [--name <id>]
 *   node skill-installer.js install --instance <dataRoot> --local /path/to/skill [--name <id>]   # register an already-downloaded skill dir
 *   node skill-installer.js remove  --instance <dataRoot> --name <id>
 *   node skill-installer.js status --instance <dataRoot> [--json]
 *   node skill-installer.js doctor  --instance <dataRoot>      # verify all skills are UI-visible
 *
 * INSTANCE: the per-instance dataRoot as an ABSOLUTE PATH (app.getPath("userData")).
 * There is deliberately no built-in name → path table: the product must not
 * assume any named home directory exists on the user's machine.
 *
 * INSTALL DOES:
 *   1. Clone (or copy) the skill into <dataRoot>/Extensions/<name>
 *   2. Auto-detect the serving method (skills-mcp | node server | npx pkg)
 *   3. Write a yoy-plugin.json manifest (for OPL registration)
 *   4. Register the skill in <dataRoot>/config/mcp-servers.json (MCP server, enabled)
 *   5. Register the skill in <dataRoot>/config/plugin-slots.json (UI-visible, enabled)
 *   -> The skill now appears in the Extensions tab with active/inactive/paused/remove.
 */

const boundaryFs = require("../runtime/util/boundary-fs");
const path = require("path");
const os = require("os");
const { execFileSync } = require("child_process");
const { writeJsonAtomicSync } = require("../runtime/util/atomic-write");
const DEFAULT_MAX_SLOTS = 0; // Unlimited (Boss directive 2026-12-21)

// ---------------------------------------------------------------------------
// SECURITY NOTE — non-literal fs calls (eslint security/detect-non-literal-fs-filename):
// Every path in this module is built from exactly ONE of two validated sources:
//   1. _safeId() — strips everything outside [a-z0-9._-] and explicitly rejects
//      "."/".." so paths cannot escape <dataRoot>/Extensions/ (IPC "skill-remove"
//      passes params.name straight through, so the guard lives here);
//   2. operator-supplied --local/--instance absolute paths — CLI design feature
//      (documented in USAGE above; same trust level as the icloud-drive root
//      justified in #3109).
// Raw fs is gone from this file (debt 2026-11-17): every call delegates to
// boundaryFs, the tree's single fs owner, so no suppression is needed here
// anymore. Any NEW fs call below must keep its path in one of these two
// shapes AND go through boundaryFs; a 3rd source (request-supplied paths)
// must never be introduced.
// ---------------------------------------------------------------------------

// ── Helpers ──────────────────────────────────────────────────────────────

function _readJson(file, fallback = null) {
  try {
    if (!boundaryFs.exists(file)) return fallback;
    return JSON.parse(boundaryFs.read(file, "utf8"));
  } catch (e) {
    console.error(`[skill-installer] Failed to read JSON ${file}: ${e.message}`);
    return fallback;
  }
}

function _writeJson(file, data) {
  writeJsonAtomicSync(file, data); // owner: unique temp + mkdir -p + residue-free
}

function _instanceDir(instance) {
  const raw = String(instance == null ? "" : instance).trim();
  // The dataRoot must be an absolute path (app.getPath("userData") on every
  // edition). Bare names are rejected: there is no name → path table, so a
  // bare name could only ever mean "write somewhere we did not intend".
  if (raw.startsWith("/") || raw.startsWith("~") || /^[a-zA-Z]:[\\/]/.test(raw)) {
    // Windows drive paths too
    return raw.replace(/^~/, os.homedir());
  }
  throw new Error(`skill-installer: instance must be an absolute dataRoot path, got "${raw}". `);
}

function _safeId(name) {
  const safe = String(name || "")
    .toLowerCase()
    .replace(/[^a-z0-9._-]/g, "-")
    .replace(/-+/g, "-")
    .replace(/^-|-$/g, "")
    .slice(0, 60);
  // Reject empty and dot-only ids. "." and ".." survive the character filter and
  // are real path segments, so path.join(dataRoot,"Extensions",id) would resolve
  // OUTSIDE Extensions/ — removeSkill() then rmSync()s the instance dataRoot
  // itself (or the whole Extensions dir when id is ""). IPC "skill-remove"
  // passes params.name straight through, so the guard has to live here.
  if (!safe || safe === "." || safe === "..") {
    throw new Error(`Invalid skill id "${String(name).slice(0, 60)}"`);
  }
  return safe;
}

function _shallowClone(repo, dest, ref) {
  if (boundaryFs.exists(dest)) {
    try {
      execFileSync("git", ["-C", dest, "pull", "--ff-only"], {
        encoding: "utf8",
        stdio: ["ignore", "pipe", "pipe"],
        timeout: 240000,
        windowsHide: true, // win-review MCP-02: GUI-reachable — no console flash on Windows
      });
      return { updated: true };
    } catch (_) {
      return { updated: false };
    }
  }
  boundaryFs.mkdirp(path.dirname(dest), { recursive: true });
  let url = repo;
  if (!/^https?:\/\//.test(repo) && !/^git@/.test(repo)) {
    url = `https://github.com/${repo}.git`;
  }
  const args = ["clone", "--depth", "1"];
  if (ref) args.push("--branch", String(ref));
  args.push(url, dest);
  try {
    execFileSync("git", args, {
      encoding: "utf8",
      stdio: ["ignore", "pipe", "pipe"],
      timeout: 240000,
      windowsHide: true, // win-review MCP-02: GUI-reachable — no console flash on Windows
    });
  } catch (err) {
    throw new Error(`git clone failed: ${String(err.stderr || err.message).slice(-2000)}`);
  }
  return { updated: false, cloned: true };
}

function _copyMerge(src, dest) {
  const entries = boundaryFs.readdir(src, { withFileTypes: true });
  for (const e of entries) {
    if (e.name === ".git") continue; // don't copy git internals
    const s = path.join(src, e.name);
    const d = path.join(dest, e.name);
    if (e.isDirectory()) {
      boundaryFs.mkdirp(d, { recursive: true });
      _copyMerge(s, d);
    } else if (e.isFile()) {
      if (!boundaryFs.exists(d)) {
        boundaryFs.copy(s, d);
      }
    } else {
      // Skip symlinks, sockets, fifos, devices — not copyable safely
      console.log(`[skill-installer] skipping non-regular file: ${s}`);
    }
  }
}

function _copySkillDir(srcDir, destDir) {
  if (!boundaryFs.exists(srcDir)) throw new Error(`Source skill dir not found: ${srcDir}`);
  boundaryFs.mkdirp(path.dirname(destDir), { recursive: true });
  boundaryFs.mkdirp(destDir, { recursive: true });
  _copyMerge(srcDir, destDir);
}

// ── Serving-method detection ─────────────────────────────────────────────

function _detectMethod(dir, opts) {
  const method = (opts.method || "auto").toLowerCase();

  // Explicit override
  if (method === "skills-mcp") {
    const skillsDir = path.join(dir, opts.skillsDir || "skills");
    if (!boundaryFs.exists(skillsDir)) {
      throw new Error(`skills-mcp requested but "${skillsDir}" does not exist`);
    }
    return { method: "skills-mcp", command: "npx", args: ["-y", "skills-mcp", "-s", skillsDir], entry: skillsDir };
  }
  if (method === "node") {
    const entry = path.join(dir, opts.entry || "index.js");
    if (!boundaryFs.exists(entry)) throw new Error(`node requested but "${entry}" does not exist`);
    return { method: "node", command: "node", args: [entry], entry };
  }
  if (method === "npx") {
    return { method: "npx", command: "npx", args: ["-y", opts.package || opts.repo], entry: null };
  }

  // Auto-detect
  // 1. skills-mcp (a skills/ folder with SKILL.md files)
  for (const cand of [opts.skillsDir || "skills", ".cursor/skills", ".agents/skills"]) {
    const skillsDir = path.join(dir, cand);
    if (boundaryFs.exists(skillsDir)) {
      const hasSkillMd = boundaryFs.readdir(skillsDir).some((f) => {
        try {
          return (
            boundaryFs.stat(path.join(skillsDir, f)).isDirectory() &&
            boundaryFs.exists(path.join(skillsDir, f, "SKILL.md"))
          );
        } catch (_) {
          return false;
        }
      });
      if (hasSkillMd) {
        return { method: "skills-mcp", command: "npx", args: ["-y", "skills-mcp", "-s", skillsDir], entry: skillsDir };
      }
    }
  }
  // 2. node server (explicit entry, then package.json main)
  if (opts.entry) {
    const entry = path.join(dir, opts.entry);
    if (boundaryFs.exists(entry)) {
      return { method: "node", command: "node", args: [entry], entry };
    }
  }
  const pkg = path.join(dir, "package.json");
  if (boundaryFs.exists(pkg)) {
    const pj = _readJson(pkg, {});
    const main = pj.main || "index.js";
    const entry = path.join(dir, main);
    if (boundaryFs.exists(entry)) {
      return { method: "node", command: "node", args: [entry], entry };
    }
  }
  // 3. Fall back to npx of the repo
  return { method: "npx", command: "npx", args: ["-y", opts.repo], entry: null };
}

// ── Manifest generation ──────────────────────────────────────────────────

function _buildManifest(name, displayName, description, serving, repo, ref, opts = {}) {
  return {
    name,
    version: "1.0.0",
    displayName,
    description,
    license: "UNKNOWN",
    type: "mcp",
    entry: serving.entry ? path.basename(serving.entry) : "server.js",
    homepage: /^https?:\/\//.test(repo) ? repo : `https://github.com/${repo}`,
    author: "YOY Skill Installer",
    category: "skills",
    verified: opts.verified === true,
    provenance:
      opts.verified === true
        ? { source: "YOY curated catalogue", reviewedAt: new Date().toISOString() }
        : { source: "unverified external source" },
    permissions: ["network", "fs"],
    tags: ["mcp", "skill", "github-install"],
    mcp: {
      transport: "stdio",
      command: serving.command,
      args: serving.args,
      env: {},
    },
  };
}

// ── Core operations ──────────────────────────────────────────────────────

/**
 * Install a skill into a specific instance.
 */
function installSkill(opts) {
  const dataRoot = _instanceDir(opts.instance);
  const existingSlots = _readJson(path.join(dataRoot, "config", "plugin-slots.json"), {}) || {};
  const maxSlots = Number(existingSlots.maxSlots ?? DEFAULT_MAX_SLOTS);
  const activeSlots = Object.values(existingSlots.skills || {}).filter(
    (skill) => skill && skill.enabled !== false,
  ).length;
  if (opts.enabled !== false && maxSlots > 0 && activeSlots >= maxSlots) {
    throw new Error(`Max ${maxSlots} active skills reached. Disable another skill first.`);
  }
  const srcName = opts.local ? path.basename(opts.local) : (opts.repo || "").replace(/\.git$/, "");
  const name = _safeId(opts.name || srcName);
  const extDir = path.join(dataRoot, "Extensions", name);

  console.log(`[skill-installer] Installing "${name}" into ${dataRoot}`);

  // 0. Verify dataRoot writable (encryption safety)
  try {
    const probe = path.join(dataRoot, ".write-test");
    boundaryFs.write(probe, "ok");
    boundaryFs.remove(probe);
  } catch (e) {
    throw new Error(`dataRoot not writable (is it encrypted/read-only?): ${dataRoot} — ${e.message}`);
  }

  // 1. Clone (or copy) the skill into the per-instance Extensions dir
  if (opts.local) {
    _copySkillDir(opts.local, extDir);
  } else if (opts.repo) {
    _shallowClone(opts.repo, extDir, opts.ref);
  } else {
    throw new Error("Must provide either --repo (GitHub) or --local (existing dir)");
  }

  // 2. Detect serving method
  const serving = _detectMethod(extDir, opts);

  // 3. Write yoy-plugin.json manifest
  const manifest = _buildManifest(
    name,
    opts.displayName || name,
    opts.description || `MCP skill: ${name}`,
    serving,
    opts.repo || opts.local || "local",
    opts.ref,
    opts,
  );
  _writeJson(path.join(extDir, "yoy-plugin.json"), manifest);

  // 4. Register in mcp-servers.json
  const mcpPath = path.join(dataRoot, "config", "mcp-servers.json");
  const mcp = _readJson(mcpPath, {}) || {};
  mcp[name] = {
    id: name,
    name: manifest.displayName,
    description: manifest.description,
    command: serving.command,
    args: serving.args,
    env: {},
    enabled: opts.enabled !== false,
    autoStart: true,
    icon: opts.icon || "🔌",
    category: "skills",
    source: "skill-installer",
    verified: manifest.verified,
    provenance: manifest.provenance,
    installedAt: new Date().toISOString(),
    note: `Installed from ${opts.repo || opts.local}${opts.ref ? ` @ ${opts.ref}` : ""}. Managed via Extensions tab.`,
  };
  _writeJson(mcpPath, mcp);

  // 5. Register in plugin-slots.json (UI-visible skill registry)
  const slotsPath = path.join(dataRoot, "config", "plugin-slots.json");
  const slots = _readJson(slotsPath, { maxSlots: 0, maxContextChars: 15000, skills: {} }) || {};
  if (!slots.skills) slots.skills = {};
  slots.skills[name] = {
    id: name,
    name: manifest.displayName,
    description: manifest.description,
    version: "1.0.0",
    author: "YOY Skill Installer",
    category: "skills",
    charCount: (manifest.description || "").length,
    enabled: opts.enabled !== false,
    addedAt: Date.now(),
    filePath: path.join(extDir, "yoy-plugin.json"),
    source: "skill-installer",
    verified: manifest.verified,
    provenance: manifest.provenance,
  };
  slots.savedAt = Date.now();
  _writeJson(slotsPath, slots);

  console.log(
    `[skill-installer] ✅ "${name}" installed — visible in Extensions UI (mcp-servers.json + plugin-slots.json)`,
  );
  return {
    success: true,
    name,
    instance: opts.instance,
    dataRoot,
    extDir,
    servingMethod: serving.method,
    registered: { mcp: true, slots: true, manifest: true },
    mcpConfig: mcp[name],
  };
}

/**
 * Remove a skill from a specific instance.
 */
function removeSkill(instance, name) {
  const dataRoot = _instanceDir(instance);
  const safe = _safeId(name);

  const mcpPath = path.join(dataRoot, "config", "mcp-servers.json");
  const mcp = _readJson(mcpPath, {}) || {};
  let removedMcp = false;
  if (mcp[safe]) {
    delete mcp[safe];
    _writeJson(mcpPath, mcp);
    removedMcp = true;
  }

  const slotsPath = path.join(dataRoot, "config", "plugin-slots.json");
  const slots = _readJson(slotsPath, {}) || {};
  let removedSlots = false;
  if (slots.skills?.[safe]) {
    delete slots.skills[safe];
    slots.savedAt = Date.now();
    _writeJson(slotsPath, slots);
    removedSlots = true;
  }

  const extDir = path.join(dataRoot, "Extensions", safe);
  let removedDir = false;
  if (boundaryFs.exists(extDir)) {
    boundaryFs.rm(extDir, { recursive: true, force: true });
    removedDir = true;
  }

  console.log(`[skill-installer] ✅ "${safe}" removed from ${dataRoot}`);
  return { success: true, name: safe, instance, removed: { mcp: removedMcp, slots: removedSlots, dir: removedDir } };
}

/**
 * Show install status for an instance — verifies UI visibility.
 */
function status(instance, asJson = false) {
  const dataRoot = _instanceDir(instance);
  const mcp = _readJson(path.join(dataRoot, "config", "mcp-servers.json"), {}) || {};
  const slots = _readJson(path.join(dataRoot, "config", "plugin-slots.json"), {}) || {};
  const extDir = path.join(dataRoot, "Extensions");

  const skills = [];
  const allIds = new Set([
    ...Object.keys(mcp).filter((k) => mcp[k] && (mcp[k].category === "skills" || mcp[k].source === "skill-installer")),
    ...Object.keys(slots.skills || {}),
  ]);
  for (const id of allIds) {
    const m = mcp[id] || {};
    const s = slots.skills ? slots.skills[id] : undefined;
    const hasManifest = boundaryFs.exists(path.join(extDir, id, "yoy-plugin.json"));
    const dirExists = boundaryFs.exists(path.join(extDir, id));
    skills.push({
      id,
      name: s ? s.name : m.name,
      enabled: s ? s.enabled : m.enabled !== false,
      mcpRegistered: !!mcp[id],
      uiRegistered: !!s,
      hasManifest,
      dirExists,
      visible: !!s && hasManifest && dirExists,
    });
  }

  if (asJson) return { instance, dataRoot, skills };
  console.log(`\n=== Skill status for ${instance} (${dataRoot}) ===`);
  for (const s of skills) {
    const vis = s.visible ? "✅ UI-VISIBLE" : s.uiRegistered ? "⚠️ registered-but-not-visible" : "❌ not-visible";
    console.log(`  ${s.enabled ? "🟢" : "⏸️"} ${s.name} [${s.id}] — ${vis}`);
  }
  return { instance, dataRoot, skills };
}

/**
 * Doctor — verify all configured skills are actually UI-visible for an instance.
 */
function doctor(instance) {
  const dataRoot = _instanceDir(instance);
  const issues = [];
  const mcp = _readJson(path.join(dataRoot, "config", "mcp-servers.json"), {}) || {};
  const slots = _readJson(path.join(dataRoot, "config", "plugin-slots.json"), {}) || {};
  const extDir = path.join(dataRoot, "Extensions");

  for (const [id, cfg] of Object.entries(mcp)) {
    if (cfg.source !== "skill-installer" && cfg.category !== "skills") continue;
    if (!slots.skills?.[id])
      issues.push(`Skill "${id}" registered in MCP but MISSING from plugin-slots.json (not UI-visible)`);
    if (!boundaryFs.exists(path.join(extDir, id, "yoy-plugin.json")))
      issues.push(`Skill "${id}" missing yoy-plugin.json manifest`);
    if (!boundaryFs.exists(path.join(extDir, id))) issues.push(`Skill "${id}" Extensions dir missing`);
  }
  for (const [id, s] of Object.entries(slots.skills || {})) {
    if (!mcp[id]) issues.push(`Skill "${id}" in plugin-slots but MISSING from mcp-servers.json`);
  }

  if (issues.length === 0) {
    console.log(`[doctor] ${instance}: all skills healthy & UI-visible ✅`);
    return { instance, healthy: true, issues: [] };
  }
  console.log(`[doctor] ${instance}: ${issues.length} issue(s) found:`);
  for (const i of issues) console.log(`  ❌ ${i}`);
  return { instance, healthy: issues.length === 0, issues };
}

/**
 * Fix a broken install by re-registering from an existing Extensions dir.
 */
function fixInstall(instance, name) {
  const dataRoot = _instanceDir(instance);
  const safe = _safeId(name);
  const extDir = path.join(dataRoot, "Extensions", safe);
  if (!boundaryFs.exists(extDir)) {
    throw new Error(`Extensions dir not found for "${safe}" in ${instance}: ${extDir}`);
  }
  const opts = { method: "auto" };
  const serving = _detectMethod(extDir, opts);
  const manifest = _buildManifest(safe, safe, `MCP skill: ${safe}`, serving, "local", null);
  _writeJson(path.join(extDir, "yoy-plugin.json"), manifest);

  const mcpPath = path.join(dataRoot, "config", "mcp-servers.json");
  const mcp = _readJson(mcpPath, {}) || {};
  mcp[safe] = {
    id: safe,
    name: safe,
    description: manifest.description,
    command: serving.command,
    args: serving.args,
    env: {},
    enabled: true,
    autoStart: true,
    icon: "🔌",
    category: "skills",
    source: "skill-installer",
    installedAt: new Date().toISOString(),
    note: "Fixed by skill-installer doctor",
  };
  _writeJson(mcpPath, mcp);

  const slotsPath = path.join(dataRoot, "config", "plugin-slots.json");
  const slots = _readJson(slotsPath, { maxSlots: 0, maxContextChars: 15000, skills: {} }) || {};
  if (!slots.skills) slots.skills = {};
  slots.skills[safe] = {
    id: safe,
    name: safe,
    description: manifest.description,
    version: "1.0.0",
    author: "YOY Skill Installer",
    category: "skills",
    charCount: manifest.description.length,
    enabled: true,
    addedAt: Date.now(),
    filePath: path.join(extDir, "yoy-plugin.json"),
    source: "skill-installer",
  };
  slots.savedAt = Date.now();
  _writeJson(slotsPath, slots);

  console.log(`[skill-installer] 🔧 "${safe}" fixed & re-registered in ${instance}`);
  return { success: true, name: safe, instance };
}

// ── CLI ──────────────────────────────────────────────────────────────────

function main(argv) {
  const args = argv.slice(2);
  const cmd = args[0];
  const getOpt = (flag) => {
    const i = args.indexOf(flag);
    return i >= 0 && args[i + 1] ? args[i + 1] : undefined;
  };
  const hasFlag = (flag) => args.includes(flag);

  try {
    switch (cmd) {
      case "install": {
        if (!getOpt("--instance"))
          throw new Error(
            "Usage: install --instance <brian|david|eric> --repo <owner/repo> | --local <path> [--ref <ref>] [--name <id>] [--method auto|skills-mcp|node|npx] [--skills-dir <dir>] [--package <pkg>] [--description <txt>] [--icon <emoji>]",
          );
        if (!getOpt("--repo") && !getOpt("--local")) throw new Error("Provide --repo <owner/repo> or --local <path>");
        const result = installSkill({
          instance: getOpt("--instance"),
          repo: getOpt("--repo"),
          local: getOpt("--local"),
          ref: getOpt("--ref"),
          name: getOpt("--name"),
          method: getOpt("--method"),
          skillsDir: getOpt("--skills-dir"),
          entry: getOpt("--entry"),
          package: getOpt("--package"),
          description: getOpt("--description"),
          icon: getOpt("--icon"),
          displayName: getOpt("--display-name"),
          enabled: !hasFlag("--disabled"),
        });
        console.log(JSON.stringify(result, null, 2));
        break;
      }
      case "remove": {
        if (!getOpt("--instance") || !getOpt("--name"))
          throw new Error("Usage: remove --instance <brian|david|eric> --name <id>");
        console.log(JSON.stringify(removeSkill(getOpt("--instance"), getOpt("--name")), null, 2));
        break;
      }
      case "status": {
        if (!getOpt("--instance")) throw new Error("Usage: status --instance <brian|david|eric>");
        status(getOpt("--instance"), hasFlag("--json"));
        break;
      }
      case "doctor": {
        if (!getOpt("--instance")) throw new Error("Usage: doctor --instance <brian|david|eric>");
        const r = doctor(getOpt("--instance"));
        process.exitCode = r.healthy ? 0 : 1;
        break;
      }
      case "seed": {
        if (!getOpt("--instance")) throw new Error("Usage: seed --instance <brian|david|eric>");
        console.log(JSON.stringify(seedStarterPack(getOpt("--instance")), null, 2));
        break;
      }
      case "fix": {
        if (!getOpt("--instance") || !getOpt("--name"))
          throw new Error("Usage: fix --instance <brian|david|eric> --name <id>");
        console.log(JSON.stringify(fixInstall(getOpt("--instance"), getOpt("--name")), null, 2));
        break;
      }
      default:
        console.log(`Usage: node skill-installer.js <install|remove|status|doctor|fix> [options]

Commands:
  install --instance <brian|david|eric> --repo <owner/repo>|--local <path>  Install a skill into the instance's Extensions UI
  remove  --instance <brian|david|eric> --name <id>           Remove a skill from the instance
  status  --instance <brian|david|eric> [--json]              Show UI-visibility status
  doctor  --instance <brian|david|eric>                       Verify all skills are healthy & UI-visible (exit 1 if broken)
  fix     --instance <brian|david|eric> --name <id>           Re-register a broken install
  seed    --instance <brian|david|eric>                        Seed the curated starter pack (examples)`);
        process.exitCode = 1;
    }
  } catch (e) {
    console.error(`[skill-installer] ERROR: ${e.message}`);
    process.exitCode = 1;
  }
}

// ── STARTER PACK — curated, well-known, zero-API-key MCP skills ────────────
// Seeded on first run as working EXAMPLES so users learn what skills are.
// All are official/reputable servers, need NO API key, and help general daily
// tasks. Users can pause/remove them freely (they are marked builtin:starter).
const STARTER_PACK = [
  {
    id: "fetch",
    displayName: "Fetch — Web Reader",
    description: "Fetch any URL and read it as clean text (built-in local server, zero deps)",
    localServer: "fetch-mcp", // embedded zero-dependency Node server
    category: "web",
    icon: "🌐",
  },
  {
    id: "sequential-thinking",
    displayName: "Sequential Thinking",
    description: "Structured multi-step reasoning for complex problems (official MCP server)",
    pkg: "@modelcontextprotocol/server-sequential-thinking",
    category: "reasoning",
    icon: "🧠",
  },
  {
    id: "context7",
    displayName: "Context7 — Live Docs",
    description: "Up-to-date documentation for any library — free, no API key",
    pkg: "@upstash/context7-mcp",
    category: "knowledge",
    icon: "📚",
  },
  {
    id: "time",
    displayName: "Time — Timezones",
    description: "Current time, timezone conversion, date math (built-in local server, zero deps)",
    localServer: "time-mcp", // embedded zero-dependency Node server
    category: "utility",
    icon: "🕐",
  },
];

/**
 * Install an npx-based official MCP server as a starter skill.
 * No clone needed — registers directly with manifests + both registries.
 */
function installNpxSkill(instance, item, options = {}) {
  const dataRoot = _instanceDir(instance);
  const name = _safeId(item.id);
  const extDir = path.join(dataRoot, "Extensions", name);
  boundaryFs.mkdirp(extDir, { recursive: true });

  // Resolve serving command: embedded zero-dep local server (preferred) or npx pkg
  let servingCommand = "npx";
  let servingArgs = ["-y", item.pkg];
  if (item.localServer) {
    const embeddedDir = path.join(__dirname, "local-servers");
    const embedded = path.join(embeddedDir, item.localServer + ".js");
    if (!boundaryFs.exists(embedded)) {
      throw new Error(`Embedded local server not found: ${embedded}`);
    }
    const serverFile = path.join(extDir, item.localServer + ".js");
    boundaryFs.copy(embedded, serverFile);
    servingCommand = "node";
    servingArgs = [serverFile];
  }

  // Manifest — builtin starter flag so UI can badge it as an example
  const manifest = {
    id: name,
    name: item.displayName,
    description: item.description,
    version: "1.0.0",
    author: "YOY AI",
    type: "skill",
    builtin: true,
    starter: true,
    serving: { method: servingCommand, command: servingCommand, args: servingArgs },
    category: item.category,
    icon: item.icon,
    source: "starter-pack",
    installedAt: new Date().toISOString(),
  };
  _writeJson(path.join(extDir, "yoy-plugin.json"), manifest);

  // mcp-servers.json
  const mcpPath = path.join(dataRoot, "config", "mcp-servers.json");
  const mcp = _readJson(mcpPath, {}) || {};
  mcp[name] = {
    id: name,
    name: item.displayName,
    description: item.description,
    command: servingCommand,
    args: servingArgs,
    env: {},
    enabled: options.enabled !== false,
    autoStart: true,
    icon: item.icon,
    category: "skills",
    source: "starter-pack",
    builtin: true,
    starter: true,
    installedAt: new Date().toISOString(),
    note: "Starter example skill — removable anytime from the Extensions tab.",
  };
  _writeJson(mcpPath, mcp);

  // plugin-slots.json (UI-visible)
  const slotsPath = path.join(dataRoot, "config", "plugin-slots.json");
  const slots = _readJson(slotsPath, { maxSlots: 0, maxContextChars: 15000, skills: {} }) || {};
  if (!slots.skills) slots.skills = {};
  slots.skills[name] = {
    id: name,
    name: item.displayName,
    description: item.description,
    version: "1.0.0",
    author: "YOY AI",
    category: "skills",
    charCount: (item.description || "").length,
    enabled: options.enabled !== false,
    addedAt: Date.now(),
    filePath: path.join(extDir, "yoy-plugin.json"),
    source: "starter-pack",
    builtin: true,
    starter: true,
  };
  slots.savedAt = Date.now();
  _writeJson(slotsPath, slots);

  console.log(`[skill-installer] 🌱 Starter "${name}" seeded into ${dataRoot} — visible in Extensions UI`);
  return { success: true, name, starter: true };
}

/**
 * Seed the curated starter pack into an instance (idempotent — skips existing).
 * Called on first run so new users see working examples of MCP skills.
 */
function seedStarterPack(instance) {
  const dataRoot = _instanceDir(instance);
  const slots = _readJson(path.join(dataRoot, "config", "plugin-slots.json"), {}) || {};
  const existing = Object.keys(slots.skills || {});
  let installed = 0;
  let skipped = 0;
  const maxSlots = Number(slots.maxSlots ?? DEFAULT_MAX_SLOTS);
  let active = existing.filter((id) => slots.skills?.[id]?.enabled !== false).length;
  for (const item of STARTER_PACK) {
    if (existing.includes(item.id)) {
      skipped++;
      continue;
    }
    const enable = maxSlots === 0 || active < maxSlots;
    installNpxSkill(instance, item, { enabled: enable });
    installed++;
    if (enable) active++;
  }
  const summary = { success: true, instance, installed, skipped, seeded: STARTER_PACK.map((s) => s.id) };
  console.log(
    `[skill-installer] 🌱 Starter pack done: ${installed} installed, ${skipped} already present (${dataRoot})`,
  );
  return summary;
}

module.exports = { installSkill, removeSkill, status, doctor, fixInstall, seedStarterPack };

if (require.main === module) {
  main(process.argv);
}
