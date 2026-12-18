/**
 * YOY FileManager Service
 * Infrastructure Layer — always-on, owns ALL file operations for the agent team.
 *
 * Architecture:
 *  - Rule engine handles 80% of ops (no LLM, sub-100ms)
 *  - ToolLoopAgent brain handles ambiguous cases (20%)
 *  - Persistent state compounds user's naming/path conventions over time
 *
 * Exposed as SDK tools: file_save, file_find, file_list_recent
 *
 * v2 — Unified file tracking + fuzzy directory resolver:
 *  - ALL file writes (save_file direct AND file_save_smart) flow through FileManager
 *  - track() indexes any externally-saved file so the index stays complete
 *  - resolveActualDir() scans the real filesystem for fuzzy matches before creating
 *    new directories — prevents "Market A" and "A market" duplicate folders
 *  - directoryAliases persist learned mappings across sessions
 */

const fs = require("fs");
const path = require("path");
const os = require("os");
const logger = require('../logger.js');
const { PATHS, getPath } = require("../paths");
const { writeFileAtomicSync } = require("../util/atomic-write");

// ── Defaults ──────────────────────────────────────────────────────────────────

// FileManager type → paths.js PATHS key.
// Single source of truth lives in src/runtime/paths.js.
// To change where a type saves, update paths.js — not this file.
const TYPE_TO_PATHS_KEY = {
  reports: "userWorks", // workspace/output/<month>/
  research: "userWorks", // workspace/output/<month>/
  code: "inboxData", // workspace/inbox/data/
  images: "media", // workspace/output/<month>/
  downloads: "media", // workspace/output/<month>/
  work: "userWorks", // workspace/output/<month>/
  notes: "inboxNotes", // workspace/inbox/notes/
  data: "inboxData", // workspace/inbox/data/
};

// Legacy fallback (used only when dataDir is not yet set — should not happen in production)
const DEFAULT_STATE = {
  version: 2,
  knownDirectories: {
    reports: "~/Documents/Reports/",
    research: "~/Documents/Research/",
    code: "~/Documents/Code/",
    images: "~/Pictures/YOY/",
    downloads: "~/Downloads/",
    work: "~/Documents/Work/",
    notes: "~/Documents/Notes/",
    data: "~/Documents/Data/",
  },
  namingConventions: {
    reports: "{date}-{slug}.md",
    research: "{date}-research-{slug}.md",
    images: "yoy-{timestamp}-{slug}.png",
    notes: "{date}-{slug}.md",
    code: "{slug}.js",
    data: "{date}-{slug}.json",
  },
  fileIndex: {}, // path → { type, name, savedAt, intent, sizeBytes }
  directoryAliases: {}, // normalizedKey → canonicalPath (persisted fuzzy matches)
  preferences: {
    conflictStrategy: "version", // "version" | "overwrite" | "skip"
    dateFormat: "YYYY-MM-DD",
    learnedPatterns: [],
  },
  stats: { totalSaves: 0, totalReads: 0, lastOp: null },
};

// ── Type detection — maps content/intent keywords to file types ───────────────

const TYPE_KEYWORDS = {
  reports: /report|summary|analysis|brief|overview|findings/i,
  research: /research|study|investigate|survey|deep.?dive/i,
  images: /image|photo|picture|screenshot|diagram|chart/i,
  code: /code|script|function|module|component|\.js|\.py|\.ts/i,
  notes: /note|idea|thought|draft|memo|reminder/i,
  data: /data|json|csv|export|dump|log/i,
  work: /work|project|client|proposal|invoice|contract/i,
};

// ── FileManager class ─────────────────────────────────────────────────────────

class FileManager {
  constructor() {
    this._stateFile = null;
    this._state = null;
    this._ready = false;
  }

  // ── Init ──────────────────────────────────────────────────────────────────

  init(dataDir) {
    this._dataDir = dataDir;
    this._stateFile = getPath("fileManager", dataDir);
    this._state = this._load();
    // Redirect any outside-DATA_DIR defaults to sovereign DATA_DIR equivalents.
    // Also migrates legacy ~/Documents/* paths from old state files.
    this._enforceDataDirPaths();
    this._ready = true;
    // Seed alias map from real filesystem on first boot or version upgrade
    this._seedAliasesFromFilesystem();
    logger.debug(
      `[FileManager] ✅ Ready — ${Object.keys(this._state.fileIndex).length} files indexed, ${Object.keys(this._state.directoryAliases).length} dir aliases`,
    );
  }

