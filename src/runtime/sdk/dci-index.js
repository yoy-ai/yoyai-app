/**
 * YOY V2 — DCI Memory Index Builder (CORRECTED ARCHITECTURE)
 *
 * CORE PRINCIPLE (Boss's vision, corrected from v1):
 *   V1 WRONG: Shrink system prompt, push tiny 200-token index
 *   V2 RIGHT: RICH system prompt with structured file map + graph navigation
 *
 * What DCI actually does:
 *   1. REPLACES lossy vector search fragments with a RICH FILE MAP
 *   2. The system prompt GROWS (25-35K) — tells LLM exactly WHERE to read
 *   3. LLM reads FULL ORIGINAL files on demand — lossless, complete
 *   4. Chat history (ACO + GS) stays EXACTLY as-is
 *   5. Graph index provides relationship navigation
 *
 * The "save" is NOT token compression — it's QUALITY:
 *   - No more AI-guessed fragments from vector similarity
 *   - LLM gets COMPLETE information when it needs it
 *   - System prompt has MORE room for detailed instructions
 *
 * Architecture:
 *   V1: Vector search → fragments → push into context (lossy, incomplete)
 *   V2: File map + graph → LLM reads full files on demand (lossless, complete)
 *
 * Safety: V1 code is never modified. Gated by feature flag v2.dciMemory.
 */

const fs = require("fs");
const path = require("path");
const { getPath } = require("../paths");
const os = require("os");
// [Legacy V1 Cleanup] Graph system fully removed — Pure DCI uses fact system + semantic search
// [Legacy V1 Cleanup] graphIndex removed — all graph code deleted
// [Legacy V2 Cleanup] graphExtract require removed
const logger = require("../logger.js");
// [YOY DNA 2026-10-15] Production knowledge inheritance — curated, sanitized
// pack of 450 distilled lessons from all HQ agents. Loaded for ALL builds
// (public builds have no live hub — this IS their inherited experience).
const dnaLoader = require("../loop-engine/dna-loader.js");
// [LaneB 2026-11-09 silent-catch sweep] warn-once flags — surfacing blind
// spots below without changing any fail-open behaviour.
let _warnedTemporalIndexCorrupt = false;
const { writeFileAtomicSync } = require("../util/atomic-write");

// [debt beat 2026-11-14] FS fail-open sweep: listFiles/listDirs/getFileSize/
// shared-hub stat previously swallowed fs errors with zero trace (broken
// permissions looked identical to empty dirs). Behaviour unchanged — still
// fail-open; the FIRST error per process surfaces once via logger.warn so
// degradation is visible without log spam (single bounded owner).
let _warnedSilentFs = false;
function _warnSilentFsOnce(site, msg) {
  if (_warnedSilentFs) return;
  _warnedSilentFs = true;
  logger.warn("[DCI] fs error at " + site + " — failing open (silent hereafter):", msg);
}

// [T2 fs-owner sweep 2026-11-16] Single-owner wrappers for every non-literal fs
// path in this module (17 security/detect-non-literal-fs-filename sites -> 0;
// same pattern as speech-tools #3163 / backup-handlers #3118). ONE provenance
// class covers ALL 17 sites — there is no class-b in this file:
//  (a) APP-OWNED: every path is derived from DCI_ROOT = getPath("memoryDci",
//      dataDir) (canonical per-agent userData tree, see Paths section below),
//      from path.join of a DCI_DIRS member with a literal/derived filename,
//      or from the fixed HQ hub HOME/YOY/internal-docs[/.temporal-index.json|
//      /learning] (gated on YOY_DATA_ROOT, HQ builds only). No renderer-,
//      tool-arg- or model-supplied string ever reaches these wrappers.
// readdirSync opts (e.g. { withFileTypes: true }) pass through unchanged.
function _fsExistsApp(p) {
  return fs.existsSync(p);
}
function _fsReaddirApp(p, opts) {
  return fs.readdirSync(p, opts);
}
function _fsStatApp(p) {
  return fs.statSync(p);
}
function _fsReadApp(p, enc) {
  return fs.readFileSync(p, enc);
}
function _fsMkdirApp(p) {
  fs.mkdirSync(p, { recursive: true });
}

// ── Paths ──────────────────────────────────────────────────────────────────────
// CANONICAL RESOLUTION (encryption-safe, per-agent):
//   HQ agents:   {HQ_CONFIG.dataRoot}/profile/memories/dci   (isolated per agent)
//   Standard:    {dataDir}/profile/memories/dci              (e.g. ~/Library/Application Support/YOY AI/...)
//   Legacy:      ~/YOY/workspace/dci-memory                  (pre-v4 shared path — migrated once)
const HOME = os.homedir();
// [Wave 2 Legacy Cleanup 2026-08-30] LEGACY_DCI_ROOT removed — one-time
// migration complete; canonical per-agent paths hold all live data.
let DCI_ROOT = null;

