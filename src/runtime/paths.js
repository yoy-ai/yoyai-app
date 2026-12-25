/**
 * YOY Canonical Path Resolver  —  v4 (3-Zone Architecture)
 * ─────────────────────────────────────────────────────────────────────────────
 * RULE: Never hardcode a path. Use getPath(key, dataDir) everywhere.
 *       To move a folder → edit PATHS here only.
 *
 * THREE ZONES (see docs/YOY_FOLDER_STRUCTURE.md for full diagram):
 *
 *  system/    Machine-specific internal state. Never export.
 *  profile/   Portable user data. Export this → new machine = instant continuity.
 *  workspace/ Local bulky files (media, projects, attachments). Optional export.
 *
 * EXPORT STORY:
 *  New computer feel-the-same: copy profile/ only
 *  New computer + all files:   copy profile/ + workspace/
 */

const path = require("path");
const os = require("os");
const fs = require("fs");

const APP_NAME = process.env.YOY_APP_NAME || "YOY AI";

/**
 * [2026-09-25 Redesign] Month bucket stamp (e.g. "2026-09") for IN/OUT zones.
 * Users find files by time, not by format. See YOY-檔案系統重設計報告.
 */
function _monthStamp(now = new Date()) {
  const y = now.getFullYear();
  const m = String(now.getMonth() + 1).padStart(2, "0");
  return `${y}-${m}`;
}

/**
 * Returns the canonical user data directory.
 *   Mac:   ~/Library/Application Support/YOY AI/
 *   Win:   %APPDATA%/YOY AI/
 *   Linux: ~/.config/YOY AI/
 * Override: set YOY_DATA_DIR env var (for HQ builds / testing).
 */
function getDataDir() {
  // Priority: YOY_DATA_DIR (legacy, explicit) → YOY_DATA_ROOT (HQ start scripts set this — per-instance isolation)
  // Without the ROOT fallback, HQ instances (David/Brian/Eric) all share
  // ~/Library/Application Support/YOY AI/ which cross-contaminates tokens,
  // OAuth connections and credentials between agents.
  if (process.env.YOY_DATA_DIR) return process.env.YOY_DATA_DIR;
  if (process.env.YOY_DATA_ROOT) return process.env.YOY_DATA_ROOT;
  if (process.platform === "darwin") return path.join(os.homedir(), "Library", "Application Support", APP_NAME);
  if (process.platform === "win32") return path.join(process.env.APPDATA || os.homedir(), APP_NAME);
  return path.join(os.homedir(), ".config", APP_NAME);
}

/**
 * ═══════════════════════════════════════════════════════
 *  CANONICAL PATHS  (full diagram → docs/YOY_FOLDER_STRUCTURE.md)
 * ═══════════════════════════════════════════════════════
 */