  // ── DATA_DIR sovereignty ───────────────────────────────────────────────────
  // Ensures all default knownDirectories resolve to inside DATA_DIR.
  // Called after loading saved state so legacy ~/Documents/* paths are migrated.
  _enforceDataDirPaths() {
    if (!this._dataDir) return;
    const dirs = this._state.knownDirectories;
    for (const [type, pathsKey] of Object.entries(TYPE_TO_PATHS_KEY)) {
      const current = dirs[type] || "";
      const expanded = current.startsWith("~/") ? path.join(os.homedir(), current.slice(2)) : current;
      // If the current path is outside DATA_DIR → redirect to the canonical path from paths.js
      if (!this._isInsideDataDir(expanded)) {
        dirs[type] = getPath(pathsKey, this._dataDir); // single source of truth
      }
    }
  }

  /**
   * True when `p` lives inside DATA_DIR. Uses path.relative (case-insensitive on
   * win32) instead of a raw startsWith, so "c:\users\..." does not count as
   * outside "C:\Users\..." and "C:\x\YOY-old" is not treated as inside "C:\x\YOY".
   */
  _isInsideDataDir(p) {
    if (!this._dataDir || !p) return true;
    const rel = path.relative(this._dataDir, p);
    return rel === "" || (!rel.startsWith("..") && !path.isAbsolute(rel));
  }

  _load() {
    try {
      if (fs.existsSync(this._stateFile)) {
        const raw = JSON.parse(fs.readFileSync(this._stateFile, "utf8"));
        return {
          ...DEFAULT_STATE,
          ...raw,
          knownDirectories: { ...DEFAULT_STATE.knownDirectories, ...(raw.knownDirectories || {}) },
          namingConventions: { ...DEFAULT_STATE.namingConventions, ...(raw.namingConventions || {}) },
          preferences: { ...DEFAULT_STATE.preferences, ...(raw.preferences || {}) },
          directoryAliases: { ...(DEFAULT_STATE.directoryAliases || {}), ...(raw.directoryAliases || {}) },
          fileIndex: raw.fileIndex || {},
          stats: raw.stats || DEFAULT_STATE.stats,
        };
      }
    } catch (e) {
      logger.debug("[FileManager] State load error (using defaults):", e.message);
    }
    return JSON.parse(JSON.stringify(DEFAULT_STATE));
  }

  _save() {
    try {
      require("../util/atomic-write").writeJsonAtomicSync(this._stateFile, this._state);
    } catch (e) {
      logger.debug("[FileManager] State save error:", e.message);
    }
  }

  _guard() {
    if (!this._ready) throw new Error("FileManager not initialized — call init(dataDir) first");
  }

  // ── Core: SAVE ────────────────────────────────────────────────────────────

  /**
   * Save content to the right place with correct naming.
   * @param {string} content    — content to save
   * @param {string} intent     — what this is ("marble SEO report", "research on X")
   * @param {string} [type]     — explicit type hint
   * @returns {{ path, name, success }}
   */
  async save(content, intent, type) {
    this._guard();

    const resolvedType = type || this._inferType(intent, content);
    const rawDir = this._resolveDir(resolvedType);
    const dir = this._expandPath(rawDir);
    const name = this._generateName(resolvedType, intent);

    // Fuzzy-resolve the directory BEFORE creating it
    let canonicalDir = await this.resolveActualDir(dir);

    // ── Sovereignty gate ──────────────────────────────────────────────────
    // If the resolved path falls outside DATA_DIR, redirect to the DATA_DIR
    // equivalent. This fires when: (a) user manually set a dir outside dataDir,
    // (b) legacy state not yet migrated, (c) resolveActualDir returned a
    // filesystem match outside DATA_DIR via fuzzy alias seeding.
    if (this._dataDir && !this._isInsideDataDir(canonicalDir)) {
      // Use paths.js as source of truth — same key used everywhere in YOY
      const pathsKey = TYPE_TO_PATHS_KEY[resolvedType] || "projects";
      canonicalDir = getPath(pathsKey, this._dataDir);
      logger.debug(`[FileManager] ⚠️  Redirected outside-DATA_DIR path → ${canonicalDir}`);
    }

    const fullPath = path.join(canonicalDir, name);
    // "skip" means: never touch the existing file. _resolveConflict returns the
    // same path for "skip", which made it behave exactly like "overwrite" and
    // silently destroyed the previous version.
    if (this._state.preferences.conflictStrategy === "skip" && fs.existsSync(fullPath)) {
      logger.debug(`[FileManager] Skip (file exists, left untouched): ${fullPath}`);
      return { path: fullPath, name: path.basename(fullPath), success: true, skipped: true };
    }
    const finalPath = this._resolveConflict(fullPath);

    // [19:01 debt beat] owner owns mkdir + unique temp + rename; handing it a shared
    // `<final>.tmp` and renaming that by hand re-created the writer collision.
    writeFileAtomicSync(finalPath, content);

    this._indexFile(finalPath, resolvedType, intent, content);
    logger.debug(`[FileManager] 💾 Saved: ${finalPath} (${resolvedType})`);
    return { path: finalPath, name: path.basename(finalPath), success: true };
  }