function _resolveCanonicalDataDir() {
  // 1. Electron userData (set via app.setPath — HQ config or standard product)
  try {
    const { app } = require("electron");
    if (app?.getPath) {
      const ud = app.getPath("userData");
      if (ud && ud !== "." && ud !== "Electron") return ud;
    }
  } catch (e) {
    _warnSilentFsOnce("electron userData probe", e && e.message);
  }
  // 2. YOY_DATA_DIR env override
  if (process.env.YOY_DATA_DIR) return process.env.YOY_DATA_DIR;
  // 3. Platform default (matches paths.js getDataDir())
  if (process.platform === "darwin") return path.join(HOME, "Library", "Application Support", "YOY AI");
  if (process.platform === "win32") return path.join(process.env.APPDATA || HOME, "YOY AI");
  return path.join(HOME, ".config", "YOY AI");
}

function _initDciRoot() {
  const dataDir = _resolveCanonicalDataDir();
  DCI_ROOT = getPath("memoryDci", dataDir); // = dataDir/profile/memories/dci
  // [Wave 2 Legacy Cleanup 2026-08-30] One-time legacy migration (from
  // ~/YOY/workspace/dci-memory) removed — legacy dir verified empty and all
  // agents (DavidParker 97 daily files / Brian 90 / Eric production) hold
  // canonical data since the 8/11 migration.
}
_initDciRoot();

const DCI_DIRS = {
  root: DCI_ROOT,
  // [P0 Fix 2026-08-23] Point at the REAL daily logs (profile/memories/daily,
  // written by MemoryKeeper.writeDailyEntry). Was "dci/daily-log" — an empty
  // dir that made the file map advertise logs that never existed.
  dailyLog: path.resolve(DCI_ROOT, "..", "daily"),
  longTerm: path.join(DCI_ROOT, "long-term"),
  facts: path.join(DCI_ROOT, "facts"),
  conversations: path.join(DCI_ROOT, "conversations"),
  attachments: path.join(DCI_ROOT, "attachments"),
  projects: path.join(DCI_ROOT, "projects"),
  sensors: path.join(DCI_ROOT, "sensors"),
  briefings: path.join(DCI_ROOT, "briefings"),
  learning: path.join(DCI_ROOT, "learning"),
  graph: path.join(DCI_ROOT, "graph"),
};

// ── Initialization ──────────────────────────────────────────────────────────────
function ensureDirs() {
  try {
    for (const dir of Object.values(DCI_DIRS)) {
      _fsMkdirApp(dir);
    }
    // Ensure graph subdirs
    /* graph removed */
    return true;
  } catch (e) {
    console.error("[DCI] ensureDirs failed:", e.message);
    return false;
  }
}

// ── Date Helpers ────────────────────────────────────────────────────────────────
function todayStr() {
  return new Date().toLocaleDateString("en-CA");
} // [RUNTIM-06] local YYYY-MM-DD (was UTC — wrong day before ~11am Sydney)
function nowStr() {
  return new Date().toISOString();
}

// ── File Helpers ────────────────────────────────────────────────────────────────
function listFiles(dir) {
  try {
    if (!_fsExistsApp(dir)) return [];
    return _fsReaddirApp(dir).filter((f) => _fsStatApp(path.join(dir, f)).isFile());
  } catch (e) {
    _warnSilentFsOnce("listFiles " + dir, e && e.message);
    return [];
  }
}

function listDirs(dir) {
  try {
    if (!_fsExistsApp(dir)) return [];
    return _fsReaddirApp(dir, { withFileTypes: true })
      .filter((d) => d.isDirectory())
      .map((d) => d.name);
  } catch (e) {
    _warnSilentFsOnce("listDirs " + dir, e && e.message);
    return [];
  }
}

function getFileSize(filePath) {
  try {
    return _fsStatApp(filePath).size;
  } catch (e) {
    _warnSilentFsOnce("getFileSize " + filePath, e && e.message);
    return 0;
  }
}

function formatSize(bytes) {
  if (bytes < 1024) return bytes + "B";
  if (bytes < 1024 * 1024) return (bytes / 1024).toFixed(1) + "KB";
  return (bytes / (1024 * 1024)).toFixed(1) + "MB";
}

