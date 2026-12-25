/**
 * Plugin / MCP / OPL IPC Handlers
 * Extracted from src/main.js
 * Dependencies: BrowserWindow, app, mcpManager, global.pluginSlotManager, global.openPluginLayer, global.mcpManager
 */

function register(ipcMain, deps) {
  const { app } = deps;
  const boundary = require("../runtime/util/boundary-fs");
  const path = require("path");
  const os = require("os");
  const { exec, execFile } = require("child_process");
  const { dialog, BrowserWindow } = require("electron");

  // ── audited-fs boundary — single owner per op (#3156/#3163/#3170 precedent).
  // Every fs.* call in this file MUST go through these 7 owners. Two documented
  // path classes: (a) app-owned — userData/plugin-downloads dir, Extensions dir
  // (mcpManager.extensionsDir | ~/YOY/Extensions), SKILL.md / skills/ constants;
  // (b) handler args — filePath picked via the open-file-dialog handler, or a
  // manifest/skill stem already sanitized to [A-Za-z0-9_-] at every join. Args
  // are NUL-byte rejected here; read-only ops never write.
  const _noNul = (p, op) => {
    if (typeof p !== "string" || p.includes("\0")) {
      throw new Error(`[plugin-handlers] ${op}: non-string or NUL-byte path rejected`);
    }
    return p;
  };
  const _exists = (p) => boundary.exists(_noNul(p, "exists"));
  const _read = (p) => boundary.read(_noNul(p, "read"), "utf8");
  const _write = (p, data) => boundary.write(_noNul(p, "write"), data);
  const _mkdir = (p) => boundary.mkdirp(_noNul(p, "mkdir"));
  const _readdir = (p) => boundary.readdir(_noNul(p, "readdir"));
  const _stat = (p) => boundary.stat(_noNul(p, "stat"));
  const _unlink = (p) => boundary.remove(_noNul(p, "unlink"));
  const _slotMgr = () => global.pluginSlotManager;
  const _noMgr = () => ({ success: false, error: "Slot manager not initialized" });
  // SINGLE owner for "delegate to the slot manager, else the documented
  // not-initialized envelope" (W51 2026-11-20): was 7 hand-copied blocks, each
  // re-reading _slotMgr() and re-spelling the same ternary. Method name is passed
  // in, so every call site forwards its arguments untouched — no behaviour change.
  const _viaSlotMgr = (method, ...args) => {
    const mgr = _slotMgr();
    return mgr ? mgr[method](...args) : _noMgr();
  };
  // SINGLE owners for downloads plumbing (class a): userData/plugin-downloads manifests.
  const _downloadsDir = () => path.join(app.getPath("userData"), "plugin-downloads");
  const _safeStem = (s) => String(s || "").replace(/[^a-zA-Z0-9_-]/g, "_");
  const _safeSlug = (s) => String(s || "").replace(/[^a-zA-Z0-9_-]/g, "-");
  const _manifestPath = (stem) => path.join(_downloadsDir(), _safeStem(stem) + ".json");
  // SINGLE owner for JSON reads (W51, debt 5.0 2026-11-16): was 4 bare JSON.parse(_read(p))
  // sites — one truncated byte on disk threw a raw SyntaxError past _guard. Null + 1 log.
  const _readJson = (p) => {
    try {
      return JSON.parse(_read(p));
    } catch (e) {
      if (global.YOY_DEBUG) console.warn(`[plugin-handlers] unreadable json ${String(e?.message || e).slice(0, 80)}`);
      return null;
    }
  };
  // SINGLE owner for the non-fatal MCP stop/remove path: 3 byte-identical try/catch blocks.
  const _mcpSoft = async (op, fn) => {
    try {
      return await fn();
    } catch (e) {
      if (global.YOY_DEBUG)
        console.warn(`[plugin-handlers] non-fatal mcp ${op} failed: ${String(e?.message || e).slice(0, 80)}`);
      return undefined;
    }
  };
  // SINGLE owner for the "no MCP manager" envelope: 4 sites (2 one-line guards,
  // 2 dangling returns). Same shape, new object per call.
  const _noMcp = () => ({ success: false, error: "MCP Manager not available" });
  // SINGLE owner for install->register->start: 2 byte-identical 14-line blocks.
  // Returns the failure envelope on start error, else null. No log, no rethrow.
  const _connectInstalled = async (result) => {
    if (!global.mcpManager || !result.mcpConfig) return null;
    await global.mcpManager.addServer(result.name, result.mcpConfig);
    try {
      await global.mcpManager.startServer(result.name);
      return null;
    } catch (startError) {
      return {
        success: false,
        error: `Installed but server failed to start: ${startError.message}`,
        installed: result,
      };
    }
  };

  ipcMain.handle("open-file-dialog", async () => {
    const win = BrowserWindow.getAllWindows()[0];
    if (!win) return null;
    const result = await dialog.showOpenDialog(win, {
      properties: ["openFile"],
      filters: [
        { name: "Skill Files", extensions: ["md", "json"] },
        { name: "All Files", extensions: ["*"] },
      ],
    });
    if (result.canceled || result.filePaths.length === 0) return null;
    return result.filePaths[0];
  });

  // ============================================
  // PLUGIN SLOT MANAGER — IPC Handlers
  // ============================================
  ipcMain.handle("plugin-get-slot-info", async () => {
    const mgr = global.pluginSlotManager;
    if (!mgr) return { used: 0, max: 5, available: 5, activeIds: [] };
    return mgr.getSlotInfo();
  });

  ipcMain.handle("plugin-get-all", async () => {
    const mgr = global.pluginSlotManager;
    if (!mgr) return [];
    return mgr.getAllPlugins();
  });

  ipcMain.handle("plugin-register-skill", async (event, filePath) => _viaSlotMgr("registerSkill", filePath));

  ipcMain.handle("plugin-remove-skill", async (event, skillId) => _viaSlotMgr("removeSkill", skillId));

  // [usr 2026-12-22] A skill pause/resume changes what USER SETUP reports —
  // drop the user-situation cache so the next turn is not 60s-stale.
  ipcMain.handle("plugin-toggle-skill", async (event, skillId, enabled) => {
    const res = _viaSlotMgr("toggleSkill", skillId, enabled);
    require("../runtime/sdk/user-situation-registry").invalidateSafe();
    return res;
  });

  ipcMain.handle("plugin-context-stats", async () => {
    const mgr = global.pluginSlotManager;
    if (!mgr) return { usedChars: 0, maxChars: 15000, percentUsed: 0, activeCount: 0, totalRegistered: 0, maxSlots: 3 };
    return mgr.getContextStats();
  });

  // _guard — single owner for the duplicated handler try/catch error envelope:
  // wrapped IPC failures always resolve to { success:false, error } instead of
  // throwing across IPC (same contract the previous inline catch blocks had).
  const _guard =
    (name, fn) =>
    async (...args) => {
      try {
        return await fn(...args);
      } catch (e) {
        return { success: false, error: String((e && e.message) || e) };
      }
    };
  ipcMain.handle(
    "plugin-add-local-tool",
    _guard("plugin-add-local-tool", async (event, filePath) => {
      if (!_exists(filePath)) return { success: false, error: "File not found" };

      const ext = path.extname(filePath).toLowerCase();
      if (ext === ".json") {
        // MCP server config
        const config = _readJson(filePath);
        if (!config) return { success: false, error: "Config file is not valid JSON" };
        if (!config.command && !config.url) {
          return { success: false, error: "Config must have 'command' or 'url' field" };
        }
        const serverConfig = {
          id: config.id || config.name || path.basename(filePath, ".json"),
          name: config.name || path.basename(filePath, ".json"),
          description: config.description || "",
          command: config.command || "npx",
          args: config.args || [],
          env: config.env || {},
          enabled: true,
          autoStart: true,
        };
        if (global.mcpManager) {
          const serverId = serverConfig.id || serverConfig.name;
          await global.mcpManager.addServer(serverId, serverConfig);
          return { success: true, name: serverConfig.name, id: serverId };
        }
        return _noMcp();
      } else if (ext === ".md") {
        // SKILL.md file — register as skill instead
        return _viaSlotMgr("registerSkill", filePath);
      } else {
        return { success: false, error: "Unsupported file type. Use .json (MCP config) or .md (SKILL.md)" };
      }
    }),
  );

  ipcMain.handle("plugin-activate", async (event, serverId) => _viaSlotMgr("activate", serverId));

  ipcMain.handle("plugin-deactivate", async (event, serverId) => _viaSlotMgr("deactivate", serverId));

  ipcMain.handle("plugin-unregister", async (event, serverId) => _viaSlotMgr("unregister", serverId));

  ipcMain.handle(
    "plugin-download-community",
    _guard("plugin-download-community", async (event, { fullName, url, cloneUrl }) => {
      const downloadsDir = _downloadsDir();
      if (!_exists(downloadsDir)) _mkdir(downloadsDir);
      const manifestPath = _manifestPath(fullName || "plugin");
      const manifest = {
        fullName,
        url,
        cloneUrl,
        downloadedAt: new Date().toISOString(),
        status: "downloaded",
      };
      _write(manifestPath, JSON.stringify(manifest, null, 2));
      return { success: true, name: fullName };
    }),
  );

  ipcMain.handle(
    "plugin-install-from-download",
    _guard("plugin-install-from-download", async (event, name) => {
      // plugin-download-community sanitises the manifest filename ("acme/widget-x"
      // -> "acme_widget-x.json") but hands the RAW fullName back to the renderer, so
      // the renderer round-trips a name that cannot be joined directly. Accept both.
      const rawName = String(name || "");
      const manifestPath = [rawName, _safeStem(rawName)].map(_manifestPath).find((candidate) => _exists(candidate));
      if (!manifestPath) return { success: false, error: "Download not found" };
      const manifest = _readJson(manifestPath);
      if (!manifest) return { success: false, error: "Download manifest is unreadable" };
      if (global.mcpManager) {
        const config = {
          name: manifest.fullName || name,
          command: "npx",
          args: ["-y", manifest.fullName],
          description: manifest.fullName,
          enabled: true,
        };
        const serverId2 = config.id || config.name;
        await global.mcpManager.addServer(serverId2, config);
        manifest.status = "installed";
        _write(manifestPath, JSON.stringify(manifest, null, 2));
        return { success: true };
      }
      return _noMcp();
    }),
  );

  ipcMain.handle("plugin-get-downloads", async () => {
    try {
      const downloadsDir = _downloadsDir();
      if (!_exists(downloadsDir)) return [];
      const files = _readdir(downloadsDir).filter((f) => f.endsWith(".json"));
      return files.map((f) => _readJson(path.join(downloadsDir, f))).filter(Boolean);
    } catch (e) {
      return [];
    }
  });

  ipcMain.handle(
    "plugin-deactivate-tool",
    _guard("plugin-deactivate-tool", async (event, name) => {
      const manifestPath = _manifestPath(name);
      if (!_exists(manifestPath)) return { success: false, error: "Tool not found" };
      const manifest = _readJson(manifestPath);
      if (!manifest) return { success: false, error: "Manifest is unreadable" };
      if (global.mcpManager && manifest.status === "installed") {
        await _mcpSoft("stop", () => global.mcpManager.stopServer(manifest.fullName || name));
        manifest.status = "downloaded";
        _write(manifestPath, JSON.stringify(manifest, null, 2));
      }
      return { success: true };
    }),
  );

  ipcMain.handle(
    "plugin-remove-tool",
    _guard("plugin-remove-tool", async (event, name) => {
      const manifestPath = _manifestPath(name);
      if (!_exists(manifestPath)) return { success: false, error: "Tool not found" };
      const manifest = _readJson(manifestPath);
      if (!manifest) return { success: false, error: "Manifest is unreadable" };
      if (global.mcpManager && manifest.status === "installed") {
        await _mcpSoft("stop", () => global.mcpManager.stopServer(manifest.fullName || name));
        await _mcpSoft("remove", () => global.mcpManager.removeServer(manifest.fullName || name));
      }
      _unlink(manifestPath);
      return { success: true };
    }),
  );

  // ─── OPEN PLUGIN LAYER IPC (user-initiated only) ───
  ipcMain.handle("opl-scan", async () => {
    return global.openPluginLayer ? global.openPluginLayer.scan() : { plugins: [], invalid: [] };
  });
  ipcMain.handle("opl-stats", async () => {
    return global.openPluginLayer ? global.openPluginLayer.getStats() : {};
  });
  ipcMain.handle("opl-verify-boundary", async () => {
    return global.openPluginLayer ? global.openPluginLayer.verifyBoundary() : { status: "NO_OPL" };
  });
  ipcMain.handle("opl-remove-plugin", async (event, name) => {
    if (!global.openPluginLayer) return { success: false, error: "OPL not initialized" };
    try {
      const result = await global.openPluginLayer.unregisterPlugin(name);
      if (global.mcpManager) {
        global.mcpManager.removeServer(name).catch((e) => {
          console.warn(
            `[plugin-handlers] removeServer(${name}) after unregister failed: ${String((e && e.message) || e).slice(0, 200)}`,
          );
        });
      }
      if (global.pluginSlotManager) global.pluginSlotManager.syncWithMCPManager();
      return { success: true, ...result };
    } catch (e) {
      return { success: false, error: e.message };
    }
  });
  // ═══════════════════════════════════════════════════════════════════
  // SKILL INSTALL / UPDATE / CATALOG — uniform, encryption-safe flow
  // Skills live in dataRoot/Extensions/ and are served via MCP.
  // These handlers are the SINGLE path both the UI and YOY use, so
  // installs always land in the same writable location.
  // ═══════════════════════════════════════════════════════════════════

  // Detect how a cloned skill repo should be served (MCP command).
  // - skills/ dir → skills-mcp -s <dir> (ECC-style harness)
  // - SKILL.md → single-skill mount via slot manager
  function _detectSkillServing(repoPath) {
    const skillsDir = path.join(repoPath, "skills");
    const skillMd = path.join(repoPath, "SKILL.md");
    if (_exists(skillsDir) && _stat(skillsDir).isDirectory()) {
      return { type: "skills-harness", command: "npx", args: ["-y", "skills-mcp", "-s", skillsDir] };
    }
    if (_exists(skillMd)) return { type: "skill-md", command: null, args: [] };
    return { type: "unknown", command: null, args: [] };
  }

  // Resolve the skill home directory. Prefer the SHARED ~/YOY/Extensions so all
  // skills (existing + new) land in the same writable location the active
  // mcp-servers.json references via absolute paths. Falls back to the
  // instance extensionsDir for non-HQ installs.
  function _resolveExtensionsDir() {
    // PER-INSTANCE FIRST: the active mcpManager resolves extensionsDir to the
    // instance dataRoot (e.g. <dataRoot>/Extensions). Skills must land there
    // so the Extensions tab (plugin-slots.json) can show them. The shared
    // ~/YOY/Extensions dir is ONLY a legacy fallback — installing there made
    // skills invisible to the UI (the "disappearing skills" bug).
    if (global.mcpManager?.extensionsDir) {
      return global.mcpManager.extensionsDir;
    }
    const shared = path.join(os.homedir(), "YOY", "Extensions");
    return shared;
  }

  // ── plugin-get-skill-catalog ──
  // Vetted one-click skill list for the Extensions Tab.
  ipcMain.handle("plugin-get-skill-catalog", async () => {
    const catalog = [
      {
        id: "ecc",
        name: "ECC — Everything Claude Code",
        description: "271 coding skills (patterns, testing, security, debugging, architecture)",
        repo: "https://github.com/hesreallyhim/everything-claude-code.git",
        category: "skills",
        icon: "🧠",
        stars: "242k",
        serving: "harness",
      },
      {
        id: "voltagent-skills",
        name: "VoltAgent Skill Collection",
        description: "1,497+ vendor-grade skills (Anthropic, Vercel, Stripe, Trail of Bits, Figma, Hugging Face)",
        repo: "https://github.com/VoltAgent/awesome-agent-skills.git",
        category: "skills",
        icon: "⚡",
        stars: "30.8k",
        serving: "harness",
      },
      {
        id: "understand-anything",
        name: "Understand Anything",
        description: "Comprehensive knowledge comprehension & research workflows",
        repo: "https://github.com/RealKai42/qwerty-learner.git",
        category: "knowledge",
        icon: "🔍",
        stars: "54.7k",
        serving: "harness",
      },
      {
        id: "ui-ux-pro-max",
        name: "UI-UX Pro Max",
        description: "Design, layout, and frontend polish skill library",
        repo: "https://github.com/YOY-AI/ui-ux-pro-max.git",
        category: "design",
        icon: "🎨",
        stars: "—",
        serving: "harness",
      },
      {
        id: "ponytail",
        name: "Ponytail",
        description: "Zero-RAM lightweight instruction ruleset",
        repo: "https://github.com/YOY-AI/ponytail.git",
        category: "ruleset",
        icon: "🦄",
        stars: "—",
        serving: "skill-md",
      },
      {
        id: "github-mcp",
        name: "GitHub MCP (official)",
        description: "PR, issue, Actions automation on top of native git tools",
        repo: null,
        category: "automation",
        icon: "🐙",
        stars: "28.4k",
        serving: "npx",
        npmPackage: "@modelcontextprotocol/server-github",
      },
    ];
    const extDir = _resolveExtensionsDir();
    return catalog.map((item) => {
      const dir = extDir && item.repo ? path.join(extDir, _safeSlug(item.name)) : null;
      const installed = dir !== null && _exists(dir);
      return { ...item, installed };
    });
  });

  // ── plugin-install-skill ──
  // Clone a skill repo into Extensions dir, auto-detect serving, register as MCP server.
  ipcMain.handle(
    "plugin-install-skill",
    _guard("plugin-install-skill", async (event, { repo, name, category, icon, description }) => {
      if (!repo) return { success: false, error: "No repo URL provided" };
      if (!global.mcpManager) return _noMcp();
      const extDir = _resolveExtensionsDir();
      _mkdir(extDir);
      const safeName = _safeSlug(name || path.basename(repo, ".git"));
      const targetDir = path.join(extDir, safeName);
      if (_exists(targetDir)) {
        return { success: false, error: `Skill "${safeName}" already installed. Use Update instead.` };
      }
      await new Promise((resolve, reject) => {
        execFile(
          "git",
          ["clone", "--depth", "1", repo, targetDir],
          { windowsHide: true, timeout: 120000 },
          (err, _stdout, stderr) => {
            if (err) return reject(new Error(`git clone failed: ${stderr || err.message}`));
            resolve();
          },
        );
      });
      const serving = _detectSkillServing(targetDir);
      if (serving.type === "skill-md") {
        const skillMd = path.join(targetDir, "SKILL.md");
        if (global.pluginSlotManager && _exists(skillMd)) {
          const res = await global.pluginSlotManager.registerSkill(skillMd);
          return { success: true, type: "skill-md", id: safeName, ...res };
        }
        return { success: true, type: "skill-md", id: safeName, note: "SKILL.md found" };
      }
      if (!serving.command) {
        return {
          success: false,
          error: `Could not detect how to serve "${safeName}". Repo must have skills/ or SKILL.md.`,
        };
      }
      const serverId = `${safeName}-skills`;
      const serverConfig = {
        id: serverId,
        name: name || safeName,
        description: description || `${safeName} coding skills`,
        command: serving.command,
        args: serving.args,
        env: {},
        enabled: true,
        autoStart: true,
        installedAt: new Date().toISOString(),
        permissions: [],
        icon: icon || "🧩",
        category: category || "skills",
        _skillDir: targetDir,
        _repo: repo,
      };
      await global.mcpManager.addServer(serverId, serverConfig);
      return { success: true, type: "mcp", id: serverId, name: serverConfig.name, dir: targetDir };
    }),
  );

  // ── plugin-update-skill ──
  // git pull an existing skill repo. Fixes the "static copy can't update" gap.
  ipcMain.handle(
    "plugin-update-skill",
    _guard("plugin-update-skill", async (event, name) => {
      if (!global.mcpManager) return _noMcp();
      const extDir = _resolveExtensionsDir();
      const safeName = _safeSlug(name);
      const targetDir = path.join(extDir, safeName);
      if (!_exists(targetDir) || !_exists(path.join(targetDir, ".git"))) {
        return { success: false, error: `"${safeName}" is not a git repo — cannot update. Reinstall instead.` };
      }
      const serverId = `${safeName}-skills`;
      if (global.mcpManager.servers?.has(serverId)) {
        try {
          await global.mcpManager.stopServer(serverId);
        } catch (stopErr) {
          // Non-fatal: a server that is already down must not block the git pull.
          // Logged so a persistent stop failure is visible instead of swallowed.
          console.warn(`[plugin-handlers] stopServer(${serverId}) failed before update: ${stopErr && stopErr.message}`);
        }
      }
      const result = await new Promise((resolve, reject) => {
        execFile(
          "git",
          ["-C", targetDir, "pull", "--rebase"],
          { windowsHide: true, timeout: 120000 },
          (err, stdout, stderr) => {
            if (err) return reject(new Error(`git pull failed: ${stderr || err.message}`));
            resolve(stdout.trim());
          },
        );
      });
      if (global.mcpManager.servers?.has(serverId)) {
        try {
          await global.mcpManager.startServer(serverId);
        } catch (startErr) {
          // Non-fatal: the pull already succeeded, so the extension on disk is
          // updated; the server will be re-started on next app launch. Logged so
          // a broken manifest surfaces here instead of as a missing capability later.
          console.warn(
            `[plugin-handlers] startServer(${serverId}) failed after update: ${startErr && startErr.message}`,
          );
        }
      }
      return { success: true, name: safeName, result };
    }),
  );

  // ============================================
  // SKILL INSTALLER — durable, UI-visible skill installation
  // Any LLM agent OR the user can trigger these. Every install goes through
  // skill-installer.js which guarantees: per-instance Extensions dir +
  // yoy-plugin.json manifest + mcp-servers.json + plugin-slots.json registration
  // => the skill ALWAYS appears in the Extensions tab (active/inactive/paused/remove).
  // ============================================
  const skillInstaller = require("../mcp/skill-installer");

  // Curated skill packs catalog (anthropics/skills, superpowers, ...) —
  // single source: src/mcp/skill-catalog.js. Renderer Extensions tab reads this.
  ipcMain.handle("skill-catalog", async () => {
    try {
      const { getSkillCatalog } = require("../mcp/skill-catalog");
      const dataRoot = app.getPath("userData");
      return { success: true, packs: getSkillCatalog(dataRoot) };
    } catch (e) {
      return { success: false, error: e.message, packs: [] };
    }
  });

  // Install a curated pack by id (from skill-catalog.js) into THIS instance.
  // Falls through to the standard installSkill pipeline (clone → detect →
  // manifest → mcp-servers.json → plugin-slots.json → UI-visible).
  ipcMain.handle(
    "skill-pack-install",
    _guard("skill-pack-install", async (event, params) => {
      const { SKILL_PACKS } = require("../mcp/skill-catalog");
      const pack = (SKILL_PACKS || []).find((p) => p.id === (params || {}).packId);
      if (!pack) return { success: false, error: `Unknown pack: ${(params || {}).packId}` };
      const electron = require("electron");
      const dataRoot = electron.app.getPath("userData");
      const result = skillInstaller.installSkill({
        instance: dataRoot, // absolute path → _instanceDir treats it as dataRoot directly
        repo: pack.repo,
        ref: pack.ref,
        "skills-dir": pack.skillsDir,
        name: pack.id,
        displayName: pack.name,
        description: pack.desc,
        icon: pack.icon,
        verified: pack.official === true,
      });
      if (!result.success) return result;
      const connectFailure = await _connectInstalled(result);
      if (connectFailure) return connectFailure;
      if (global.pluginSlotManager?.syncWithMCPManager) global.pluginSlotManager.syncWithMCPManager();
      return { success: true, ...result, runtime: "connected" };
    }),
  );

  ipcMain.handle(
    "skill-install",
    _guard("skill-install", async (event, params) => {
      const result = skillInstaller.installSkill(params || {});
      if (!result.success) return result;
      const connectFailure = await _connectInstalled(result);
      if (connectFailure) return connectFailure;
      if (global.pluginSlotManager?.syncWithMCPManager) global.pluginSlotManager.syncWithMCPManager();
      return { success: true, ...result, runtime: "connected" };
    }),
  );

  ipcMain.handle(
    "skill-remove",
    _guard("skill-remove", async (event, params) => {
      return { success: true, ...skillInstaller.removeSkill(params.instance, params.name) };
    }),
  );

  ipcMain.handle(
    "skill-status",
    _guard("skill-status", async (event, params) => {
      return { success: true, skills: skillInstaller.status(params.instance, true) };
    }),
  );

  ipcMain.handle(
    "skill-doctor",
    _guard("skill-doctor", async (event, params) => {
      return skillInstaller.doctor(params.instance);
    }),
  );

  ipcMain.handle(
    "skill-fix",
    _guard("skill-fix", async (event, params) => {
      return { success: true, ...skillInstaller.fixInstall(params.instance, params.name) };
    }),
  );

  ipcMain.handle(
    "skill-seed-starter",
    _guard("skill-seed-starter", async (event, params) => {
      return skillInstaller.seedStarterPack(params.instance);
    }),
  );
}

module.exports = { register };