  // ── Core: TRACK ───────────────────────────────────────────────────────────

  /**
   * Index a file that was written OUTSIDE FileManager (e.g. via save_file direct).
   * Keeps the index complete regardless of which code path the AI used.
   * Also registers the file's directory as a known alias so future saves
   * don't create a duplicate folder.
   *
   * @param {string} fullPath   — absolute path of the saved file
   * @param {string} [intent]   — what this file is (e.g. tool name or user phrase)
   * @param {string} [type]     — optional type hint
   */
  track(fullPath, intent = "", type = "") {
    if (!this._ready || !fullPath) return;
    try {
      const resolvedType = type || this._inferType(intent, "");
      this._indexFile(fullPath, resolvedType, intent, null);

      // Register the directory so future saves find it via fuzzy match
      const dir = path.dirname(fullPath);
      const dirName = path.basename(dir);
      const key = this._normalizeDir(dirName);
      if (key && !this._state.directoryAliases[key]) {
        this._state.directoryAliases[key] = dir;
        this._save();
        logger.debug(`[FileManager] 📁 Registered dir alias: "${dirName}" → ${dir}`);
      }
    } catch (e) {
      logger.debug("[FileManager] track() error (non-fatal):", e.message);
    }
  }

  // ── Core: FIND ────────────────────────────────────────────────────────────

  find(description, type) {
    this._guard();
    const index = this._state.fileIndex;
    const lowerDesc = (description || "").toLowerCase();

    const matches = Object.entries(index)
      .filter(([filePath, meta]) => {
        if (type && meta.type !== type) return false;
        if (!description) return true;
        return (
          meta.name.toLowerCase().includes(lowerDesc) ||
          (meta.intent || "").toLowerCase().includes(lowerDesc) ||
          filePath.toLowerCase().includes(lowerDesc)
        );
      })
      .sort((a, b) => (b[1].savedAt || 0) - (a[1].savedAt || 0))
      .slice(0, 10)
      .map(([filePath, meta]) => ({
        path: filePath,
        name: meta.name,
        type: meta.type,
        savedAt: meta.savedAt ? new Date(meta.savedAt).toISOString() : null,
        intent: meta.intent,
      }));

    return { matches };
  }

  listRecent(type, limit = 10) {
    this._guard();
    return Object.entries(this._state.fileIndex)
      .filter(([, meta]) => !type || meta.type === type)
      .sort((a, b) => (b[1].savedAt || 0) - (a[1].savedAt || 0))
      .slice(0, limit)
      .map(([filePath, meta]) => ({
        path: filePath,
        name: meta.name,
        type: meta.type,
        savedAt: meta.savedAt ? new Date(meta.savedAt).toISOString() : null,
      }));
  }

  // ── Fuzzy Directory Resolver ──────────────────────────────────────────────