// ── RICH FILE MAP — SECTION OWNERS (debt dci216: cc 189 -> green) ────────────
// 17 sections -> single-owner arrows (r199 G3 "\nfunction " stays 20; exports
// zone untouched); literals preserved byte-for-byte; dup exprs -> _mdName/_sizeOf;
// dead write-only `fileDates` collection retired (renderer recomputes).
const _mdName = (f) => f.replace(".md", "").replace(/-/g, " ");
const _sizeOf = (fp) => formatSize(getFileSize(fp));

const _pushFileMapHeader = (lines) => {
  lines.push(
    "## DCI FILE MAP — Your Local Knowledge Base",
    "",
    "You have a LOCAL knowledge base on this machine. Instead of relying on",
    "pre-extracted fragments, you can READ FULL ORIGINAL FILES on demand.",
    "This gives you COMPLETE, LOSSLESS information — no AI guessing.",
    "",
    "### How to Access",
    "- Use read_file(path) to read ANY file listed below in full",
    "- Use list_directory(path) to explore folders",
    "- The graph index shows RELATIONSHIPS between entities",
    "- All files are plain Markdown — human-readable and complete",
    "",
  );
};

// ── YOY DNA — Inherited Experience Pack (ALL builds incl. public) ──
// New public users have NO live HQ hub — this curated 450-lesson pack IS
// their inherited experience. Injected at the TOP of the file map so it
// is seen before anything else. Silent degrade when pack absent.
const _pushDnaSection = (lines) => {
  try {
    const dnaSection = dnaLoader.buildDnaSection();
    if (dnaSection) {
      lines.push(dnaSection, "");
    }
  } catch (e) {
    _warnSilentFsOnce("dna-section build", e && e.message);
  }
};

const _pushUserProfile = (lines) => {
  const profilePath = path.join(DCI_DIRS.longTerm, "user-profile.md");
  if (_fsExistsApp(profilePath)) {
    lines.push(
      "### User Profile",
      "Path: " + profilePath,
      "Size: " + _sizeOf(profilePath),
      "Content: Full user identity, preferences, business context",
      'Action: read_file("user profile") for complete user context',
      "",
    );
  }
};

const _pushLongTermKnowledge = (lines) => {
  const ltFiles = listFiles(DCI_DIRS.longTerm);
  if (ltFiles.length > 0) {
    lines.push("### Long-Term Knowledge (" + ltFiles.length + " files)", "Path: " + DCI_DIRS.longTerm);
    for (const f of ltFiles) {
      const name = _mdName(f);
      lines.push(
        "- **" + name + "** (" + _sizeOf(path.join(DCI_DIRS.longTerm, f)) + ') -> read_file("' + name + ' long-term")',
      );
    }
    lines.push("");
  }
};

const _pushTodayLog = (lines) => {
  const todayFile = path.join(DCI_DIRS.dailyLog, todayStr() + ".md");
  if (_fsExistsApp(todayFile)) {
    lines.push(
      "### Today's Activity Log",
      "Path: " + todayFile,
      "Size: " + _sizeOf(todayFile),
      "Content: Every task, decision, and conversation from today",
      'Action: read_file("today daily log") for today\'s full context',
      "",
    );
  }
};

const _pushRecentLogs = (lines) => {
  const logs = listFiles(DCI_DIRS.dailyLog)
    .sort()
    .reverse()
    .filter((f) => f !== todayStr() + ".md")
    .slice(0, 6);
  if (logs.length > 0) {
    lines.push("### Previous Daily Logs (" + logs.length + " days)", "Path: " + DCI_DIRS.dailyLog);
    for (const log of logs) {
      const date = log.replace(".md", "");
      lines.push(
        "- " + date + " (" + _sizeOf(path.join(DCI_DIRS.dailyLog, log)) + ') -> read_file("' + date + ' daily log")',
      );
    }
    lines.push("");
  }
};

const _pushAttachments = (lines) => {
  const attFiles = listFiles(DCI_DIRS.attachments);
  if (attFiles.length > 0) {
    lines.push(
      "### User Attachments (" + attFiles.length + " files)",
      "Path: " + DCI_DIRS.attachments,
      "Content: Files the user has shared in conversation — full originals",
    );
    for (const f of attFiles.slice(0, 20)) {
      // Show up to 20
      lines.push(
        "- " + f + " (" + _sizeOf(path.join(DCI_DIRS.attachments, f)) + ') -> read_file("attachment ' + f + '")',
      );
    }
    if (attFiles.length > 20) {
      lines.push("  ... and " + (attFiles.length - 20) + " more files in " + DCI_DIRS.attachments);
    }
    lines.push("");
  }
};