const PATHS = {
  // [2026-11-30] user-consented third-party components live under the data dir
  components: (d) => path.join(d, "components"),
  // [2026-12-19] YOY Bridge sidecar shared token. bridge-sidecar.js asked getPath("bridge-token.json")
  // — not a PATHS key, and getPath is fail-closed (throws) — so the token was never written to disk,
  // died with the process, and the extension could never be handed a stable token.
  bridgeToken: (d) => path.join(d, "bridge-token.json"),
  dnaStats: (d) => path.join(d, "dna-stats.json"),
  // [2026-12-23] Drive incremental sync state — consumed by user-situation-registry getDriveSituation()
  calendarDriveSyncState: (d) => path.join(d, "calendar-drive-sync-state.json"),
  // ══════════════════════════════════════════════════════
  //  ZONE A — system/   (machine-specific, NEVER export)
  // ══════════════════════════════════════════════════════
  systemDir: (d) => path.join(d, "system"),
  // [T2-AZ 2026-11-16] Tiered support coordination area: task queue, context pack, results,
  // handover notes and the write-lease token. Outside workspace/ because it is machine-local
  // orchestration state, and it must be readable by the worker it belongs to (see safe-zones.js).
  support: (d) => path.join(d, "support"),
  profileDir: (d) => path.join(d, "profile"),
  failoverState: (d) => path.join(d, "system", "failover-state.json"),
  config: (d) => path.join(d, "system", "config.json"),
  // [2026-12-02 01:30 Charles, ported from Alex's window branch alex/fix-launch-wiring-batch]
  // feedback-router.js:91 asks getPath("feedbackRouter", dataDir), but PATHS had no such key — and
  // getPath THROWS on an unknown key (by design, fail-closed). So the genuine-internal-failure
  // consent flow never initialised: the router was skipped at boot and nothing said so beyond a
  // single degraded line. A reader/writer pair that disagrees about the key table is a silent
  // feature outage, which is why the key belongs here rather than being defended at the caller.
  feedbackRouter: (d) => path.join(d, "system", "feedback-router.json"),
  sessionFile: (d) => path.join(d, "system", "session.json"),
  fileManager: (d) => path.join(d, "system", "file-manager.json"),
  fileAgent: (d) => path.join(d, "system", "file-agent.json"),
  integrationHealth: (d) => path.join(d, "system", "integration-health.json"),
  apiHealth: (d) => path.join(d, "system", "api-health-state.json"),
  extractionHeartbeat: (d) => path.join(d, "system", "extraction-heartbeat.json"),
  toolTelemetry: (d) => path.join(d, "system", "tool-telemetry.json"),
  browserSession: (d) => path.join(d, "system", "browser-agent-session.json"),
  browserAuditLog: (d) => path.join(d, "system", "browser-agent-audit.log"),
  softwareControl: (d) => path.join(d, "system", "software-control.json"),
  logs: (d) => path.join(d, "system", "logs"),
  securityAudit: (d) => path.join(d, "system", "security_audit"),
  operational: (d) => path.join(d, "system", "operational"),
  agentTraces: (d) => path.join(d, "system", "agent-traces"), // eslint-disable-line yoy/no-stale-dir-names
  customHarnesses: (d) => path.join(d, "system", "generated-harnesses"),
  backups: (d) => path.join(d, "system", "backups"),
  qa: (d) => path.join(d, "system", "qa"),
  billing: (d) => path.join(d, "system", "billing"),
  // [Wave 10 Cleanup] Removed: researchCurator path — replaced by manage_schedule
  integrations: (d) => path.join(d, "system", "integrations"), // connector credentials (machine-specific)
  cache: (d) => path.join(d, "system", "cache"), // transient runtime cache
  venv: (d) => path.join(d, "system", "venv"),
  venvBin: (d) =>
    process.platform === "win32" ? path.join(d, "system", "venv", "Scripts") : path.join(d, "system", "venv", "bin"),
  venvPython: (d) =>
    process.platform === "win32"
      ? path.join(d, "system", "venv", "Scripts", "python.exe")
      : path.join(d, "system", "venv", "bin", "python3"),
  venvPip: (d) =>
    process.platform === "win32"
      ? path.join(d, "system", "venv", "Scripts", "pip.exe")
      : path.join(d, "system", "venv", "bin", "pip"),
  cronJobs: (d) => path.join(d, "system", "cron-jobs.json"), // scheduled cron job definitions
  scheduled: (d) => path.join(d, "system", "scheduled.json"), // routine-agent schedule state
  failureLog: (d) => path.join(d, "system", "failure-log.jsonl"), // tool failure log
  flowMetrics: (d) => path.join(d, "system", "flow-metrics.json"), // P0: flow & latency metrics
  failurePatterns: (d) => path.join(d, "system", "failure-patterns.json"), // P3a: aggregated failure patterns (Experience Graph L1)
  embedCache: (d) => path.join(d, "system", "embed-cache"), // local BGE-M3 embedder cache (1024D)

  // ══════════════════════════════════════════════════════
  //  ZONE B — profile/   (portable — export = new machine)
  // ══════════════════════════════════════════════════════
  chatHistory: (d) => path.join(d, "profile", "chat_history.json"),
  consolidationState: (d) => path.join(d, "profile", "consolidation_state.json"),
  routineAgent: (d) => path.join(d, "profile", "routine-agent.json"),
  taskPlanner: (d) => path.join(d, "profile", "task-planner.json"),
  yoyLink: (d) => path.join(d, "profile", "yoy-link.json"),

  // Memory — everything YOY knows about the user
  memories: (d) => path.join(d, "profile", "memories"),
  memoryDci: (d) => path.join(d, "profile", "memories", "dci"), // DCI memory facts
  // DCI Pure Memory system (root-level operational data — kept at root, NOT profile/)
  dciCorpus: (d) => path.join(d, "dci-corpus"), // per-channel conversation jsonl
  dciDigests: (d) => path.join(d, "digests"),
  dciVectors: (d) => path.join(d, "vectors"), // semantic index vectors
  // m8 Phase 1: append-only 👎/👍 records for retrieved lessons (memory-card.js)
  memoryFeedback: (d) => path.join(d, "profile", "memories", "dci", "metrics", "feedback.jsonl"),
  dciActiveMemory: (d) => path.join(d, "active-working-memory.json"),
  legacyMemory: (d) => path.join(d, "legacy-memory"),
  // AI Email Assistant (root-level operational data)
  aiAssistant: (d) => path.join(d, "ai-assistant"),
  emailStore: (d) => path.join(d, "email-store"),
  emailArchive: (d) => path.join(d, "profile", "knowledge", "source", "email-archive"),
  // Wave-2 path migration additions (2026-08-24) — same physical locations
  skillsJson: (d) => path.join(d, "skills.json"),
  installId: (d) => path.join(d, "install_id.json"), // anonymous install telemetry id (root-level operational file)
  mcpExtensions: (d) => path.join(d, "Extensions"), // legacy dir name kept — Electron userData layout
  mcpConfig: (d) => path.join(d, "config"),
  legacyRootConfig: (d) => path.join(d, "config.json"), // pre-v3 root config (migration probe only)
  userMemoriesRoot: (d) => path.join(d, "user_memories"), // eslint-disable-line yoy/no-stale-dir-names -- legacy root dir (read-only migration source)
  topics: (d) => path.join(d, "topics"),
  loopCheckpoints: (d) => path.join(d, "loop-checkpoints"),
  reflection: (d) => path.join(d, "reflection"),
  nerveHealthState: (d) => path.join(d, "nerve-health-state.json"),
  betaQueue: (d) => path.join(d, "beta-queue.json"),
  dailyMemory: (d) => path.join(d, "profile", "memories", "daily"), // YYYY-MM-DD.md per-day logs
  longTermKnowledge: (d) => path.join(d, "profile", "memories", "knowledge"), // KNOWLEDGE.md (curated + auto-learned)
  memoryContext: (d) => path.join(d, "profile", "memory-context"), // AI conversation context

  // Knowledge — 100% portable (source files + index + vectors all together)
  knowledge: (d) => path.join(d, "profile", "knowledge"),
  knowledgeSource: (d) => path.join(d, "profile", "knowledge", "source"), // DROP FILES HERE

  // User configs & history
  sessions: (d) => path.join(d, "profile", "sessions"),
  tasks: (d) => path.join(d, "profile", "tasks"),
  skills: (d) => path.join(d, "profile", "skills"),
  prompts: (d) => path.join(d, "profile", "prompts"),

  // ══════════════════════════════════════════════════════
  //  ZONE C — workspace/   (local bulky files)
  // ══════════════════════════════════════════════════════
  workspace: (d) => path.join(d, "workspace"), // base workspace dir (registry, generated, etc.)
  workspaceMissions: (d) => path.join(d, "workspace", "missions"), // AME mission records

  // Chatroom attachments (user can delete when no longer needed)
  attachments: (d) => path.join(d, "workspace", "attachments"),

  // AI-generated output not tied to any project
  generated: (d) => path.join(d, "workspace", "generated"),
  generatedImages: (d) => path.join(d, "workspace", "generated", "images"),
  generatedAudio: (d) => path.join(d, "workspace", "generated", "audio"),
  generatedVideo: (d) => path.join(d, "workspace", "generated", "video"),
  generatedDiagrams: (d) => path.join(d, "workspace", "generated", "diagrams"),

  // Inbox — individual files with no project context (user sorts later)
  // ── [2026-09-25 Redesign] Direction-separated workspace (Boss-approved) ──────
  // IN  = files the USER gives YOY  → workspace/inbox/YYYY-MM/
  // OUT = files YOY makes for USER  → workspace/output/YYYY-MM/
  // Month buckets only — NO format splitting (old documents/photos/notes/data
  // and generated/images|video|audio|diagrams are superseded).
  // Everything lands in ONE folder per month per direction → "一眼睇曬".
  outputBase: (d) => path.join(d, "workspace", "output"),
  outputDated: (d) => path.join(d, "workspace", "output", _monthStamp()),
  inboxDated: (d) => path.join(d, "workspace", "inbox", _monthStamp()),
  archive: (d) => path.join(d, "workspace", "archive"),
  tmp: (d) => path.join(d, "workspace", "tmp"),

  inbox: (d) => path.join(d, "workspace", "inbox"),
  inboxDocuments: (d) => path.join(d, "workspace", "inbox", "documents"),
  inboxPhotos: (d) => path.join(d, "workspace", "inbox", "photos"),
  inboxNotes: (d) => path.join(d, "workspace", "inbox", "notes"),
  inboxData: (d) => path.join(d, "workspace", "inbox", "data"),

  // Projects — context-aware, organized work
  projects: (d) => path.join(d, "workspace", "projects"),

  // Research — saved reports, cached results
  research: (d) => path.join(d, "workspace", "research"),
  researchReports: (d) => path.join(d, "workspace", "research", "reports"),
  researchCache: (d) => path.join(d, "workspace", "research", "cache"),

  // Cases — CaseFileManager structured case files
  cases: (d) => path.join(d, "workspace", "cases"),

  // Voice cloning — user-recorded reference audio for TTS
  "cloned-voices": (d) => path.join(d, "workspace", "voice-clones"),

  // Instance data root — [2026-10-13] re-registered for email Wave 3 FollowupEngine
  // (email-handlers.js getPath("data") for followup-state.json; re-added after the
  // 2026-09-16 duplicate-key cleanup removed the legacy alias)
  data: (d) => d,

  // ── Legacy compat aliases (do NOT use in new code) ────────────────────────
  // These resolve to the new zones so old callers still work during transition.
  userMemories: (d) => path.join(d, "profile", "memories"), // was: user_memories/
  memory: (d) => path.join(d, "profile", "memory-context"), // was: memory/
  knowledgeInput: (d) => path.join(d, "profile", "knowledge", "source"), // was: knowledge-input/
  generatedHarnesses: (d) => path.join(d, "system", "generated-harnesses"), // compat
  userWorks: (d) => path.join(d, "workspace", "output", _monthStamp()), // [2026-09-25] OUT zone, month-bucketed — was inbox/documents (IN/OUT mixing bug)
  media: (d) => path.join(d, "workspace", "output", _monthStamp()), // [2026-09-25] OUT zone, month-bucketed — was generated/diagrams (format-split)
  // [2026-09-16 fix] REMOVED duplicate keys: reports/research/notes/data were
  // redefined here AFTER their canonical definitions (L142-165 zone block),
  // silently overriding them (object literal last-wins). "research" pointed to
  // inbox/documents instead of workspace/research — a superseded-alias bomb.
  // Callers needing inbox destinations must use explicit keys (userWorks etc).
};