  /**
   * THE KEY FIX — Before creating a directory, check if an equivalent one
   * already exists on the real filesystem using fuzzy normalization.
   *
   * Prevents "Market A" + "A Market" + "market-a" duplicate folders.
   *
   * Resolution order:
   *  1. Exact path exists on disk → use it as-is
   *  2. Check directoryAliases map (previously learned) → redirect
   *  3. Scan parent directory on real filesystem for fuzzy match
   *  4. No match found → use proposed path (create new dir), register alias
   *
   * @param {string} proposedPath  — absolute path that would be used/created
   * @returns {string}             — canonical absolute path to use
   */
  async resolveActualDir(proposedPath) {
    const expanded = this._expandPath(proposedPath);

    // 1. Already exists exactly → no action needed
    if (fs.existsSync(expanded)) return expanded;

    const parent = path.dirname(expanded);
    const proposedSub = path.basename(expanded);
    const normKey = this._normalizeDir(proposedSub);

    // 2. Check alias memory first (fastest path)
    if (this._state.directoryAliases[normKey]) {
      const cached = this._state.directoryAliases[normKey];
      if (fs.existsSync(cached)) {
        logger.debug(`[FileManager] 🔀 Alias redirect: "${proposedSub}" → "${path.basename(cached)}"`);
        return cached;
      }
      // Stale alias — delete it and fall through
      delete this._state.directoryAliases[normKey];
    }

    // 3. Scan real filesystem — check all subdirs in parent for fuzzy match
    if (fs.existsSync(parent)) {
      try {
        const entries = fs.readdirSync(parent, { withFileTypes: true });
        const subdirs = entries.filter((e) => e.isDirectory()).map((e) => e.name);

        let bestMatch = null;
        let bestScore = 0;

        for (const subdir of subdirs) {
          const score = this._jaccardSim(normKey, this._normalizeDir(subdir));
          if (score > bestScore) {
            bestScore = score;
            bestMatch = subdir;
          }
        }

        // [2026-09-16 fix] Fuzzy redirect hijacked novel subfolders:
        // "qa" scored 0.75 vs "cases" (Jaccard over 2-letter token sets is
        // noise) and got silently redirected + cached forever. Now:
        //  - strict threshold 0.85 (near-identical names only)
        //  - short names (<4 chars) require an EXACT normalized match —
        //    2-3 char tokens cannot produce a meaningful fuzzy score
        //  - never persist an alias for a subfolder that the caller just
        //    invented (only cache when the match is near-certain)
        const _shortExact = normKey.length < 4 && normKey === this._normalizeDir(bestMatch);
        if ((bestScore >= 0.85 || _shortExact) && bestMatch) {
          // Strong match — same directory, different name/case/order
          const canonical = path.join(parent, bestMatch);
          this._state.directoryAliases[normKey] = canonical;
          this._save();
          logger.debug(
            `[FileManager] 🔀 Fuzzy match (${Math.round(bestScore * 100)}%): "${proposedSub}" → "${bestMatch}"`,
          );
          return canonical;
        }

        if (bestScore >= 0.5 && bestScore < 0.7 && bestMatch) {
          // Partial match — log but don't redirect (could be different project)
          logger.debug(
            `[FileManager] ⚠️  Partial dir match (${Math.round(bestScore * 100)}%): "${proposedSub}" vs "${bestMatch}" — creating new`,
          );
        }
      } catch (e) {
        logger.debug("[FileManager] Dir scan error (non-fatal):", e.message);
      }
    }

    // 4. No match — register proposed name as canonical so future saves find it
    this._state.directoryAliases[normKey] = expanded;
    this._save();
    return expanded;
  }

  // ── Alias Management ─────────────────────────────────────────────────────

  /**
   * Teach FileManager that two directory names are the same place.
   * Called when the user manually corrects a mis-filed save.
   * @param {string} alias      — the wrong name (e.g. "A Market")
   * @param {string} canonical  — the right path (e.g. "~/Documents/Market A/")
   */
  learnAlias(alias, canonical) {
    this._guard();
    const key = this._normalizeDir(alias);
    this._state.directoryAliases[key] = this._expandPath(canonical);
    this._save();
    logger.debug(`[FileManager] 🧠 Alias learned: "${alias}" → ${canonical}`);
  }

  learn(correction) {
    this._guard();
    this._state.preferences.learnedPatterns.push({ ...correction, learnedAt: Date.now() });
    this._save();
  }

  setDirectory(type, dirPath) {
    this._guard();
    this._state.knownDirectories[type] = dirPath;
    this._save();
  }

  // ── Rule engine internals ─────────────────────────────────────────────────

  _inferType(intent, content) {
    const text = `${intent || ""} ${(content || "").slice(0, 200)}`;
    for (const [type, pattern] of Object.entries(TYPE_KEYWORDS)) {
      if (pattern.test(text)) return type;
    }
    const learned = this._state.preferences.learnedPatterns || [];
    for (const p of learned) {
      if (p.keyword && text.toLowerCase().includes(p.keyword.toLowerCase())) return p.type;
    }
    return "notes";
  }

  _resolveDir(type) {
    return this._state.knownDirectories[type] || this._state.knownDirectories.notes || "~/Documents/";
  }

  _generateName(type, intent) {
    const convention = this._state.namingConventions[type] || "{date}-{slug}.md";
    const date = new Date().toLocaleDateString("en-CA"); // [RUNTIM-08] local date (was UTC)
    const ts = Date.now();
    const slug = this._slugify(intent || "file");
    return convention.replace("{date}", date).replace("{timestamp}", ts).replace("{slug}", slug);
  }