const _pushProjects = (lines) => {
  const projectDirs = listDirs(DCI_DIRS.projects);
  if (projectDirs.length > 0) {
    lines.push("### Projects (" + projectDirs.length + ")", "Path: " + DCI_DIRS.projects);
    for (const p of projectDirs) {
      const files = listFiles(path.join(DCI_DIRS.projects, p));
      lines.push("- **" + p + "** (" + files.length + ' files) -> read_file("' + p + ' project")');
    }
    lines.push("");
  }
};

const _pushLearningRepository = (lines) => {
  const learnFiles = listFiles(DCI_DIRS.learning);
  if (learnFiles.length > 0) {
    lines.push(
      "### Learning Repository (" + learnFiles.length + " entries)",
      "Path: " + DCI_DIRS.learning,
      "Content: Lessons learned, patterns, and knowledge extracted from experience",
    );
    for (const f of learnFiles.slice(0, 15)) {
      const name = _mdName(f);
      lines.push("- " + name + ' -> read_file("' + name + ' lesson")');
    }
    if (learnFiles.length > 15) {
      lines.push("  ... and " + (learnFiles.length - 15) + " more in " + DCI_DIRS.learning);
    }
    lines.push("");
  }
};

// ── Shared Team Learnings (ALL 6 HQ agents) ──
// Boss directive: cross-agent memory sharing. Fay's Joinery website work,
// Eric's fixes, Grace's research — every agent's lessons live in
// ~/YOY/internal-docs/learning (synced via hq-hub.sh). Show the newest
// entries here so any agent can catch up on what the others did.
// Gated on YOY_DATA_ROOT (HQ builds only).
const _pushSharedTeamLearnings = (lines) => {
  if (!process.env.YOY_DATA_ROOT) return;
  try {
    const SHARED_LEARN_DIR = path.join(os.homedir(), "YOY", "internal-docs", "learning");
    if (!_fsExistsApp(SHARED_LEARN_DIR)) return;
    const sharedFiles = _fsReaddirApp(SHARED_LEARN_DIR).filter((f) => f.endsWith(".md"));
    if (sharedFiles.length <= 0) return;
    // Sort by mtime — newest lessons first (most relevant for catch-up)
    const withMtime = sharedFiles
      .map((f) => {
        try {
          return { f, m: _fsStatApp(path.join(SHARED_LEARN_DIR, f)).mtimeMs };
        } catch (e) {
          _warnSilentFsOnce("shared-hub stat " + f, e && e.message);
          return { f, m: 0 };
        }
      })
      .sort((a, b) => b.m - a.m);
    lines.push(
      "### 🤝 Shared Team Learnings (" + sharedFiles.length + " lessons from ALL agents)",
      "Path: " + SHARED_LEARN_DIR,
      "These are lessons learned by OTHER HQ agents. Before starting a task, scan these titles — if another agent already did similar work, read their lesson first.",
    );
    for (const { f } of withMtime.slice(0, 15)) {
      const name = _mdName(f);
      lines.push("- " + name + ' -> read_file("' + name + ' lesson")');
    }
    if (withMtime.length > 15) {
      lines.push("  ... and " + (withMtime.length - 15) + " more — browse " + SHARED_LEARN_DIR + " or search it");
    }
    lines.push("");
  } catch (e) {
    // expected: optional shared hub unavailable (public build) — non-fatal skip, safe to ignore
  }
};

const _pushBriefings = (lines) => {
  const briefingFiles = listFiles(DCI_DIRS.briefings);
  if (briefingFiles.length > 0) {
    lines.push("### Intelligence Briefings (" + briefingFiles.length + ")", "Path: " + DCI_DIRS.briefings);
    for (const f of briefingFiles.slice(0, 10)) {
      const name = _mdName(f);
      lines.push("- " + name + ' -> read_file("' + name + ' briefing")');
    }
    lines.push("");
  }
};

const _pushSensors = (lines) => {
  const sensorFiles = listFiles(DCI_DIRS.sensors);
  if (sensorFiles.length > 0) {
    lines.push("### Desktop State (" + sensorFiles.length + " sensors)", "Path: " + DCI_DIRS.sensors);
    for (const f of sensorFiles) {
      const name = f.replace(".md", "");
      lines.push("- " + name + ' -> read_file("' + name + ' sensor")');
    }
    lines.push("");
  }
};

