// AME C75 — setup-paths split (from main.js L646-771 @6c216fab, zone 5,346B)
// Zone: setupPaths() — data-root resolution, migrateV3 boot, security defaults,
//        HQ seed config, workspace init, KNOWLEDGE.md seed, media retention, dir bootstrap.
// ctx contract: { DATA_DIR/CONFIG_FILE/MEMORY_DIR (get+SET live-bindings — this fn
//                ASSIGNS all three), configCtx (read — fn syncs DATA_DIR/CONFIG_FILE
//                into it after resolution), loadConfig, saveConfig,
//                migrateAppDataIfNeeded, initWorkspace, cleanupOldMedia,
//                HQ_CONFIG, app, fs, path } — late-bound getters in main.js setupCtx.
// C74 lesson institutionalized: module-top-level fn + factory param ctx = closure bug.
// Three-piece: (1) module let ctx=null (2) factory assigns BEFORE return (3) runtime guard r77 G4.
let ctx = null; // late-bound by the factory below (single consumer: main.js)
function setupPaths() {
  // Data root hierarchy (all set via app.setPath before app.ready):
  //   HQ builds:              hqConfig.dataRoot (C:\YOY-Alex\, ~/YOY-Charles\, etc.)
  //   Standard product Win:   C:\YOY\  (set via app.setPath above — visible, backupable)
  //   Standard product Mac:   ~/YOY/   (via app.getPath — resolves correctly)
  // app.getPath('userData') now returns the correct root in all cases.
  ctx.DATA_DIR = ctx.app.getPath("userData");
  ctx.configCtx.DATA_DIR = ctx.DATA_DIR;
  // v3: run migration before reading config (config.json moved to system/)
  const { migrateV3 } = require("./runtime/migrate-v3");
  // [RUNTIM-13 2026-10-15] Migration must never block boot — a Windows file lock
  // (EBUSY/EPERM on crash.log/config.json mid-move) previously threw out of
  // setupPaths() BEFORE profile/ existed, turning the one-time migration into a
  // permanent boot loop. Log and continue; migration is idempotent and re-runs.
  try {
    migrateV3(ctx.DATA_DIR);
  } catch (e) {
    console.error("[migrate-v3] failed (non-fatal, will retry next boot):", e.message);
  }
  const { getPath: _gp } = require("./runtime/paths");
  ctx.CONFIG_FILE = _gp("config", ctx.DATA_DIR);
  ctx.configCtx.CONFIG_FILE = ctx.CONFIG_FILE; // system/config.json
  ctx.MEMORY_DIR = _gp("memoryContext", ctx.DATA_DIR); // profile/memory-context/

  // ── Security defaults migration (must run AFTER CONFIG_FILE is set) ──────
  // Ensures critical defaults (imageGeneration, speaker, mic, etc.) are always
  // true even on configs created before those fields were added.
  try {
    const _secCfg = ctx.loadConfig();
    if (_secCfg.security) {
      let _secChanged = false;
      const _secDefaults = {
        microphone: true, // voice input ON by default
        camera: false, // camera OFF by default (privacy-first)
        speaker: true,
        browserControl: true,
        openUrls: true,
        inputControl: true,
        imageGeneration: true, // core AI feature — must always default to ON
      };
      // [2026-11-24] Fill in ABSENT keys only. A key that is explicitly `false` is
      // a user decision, not a missing default: treating `=== false` as "needs
      // default" silently re-enabled every security toggle the user had turned
      // off (microphone, browserControl, openUrls, inputControl, imageGeneration)
      // on the next launch — and, because `camera` defaults to false, it rewrote
      // config.json on EVERY boot forever (`camera:false` -> set to false ->
      // _secChanged -> saveConfig). Falsified single-variable by an acceptance
      // run: camera=false rewrote every boot, camera=true never rewrote.
      for (const [k, v] of Object.entries(_secDefaults)) {
        const _curSec = _secCfg.security[k];
        // [Charles 2026-11-24] ONE rule for two defects:
        //  1) PRIVACY: a stored `false` is the USER'S decision. Silently turning
        //     microphone / speaker / browserControl / openUrls / inputControl /
        //     imageGeneration back ON at the next launch is a privacy regression the
        //     user cannot see — so an explicit `false` is respected, never "corrected".
        //     These are DEFAULTS for a fresh profile, not enforceable policy.
        //  2) CHURN: `camera`'s intended default IS false, so the old
        //     `=== false` branch matched on every boot and called saveConfig() every
        //     launch, rewriting config.json forever (and letting a stale snapshot
        //     clobber a concurrent write). Absent-only backfill removes both.
        if (_curSec === undefined || _curSec === null) {
          _secCfg.security[k] = v;
          _secChanged = true;
        }
      }
      if (_secChanged) {
        ctx.saveConfig(_secCfg);
        console.log("[Migration] Security defaults applied: imageGeneration + core features enabled");
      }
    }
  } catch (_migErr) {
    console.log("[Migration] Security defaults migration failed (non-fatal):", _migErr.message);
  }

  if (ctx.HQ_CONFIG) {
    console.log(`[HQ] Data root: ${ctx.DATA_DIR}`);
  }

  // One-time migration: %APPDATA%\yoyai\ → C:\YOY\ (Windows standard product only)
  ctx.migrateAppDataIfNeeded();

  // Ensure directories exist
  // [A6 readonly-datadir 2026-11-23] A raw EACCES here previously escaped
  // setupPaths() before any window existed → app hung silently (ledger row69:
  // 6min alive, NO window, NO dialog). Convert hostile-fs mkdir failures into
  // a distinctive, actionable error so boot fails FAST and VISIBLY.
  const _ensureDir = (dir, label) => {
    try {
      if (!ctx.fs.existsSync(dir)) ctx.fs.mkdirSync(dir, { recursive: true });
    } catch (e) {
      if (e && (e.code === "EACCES" || e.code === "EPERM" || e.code === "EROFS")) {
        console.error(
          `[boot] FATAL: data directory is read-only (mkdir ${label} failed with ${e.code}).` +
            ` Data root: ${dir}. Fix the permissions of the data root (or move it somewhere writable) and relaunch.`,
        );
        const roErr = new Error(`Data directory is not writable (${e.code} on ${label}): ${dir}`);
        roErr.name = "ReadOnlyDataDirError";
        roErr.code = e.code;
        roErr.dir = dir;
        throw roErr;
      }
      throw e;
    }
  };
  _ensureDir(ctx.DATA_DIR, "DATA_DIR");
  _ensureDir(ctx.MEMORY_DIR, "MEMORY_DIR");

  // ── Dev seed config — copy test defaults on first run ──────────────────────
  // If the build config specifies seedConfigPath AND no config exists yet,
  // copy the seed config so the instance is immediately test-ready.
  // This means: git pull on any machine → run Standard → API keys + settings auto-loaded.
  if (ctx.HQ_CONFIG?.seedConfigPath && !ctx.fs.existsSync(ctx.CONFIG_FILE)) {
    try {
      // Resolve seedConfigPath relative to the app root (where main.js lives)
      const appRoot = ctx.path.dirname(ctx.app.getAppPath ? ctx.app.getAppPath() : __dirname);
      const seedPath = ctx.path.resolve(appRoot, ctx.HQ_CONFIG.seedConfigPath);
      if (ctx.fs.existsSync(seedPath)) {
        const seedDir = ctx.path.dirname(ctx.CONFIG_FILE);
        if (!ctx.fs.existsSync(seedDir)) ctx.fs.mkdirSync(seedDir, { recursive: true });
        ctx.fs.copyFileSync(seedPath, ctx.CONFIG_FILE);
        console.log(`[HQ] Seed config applied: ${seedPath} → ${ctx.CONFIG_FILE}`);
      } else {
        console.warn(`[HQ] seedConfigPath not found: ${seedPath}`);
      }
    } catch (e) {
      console.warn("[HQ] Seed config error (non-fatal):", e.message);
    }
  }

  ctx.initWorkspace(); // Set up canonical 3-zone folder structure

  // ── Seed KNOWLEDGE.md if missing (fresh install) ──
  // Gives the knowledge write path a file to append to on first lesson.
  try {
    const _kbDir = _gp("longTermKnowledge", ctx.DATA_DIR);
    if (!ctx.fs.existsSync(_kbDir)) ctx.fs.mkdirSync(_kbDir, { recursive: true });
    const _kbPath = ctx.path.join(_kbDir, "KNOWLEDGE.md");
    if (!ctx.fs.existsSync(_kbPath)) {
      ctx.fs.writeFileSync(
        _kbPath,
        "# Long-Term Knowledge Base\n" +
          "Latest entry always wins for similar topics. Clients: add domain knowledge below.\n\n",
        "utf8",
      );
      console.log("[Workspace] Seeded KNOWLEDGE.md for fresh install");
    }
    // KNOWLEDGE.md seed is a fresh-install convenience only — a failed seed never
    // blocks boot; the knowledge writer creates the file on first lesson.
  } catch (e) {
    // [2026-11-23 18:45] Was a comment-only catch, so a read-only DATA_DIR dropped the seed with no trace
    // while the user's first lesson silently had nowhere to land. noteOnce is bounded (first hit per site
    // only) and unguarded by design — see src/runtime/once-log.js header.
    require("./runtime/once-log").noteOnce("setup-paths:knowledge-seed", e);
  }

  // A4: Non-blocking 3-month retention cleanup for media/attachments + generated images
  setImmediate(() => {
    try {
      ctx.cleanupOldMedia(ctx.DATA_DIR, 90);
    } catch (e) {
      require("./runtime/once-log").noteOnce("setup-paths:media-retention", e);
      // cleanup, non-fatal: safe to ignore — a throw inside setImmediate would crash
      // the process; the next boot retries the retention sweep.
    }
  });

  // Create additional directories for data
  const SKILLS_DIR = _gp("skills", ctx.DATA_DIR);
  function getKnowledgePath() {
    return _gp("knowledge", ctx.DATA_DIR);
  }
  const PROMPTS_DIR = _gp("prompts", ctx.DATA_DIR);
  const BACKUP_DIR = _gp("backups", ctx.DATA_DIR);

  [SKILLS_DIR, getKnowledgePath(), PROMPTS_DIR, BACKUP_DIR].forEach((dir) => {
    _ensureDir(dir, "zone-dir"); // same class: no raw EACCES out of boot (A6)
  });
}

module.exports = (_ctx) => {
  ctx = _ctx; // late-bind module scope BEFORE any call (C72/C74 closure-fix pattern)
  return { setupPaths };
};