  _slugify(text) {
    return text
      .toLowerCase()
      .replace(/[^a-z0-9\s-]/g, "")
      .trim()
      .replace(/\s+/g, "-")
      .slice(0, 40)
      .replace(/-+$/, "");
  }

  _expandPath(p) {
    if (!p) return p;
    if (p.startsWith("~/")) return path.join(os.homedir(), p.slice(2));
    return p;
  }

  _resolveConflict(filePath) {
    const strategy = this._state.preferences.conflictStrategy;
    if (!fs.existsSync(filePath)) return filePath;
    if (strategy === "overwrite") return filePath;
    if (strategy === "skip") return filePath;
    const ext = path.extname(filePath);
    const base = filePath.slice(0, -ext.length);
    for (let v = 2; v <= 99; v++) {
      const candidate = `${base}-v${v}${ext}`;
      if (!fs.existsSync(candidate)) return candidate;
    }
    return filePath;
  }

  _indexFile(fullPath, type, intent, content) {
    this._state.fileIndex[fullPath] = {
      type: type || "notes",
      name: path.basename(fullPath),
      savedAt: Date.now(),
      intent: intent || "",
      sizeBytes: content ? Buffer.byteLength(content, "utf8") : null,
    };
    this._state.stats.totalSaves++;
    this._state.stats.lastOp = Date.now();
    this._save();
  }

  // ── Fuzzy matching helpers ────────────────────────────────────────────────

  /**
   * Normalize a directory name for fuzzy comparison.
   * "Market A", "A market", "market-a", "MARKET_A" → all become "a market"
   */
  _normalizeDir(s) {
    if (!s) return "";
    return s
      .toLowerCase()
      .replace(/[-_/\\.]/g, " ") // separators → space
      .replace(/[^a-z0-9 ]/g, "") // strip special chars
      .trim()
      .split(/\s+/)
      .sort() // sort words → order-independent
      .join(" ");
  }

  /**
   * Jaccard similarity between two normalized strings (word sets).
   * 1.0 = identical | 0.0 = no overlap
   * Used to detect "Marketing Materials" ≈ "Marketing" (0.5)
   * vs "Market A" ≈ "A Market" (1.0)
   */
  _jaccardSim(a, b) {
    if (!a || !b) return 0;
    const setA = new Set(a.split(" ").filter(Boolean));
    const setB = new Set(b.split(" ").filter(Boolean));
    if (!setA.size || !setB.size) return 0;
    const intersection = [...setA].filter((w) => setB.has(w)).length;
    const union = new Set([...setA, ...setB]).size;
    return intersection / union;
  }

  /**
   * Scan key filesystem locations on init to seed the alias map.
   * Runs once on init — builds awareness of pre-existing folders
   * even if they were never touched by FileManager.
   * Only scans 1 level deep in ~/Documents/ — fast and safe.
   */
  _seedAliasesFromFilesystem() {
    const SCAN_ROOTS = [
      path.join(os.homedir(), "Documents"),
      path.join(os.homedir(), "Downloads"),
      path.join(os.homedir(), "Desktop"),
    ];
    let seeded = 0;
    for (const root of SCAN_ROOTS) {
      if (!fs.existsSync(root)) continue;
      try {
        const entries = fs.readdirSync(root, { withFileTypes: true });
        for (const e of entries) {
          if (!e.isDirectory()) continue;
          const key = this._normalizeDir(e.name);
          const fullPath = path.join(root, e.name);
          if (key && !this._state.directoryAliases[key]) {
            this._state.directoryAliases[key] = fullPath;
            seeded++;
          }
        }
      } catch(_){if(global.YOY_DEBUG)console.warn('[catch]',_?.message?_.message:String(_).slice(0,80))}
    }
    if (seeded > 0) {
      this._save();
      logger.debug(`[FileManager] 📁 Seeded ${seeded} directory aliases from filesystem`);
    }
  }

  // ── Status ────────────────────────────────────────────────────────────────

  status() {
    return {
      ready: this._ready,
      filesIndexed: Object.keys(this._state?.fileIndex || {}).length,
      dirAliases: Object.keys(this._state?.directoryAliases || {}).length,
      totalSaves: this._state?.stats?.totalSaves || 0,
      knownTypes: Object.keys(this._state?.knownDirectories || {}),
    };
  }
}

// ── Singleton export ──────────────────────────────────────────────────────────
const fileManager = new FileManager();
module.exports = { FileManager };