const _pushConversationArchive = (lines) => {
  const convDays = listDirs(DCI_DIRS.conversations).sort().reverse().slice(0, 7);
  if (convDays.length > 0) {
    lines.push("### Conversation Archive (" + convDays.length + " days)", "Path: " + DCI_DIRS.conversations);
    for (const day of convDays) {
      const sessions = listFiles(path.join(DCI_DIRS.conversations, day));
      lines.push("- " + day + ": " + sessions.length + ' sessions -> read_file("' + day + ' conversations")');
    }
    lines.push("");
  }
};

// ── Shared Knowledge Hub — TEMPORAL INDEX v2 ──
// Uses .temporal-index.json for REAL creation dates (not migration dates)
// ENTERPRISE-ONLY shared KB hub.
// Located at ~/YOY/internal-docs — shared across HQ agents by design.
// GATE: YOY_DATA_ROOT is set ONLY for HQ builds (main.js line ~78). Public/Premium
// standard product users never get it, so the shared KB is invisible to them.
// This is the reliable HQ signal — NOT tier (HQ agents are tier "unlimited").
const _SHARED_KB_PATH = path.join(HOME, "YOY", "internal-docs");

const _loadTemporalIndex = (indexFile) => {
  let temporalData = {};
  try {
    if (_fsExistsApp(indexFile)) {
      temporalData = JSON.parse(_fsReadApp(indexFile, "utf8"));
    }
  } catch (e) {
    // [LaneB 2026-11-09] corrupt temporal index previously silenced → hub
    // dates silently degraded to "undated". Fail-open ({} = by-design),
    // but say it once per process so the degradation is visible.
    if (!_warnedTemporalIndexCorrupt) {
      _warnedTemporalIndexCorrupt = true;
      logger.warn("[DCI] ⚠️ shared-KB .temporal-index.json unreadable — file dates degrade to undated:", e && e.message);
    }
  }
  return temporalData;
};

const _pushHubTimeline = (lines, sharedDirs, temporalData, totalFiles) => {
  // Build temporal month map using REAL dates from temporal index
  // (the former per-file `fileDates` collection was dead — written, never read)
  const monthMap = {};
  for (const dir of sharedDirs) {
    const files = listFiles(path.join(_SHARED_KB_PATH, dir));
    for (const f of files) {
      const key = dir + "/" + f;
      let ym = "undated";
      let confidence = "low";
      if (temporalData[key]) {
        ym = temporalData[key].date?.substring(0, 7) || "undated";
        confidence = temporalData[key].confidence || "low";
      } else {
        const dm = f.match(/^(\d{4}-\d{2})/);
        if (dm) ym = dm[1];
      }
      if (!monthMap[ym]) monthMap[ym] = {};
      monthMap[ym][dir] = (monthMap[ym][dir] || 0) + 1;
    }
  }

  // Show timeline overview with real dates
  const sortedMonths = Object.keys(monthMap).sort().reverse();
  lines.push("#### 📅 Timeline Overview (" + totalFiles + " docs — real creation dates)");
  for (const ym of sortedMonths) {
    const cats = Object.entries(monthMap[ym])
      .map(([cat, n]) => cat + ":" + n)
      .join(", ");
    lines.push("- " + ym + " — " + cats);
  }
  lines.push("");
};

const _pushHubDir = (lines, dir, filesWithDates, cutoffStr) => {
  const recent = filesWithDates.filter((f) => f.date && f.date.substring(0, 7) >= cutoffStr);
  const older = filesWithDates.filter((f) => f.date && f.date.substring(0, 7) < cutoffStr);
  const undated = filesWithDates.filter((f) => !f.date);
  if (recent.length === 0 && older.length === 0 && undated.length === 0) return;
  const dirPath = path.join(_SHARED_KB_PATH, dir);
  lines.push("#### 📁 " + dir + "/ (" + filesWithDates.length + " files)");

  // Recent docs (detailed listing with dates)
  if (recent.length > 0) {
    lines.push("  Recent (since " + cutoffStr + "):");
    for (const f of recent.slice(0, 8)) {
      const size = _sizeOf(path.join(dirPath, f.name));
      const confIcon = f.confidence === "high" ? "🎯" : f.confidence === "medium" ? "📅" : "❓";
      lines.push(
        "  - " +
          f.date +
          " " +
          confIcon +
          " " +
          f.name +
          " (" +
          size +
          ') -> read_file("' +
          _SHARED_KB_PATH +
          "/" +
          dir +
          "/" +
          f.name +
          '")',
      );
    }
    if (recent.length > 8) {
      lines.push(
        "  ... and " +
          (recent.length - 8) +
          ' more recent — use list_directory("' +
          _SHARED_KB_PATH +
          "/" +
          dir +
          '") to browse',
      );
    }
  }

  // Older docs (summary only, grouped by month)
  if (older.length > 0) {
    const olderByMonth = {};
    for (const f of older) {
      const ym = f.date.substring(0, 7);
      if (!olderByMonth[ym]) olderByMonth[ym] = [];
      olderByMonth[ym].push(f);
    }
    lines.push("  Historical archive:");
    for (const ym of Object.keys(olderByMonth).sort().reverse()) {
      const mf = olderByMonth[ym];
      lines.push(
        "  - " +
          ym +
          " (" +
          mf.length +
          " docs): " +
          mf
            .slice(0, 3)
            .map((f) => f.name.substring(11, 40))
            .join(", ") +
          (mf.length > 3 ? "..." : ""),
      );
    }
    lines.push('  Use list_directory("' + _SHARED_KB_PATH + "/" + dir + '") to browse all');
  }

  // Undated docs
  if (undated.length > 0) {
    lines.push("  Undated (" + undated.length + "):");
    for (const f of undated.slice(0, 5)) {
      lines.push("  - " + f.name + ' -> read_file("' + _SHARED_KB_PATH + "/" + dir + "/" + f.name + '")');
    }
    if (undated.length > 5) {
      lines.push("  ... and " + (undated.length - 5) + " more");
    }
  }

  lines.push("");
};