/**
 * Resolve a canonical path key to an absolute path.
 * @param {string} key   — key from PATHS above
 * @param {string} [dir] — override dataDir (defaults to getDataDir())
 */
function getPath(key, dir) {
  const base = dir || getDataDir();
  if (PATHS[key]) return PATHS[key](base);
  throw new Error(`[paths] Unknown key: "${key}". Add it to PATHS in src/runtime/paths.js`);
}

/**
 * Resolve the DCI learning directory (lessons hub).
 * ─────────────────────────────────────────────────────────────────────────────
 * ENTERPRISE/HQ:  ~/YOY/internal-docs/learning   (fleet hub — hq-hub.sh syncs it)
 * LEGACY/HQ:      ~/YOY/shared-knowledge/learning (pre-2026-09-24 migration)
 * STANDARD:      {dataDir}/profile/memories/dci/learning (per-user, local)
 *
 * The hub is detected by existence, internal-docs first. Standard product
 * installs have neither hub dir, so they always fall through to their own
 * local learning dir. HQ machines (Brian/David/Eric/Grace/Hugo/Fay) get the
 * fleet hub — and critically the SAME dir the learning mirror writes to.
 */
function getDciLearningDir(dataDir) {
  // [R12-F003] Explicit override for isolated/test contexts so prompt
  // fixtures never read (or corrupt) the global shared learning hub.
  // Unset in production → HQ shared-hub behaviour is unchanged.
  if (process.env.YOY_DCI_LEARNING_DIR) return process.env.YOY_DCI_LEARNING_DIR;
  // [P2-6 2026-10-25] HUB UNIFICATION — the split-brain that silently made every
  // mirrored lesson unreadable. Writers (agent-helpers._mirrorLearningToHub)
  // have targeted internal-docs/learning since the 2026-09-24 migration, but
  // this reader still resolved the LEGACY shared-knowledge/learning. Result:
  // write-set and read-set were 99% disjoint (4,691 vs 8,780 files, 84 shared)
  // and no agent ever saw another agent's lesson. internal-docs is the single
  // source of truth (hq-hub.sh syncs it every 30 min on every machine), so it
  // is checked FIRST; the legacy path stays as a fallback for old installs and
  // is still preferred over a purely local dir. Existence-based, like
  // pattern-hub.resolveHubDir — standard product installs have neither dir and
  // fall through to per-instance local learning, unchanged.
  const hubCandidates = [
    path.join(os.homedir(), "YOY", "internal-docs", "learning"),
    path.join(os.homedir(), "YOY", "shared-knowledge", "learning"),
  ];
  for (const hub of hubCandidates) {
    try {
      if (fs.existsSync(hub)) return hub;
    } catch (_e) {
      if (global.YOY_DEBUG) console.warn("[paths] hub probe failed:", hub, _e?.message || _e);
    }
  }
  const base = dataDir || getDataDir();
  return path.join(base, "profile", "memories", "dci", "learning");
}

/**
 * [P3-24 2026-10-27] Expand a leading "~" to the current user's home.
 *
 * Agents habitually address files as "~/YOY/source/x.js". Every path-taking
 * tool that treats that as a RELATIVE path resolves it against cwd, so
 * path.resolve("~/YOY/source/x.js") silently becomes
 * "<cwd>/~/YOY/source/x.js" — a path that can never exist. edit_file did
 * exactly that (fleet evidence 2026-10-27: three ENOENT blocks in 4h, one of
 * them on a file that really existed), and the mangled path made the error
 * point at the wrong place.
 *
 * Only the bare "~" and "~/…" forms are ours to expand; "~user/…" is left
 * untouched (we would be guessing whose home is meant). Non-string input is
 * passed through so callers can use it as a normaliser.
 */
function expandUserPath(p) {
  if (typeof p !== "string" || !p.startsWith("~")) return p;
  if (!/^~(?=$|[\\/])/.test(p)) return p; // "~user/…" — not ours to guess
  return path.join(os.homedir(), p.slice(1));
}

module.exports = { getDataDir, getPath, getDciLearningDir, expandUserPath, PATHS };