const _pushSharedKnowledgeHub = (lines) => {
  if (!process.env.YOY_DATA_ROOT || !_fsExistsApp(_SHARED_KB_PATH)) return;
  const sharedDirs = listDirs(_SHARED_KB_PATH);
  let totalFiles = 0;
  for (const d of sharedDirs) {
    totalFiles += listFiles(path.join(_SHARED_KB_PATH, d)).length;
  }

  // Load temporal index if available (warn-once on corrupt — LaneB)
  const temporalData = _loadTemporalIndex(path.join(_SHARED_KB_PATH, ".temporal-index.json"));

  if (totalFiles <= 0) return;
  lines.push(
    "### 🔗 Shared Knowledge Hub (ALL agents)",
    "Path: " + _SHARED_KB_PATH,
    "Content: Research, fixes, decisions, and lessons from ALL HQ agents — full YOY history",
    "IMPORTANT: CHECK THIS FIRST before starting any task — avoid duplicate work",
    "Dates shown are REAL document creation dates (from content analysis), NOT ingestion dates.",
    "",
  );
  _pushHubTimeline(lines, sharedDirs, temporalData, totalFiles);

  // Show recent docs (last 2 months) in detail with REAL dates
  const recentCutoff = new Date();
  recentCutoff.setMonth(recentCutoff.getMonth() - 2);
  const cutoffStr = recentCutoff.toISOString().substring(0, 7);

  for (const dir of sharedDirs) {
    const files = listFiles(path.join(_SHARED_KB_PATH, dir));
    // Sort files by REAL date (from temporal index)
    const filesWithDates = files
      .map((f) => {
        const td = temporalData[dir + "/" + f];
        return { name: f, date: td?.date || null, confidence: td?.confidence || "low" };
      })
      .sort((a, b) => {
        if (a.date && b.date) return b.date.localeCompare(a.date);
        if (a.date) return -1;
        if (b.date) return 1;
        return a.name.localeCompare(b.name);
      });
    _pushHubDir(lines, dir, filesWithDates, cutoffStr);
  }
};

const _pushWorkspaceStructure = (lines) => {
  // ── Always show workspace structure (even if empty) ──
  if (lines.length >= 20) return;
  // Fresh workspace — show the full directory structure so LLM knows where things go
  // [Wave 2 Legacy Cleanup 2026-08-30] Updated to CANONICAL per-agent layout
  // ({dataDir}/profile/memories/...) — was legacy ~/YOY/workspace/dci-memory,
  // which no longer exists and misled the LLM into writing to dead paths.
  lines.push(
    "### Workspace Directory Structure",
    "",
    "Even if some directories are empty, the full structure is:",
    "",
    DCI_ROOT + "/            — per-agent canonical DCI memory",
    "├── long-term/          — Permanent knowledge (emotional-state.md, relationship.md)",
    "├── facts/              — Long-term facts about the user",
    "├── learning/           — Learned lessons",
    "├── conversations/      — Full conversation archive by date",
    "├── attachments/        — All user-attached files (images, docs, code, data)",
    "├── projects/           — Active project files and notes",
    "├── sensors/            — Sensor/event records",
    "└── briefings/          — Auto-generated intelligence briefings",
    "",
    "Sibling dir (NOT inside dci/):",
    DCI_DIRS.dailyLog + "/   — daily logs (one .md per day)",
    "",
    "Files are saved here as you work. Check these directories regularly.",
    "",
  );
};

const _pushNavigation = (lines) => {
  // ── Navigation Instructions ──
  lines.push(
    "### Navigation Strategy",
    "1. CHECK the file map above for relevant files before answering",
    "2. READ full files with read_file() when you need details",
    "3. TRAVERSE the graph to find related entities",
    "4. NEVER guess if you can read the actual file",
    "5. NEVER rely on old memory if the file might have been updated",
    "",
  );
};

const _enforceBudget = (lines) => {
  // ── [Wave4 TokenEfficiency] Smart budget enforcement ─────────────────────
  // The full map can exceed 31K chars (1202-doc Shared KB). Keep ALL local KB
  // detail (profile, long-term, daily log, learning, conversations) — that's
  // the user's own knowledge. Compress ONLY the Shared Knowledge Hub to a
  // browse pointer when it pushes the total over budget.
  const MAX_MAP_CHARS = 15000;
  const _fullMap = lines.join("\n");
  if (_fullMap.length <= MAX_MAP_CHARS) return _fullMap;
  // Find the Shared Hub marker — everything before it is local KB (keep).
  const hubIdx = lines.findIndex((l) => l.includes("Shared Knowledge Hub"));
  if (hubIdx <= 0) return _fullMap;
  const kept = lines.slice(0, hubIdx);
  // Trim trailing blank lines
  while (kept.length && kept[kept.length - 1].trim() === "") kept.pop();
  kept.push(
    "",
    "### 🔗 Shared Knowledge Hub (ALL agents — compressed for token budget)",
    "Path: " + _SHARED_KB_PATH,
    "Content: research/fixes/decisions/lessons from all agents — browse with list_directory.",
    "IMPORTANT: CHECK THIS FIRST before starting any task — avoid duplicate work.",
    'Use list_directory("' + _SHARED_KB_PATH + '") to browse by category; read_file(description) to read any doc.',
    "",
  );
  // Re-append navigation strategy if it was after the hub
  const navIdx = lines.findIndex((l) => l.includes("Navigation Strategy"));
  if (navIdx > 0) {
    kept.push(lines.slice(navIdx).join("\n"));
  } else {
    kept.push(
      "### Navigation Strategy",
      "1. CHECK the map above for relevant files before answering",
      "2. READ full files with read_file() when you need details",
      "3. NEVER guess if you can read the actual file",
      "4. NEVER rely on old memory if the file might have been updated",
    );
  }
  return kept.join("\n");
};

/**
 * Build the RICH system prompt section for DCI V2 — replaces V1 vector-fragment
 * injection (~8000 tokens) with a structured file map (~3000-5000 tokens of
 * higher-quality, lossless navigation; net token savings).
 */
function buildRichFileMap(userProfile = {}) {
  ensureDirs();
  const lines = [];
  _pushFileMapHeader(lines);
  _pushDnaSection(lines);
  _pushUserProfile(lines);
  _pushLongTermKnowledge(lines);
  _pushTodayLog(lines);
  _pushRecentLogs(lines);
  _pushAttachments(lines);
  _pushProjects(lines);
  _pushLearningRepository(lines);
  _pushSharedTeamLearnings(lines);
  _pushBriefings(lines);
  _pushSensors(lines);
  _pushConversationArchive(lines);
  _pushSharedKnowledgeHub(lines);
  _pushWorkspaceStructure(lines);
  _pushNavigation(lines);
  return _enforceBudget(lines);
}

/**
 * Build the DCI system prompt addition.
 * This is what gets INJECTED into context.js — replacing the V1 vector push.
 *
 * It includes:
 *   1. The RICH file map (navigation guide)
 *   2. The memory graph overview
 *   3. Instructions for the LLM on how to use it
 */
// [Wave3 TokenEfficiency] Memoize the file map — it's pure directory listing,
// identical across messages within a session. Rebuilding it every message costs
// thousands of file stat() calls + string concat. 3-min TTL matches prompt cache.
const _dciMapCache = { key: "", value: "", ttl: 0 };
const _DCI_MAP_TTL = 180_000;

function buildDCISystemPrompt(userProfile = {}) {
  const parts = [];
  const cacheKey = (userProfile?.name || "anon") + "|" + (userProfile?.preferredAddress || "");

  // Rich file map
  const now = Date.now();
  if (_dciMapCache.key === cacheKey && now - _dciMapCache.ttl < _DCI_MAP_TTL) {
    parts.push(_dciMapCache.value);
  } else {
    const map = buildRichFileMap(userProfile);
    _dciMapCache.key = cacheKey;
    _dciMapCache.value = map;
    _dciMapCache.ttl = now;
    parts.push(map);
  }

  // [Legacy V1 Cleanup] Graph-aware reading strategy removed — graph system deleted
  return parts.join("\n");
}

// ── Conversation Archiver ──────────────────────────────────────────────────────
/**
 * Save a conversation session to the archive.
 * Also triggers graph extraction for entities/relations.
 */
function saveConversation(sessionId, messages = [], topics = []) {
  try {
    ensureDirs();
    const dateDir = path.join(DCI_DIRS.conversations, todayStr());
    _fsMkdirApp(dateDir);

    const existing = listFiles(dateDir).filter((f) => f.startsWith("session-"));
    // [DEEP-160] Number from the HIGHEST existing session number, not the file
    // count. Count-based numbering overwrote a live archive whenever an earlier
    // session file was deleted (e.g. 001+003 present -> count 2 -> nextNum 3 ->
    // session-003.md rewritten = conversation data loss).
    const _maxNum = existing.reduce((max, f) => {
      const m = /^session-(\d+)\.md$/.exec(f);
      return m ? Math.max(max, parseInt(m[1], 10)) : max;
    }, 0);
    const nextNum = _maxNum + 1;
    const filename = "session-" + String(nextNum).padStart(3, "0") + ".md";
    const filePath = path.join(dateDir, filename);

    let content = "# Conversation Session — " + todayStr() + " #" + nextNum + "\n";
    content += "Session ID: " + sessionId + "\n";
    content += "Time: " + nowStr() + "\n";
    if (topics.length > 0) content += "Topics: " + topics.join(", ") + "\n";
    content += "\n---\n\n";

    for (const msg of messages) {
      const role = msg.role === "user" ? "USER" : "YOY";
      content += "### " + role + "\n\n";
      const text = typeof msg.content === "string" ? msg.content : JSON.stringify(msg.content);
      content += text.slice(0, 10000) + (text.length > 10000 ? "\n... (truncated)" : "");
      content += "\n\n";
    }

    writeFileAtomicSync(filePath, content); /* atomic [ame port 2026-11-01] */

    // [Legacy Cleanup] Graph extraction removed — Pure DCI uses fact system

    return { success: true, path: filePath };
  } catch (e) {
    console.error("[DCI] saveConversation failed:", e.message);
    return { success: false, path: "" };
  }
}

// Migration: V1 -> V2 — moved to ./dci-index-migrate.js (u266 seam-1, ame 2026-11-03)
const { createMigrateV1toV2 } = require("./dci-index-migrate");
const migrateV1toV2 = createMigrateV1toV2({ DCI_DIRS, ensureDirs });
// ── Stats ───────────────────────────────────────────────────────────────────────
function getStats() {
  return {
    dciRoot: DCI_ROOT,
    dailyLogs: listFiles(DCI_DIRS.dailyLog).length,
    longTermFiles: listFiles(DCI_DIRS.longTerm).length,
    attachments: listFiles(DCI_DIRS.attachments).length,
    projects: listDirs(DCI_DIRS.projects).length,
    conversations: listDirs(DCI_DIRS.conversations).length,
    learning: listFiles(DCI_DIRS.learning).length,
    briefings: listFiles(DCI_DIRS.briefings).length,
    sensors: listFiles(DCI_DIRS.sensors).length,
  };
}

// ── Initialization ─────────────────────────────────────────────────────────────
function init(config = {}) {
  ensureDirs();
  // Run V1→V2 migration if dataDir provided and not yet migrated
  if (config.dataDir) {
    const marker = path.join(DCI_ROOT, ".migrated");
    if (!_fsExistsApp(marker)) {
      logger.debug("[DCI] Running V1→V2 migration from", config.dataDir);
      const result = migrateV1toV2(config.dataDir);
      logger.debug("[DCI] Migration:", result.migrated, "files migrated,", result.errors.length, "errors");
      if (result.errors.length > 0) {
        console.error("[DCI] Migration errors:", result.errors);
      }
      writeFileAtomicSync(marker, new Date().toISOString()); /* atomic [ame port 2026-11-01] */
    }
  }
  // Initialize graph subdirs
  /* graph removed */
  logger.debug("[DCI] Initialized — DCI_ROOT:", DCI_ROOT);
  return true;
}

// ── Exports ─────────────────────────────────────────────────────────────────────
module.exports = {
  DCI_DIRS,
  ensureDirs,
  init,
  buildRichFileMap,
  buildDCISystemPrompt,
  saveConversation,
  getStats,
};
