const logger = require("../runtime/logger.js");
// Boot config migrations — run once at main-process startup, in file order.
// Extracted from src/main.js [AME C442]; body verbatim (2-space indent), zero behavior change.
// NOTE: must be called AFTER setupPaths() so configCtx.DATA_DIR is synced —
// the call site in main.js sits at the exact former block position, order preserved.
function runBootConfigMigrations({ loadConfig, saveConfig }) {
  // ── Config migration: ensure clipboardAccess defaults to true ────
  // Clipboard is a basic utility — should never be locked by default.
  // One-time migration: if existing config has no clipboardAccess key, set it.
  try {
    const _migCfg = loadConfig();
    if (_migCfg.security && _migCfg.security.clipboardAccess === undefined) {
      _migCfg.security.clipboardAccess = true;
      saveConfig(_migCfg);
      logger.debug("[Migration] clipboardAccess set to true (basic utility)");
    }
  } catch (e) {
    // Non-fatal: a corrupt/unreadable config must never block boot — but a
    // silent skip means the clipboardAccess default never lands and there is
    // zero trail. Surface it (expected path: loadConfig/saveConfig throw).
    console.error(
      "[Migration] ⚠️ clipboardAccess default migration skipped (non-fatal):",
      e?.message || e,
    );
  }

  // ── Security defaults migration moved to setupPaths() ────
  // (was here at module level — but CONFIG_FILE is undefined at this point, so
  //  loadConfig() returned {} and the migration silently never ran)

  // ── Config migration: rename legacy tool names in approvedTools ────
  // PR #140 unified all shell tool names to shell_exec (cross-platform).
  // Existing users who approved run_command/write_file/list_files would hit
  // unexpected approval modals. This one-time migration renames stale entries.
  try {
    const _toolsMigCfg = loadConfig();
    const _approved = _toolsMigCfg.approvedTools;
    if (Array.isArray(_approved) && _approved.includes("run_command")) {
      const _renames = { run_command: "shell_exec", write_file: "save_file", list_files: "list_directory" };
      const _removed = new Set(["get_weather", "transcribe"]);
      const _migrated = [];
      let _changed = false;
      for (const t of _approved) {
        if (_removed.has(t)) {
          _changed = true;
          continue;
        } // drop removed tools
        const renamed = _renames[t];
        if (renamed && !_migrated.includes(renamed)) {
          _migrated.push(renamed);
          _changed = true;
        } else if (!renamed && !_migrated.includes(t)) _migrated.push(t);
      }
      if (_changed) {
        _toolsMigCfg.approvedTools = _migrated;
        saveConfig(_toolsMigCfg);
        logger.debug(
          "[Migration] approvedTools: renamed run_command→shell_exec, write_file→save_file, list_files→list_directory; removed get_weather/transcribe",
        );
      }
    }
  } catch (e) {
    // Non-fatal: stale approvedTools entries only cost an extra approval modal,
    // so boot continues — but the rename must leave a trail when it aborts.
    console.error(
      "[Migration] ⚠️ approvedTools rename migration skipped (non-fatal):",
      e?.message || e,
    );
  }

  // ── One-time: drop BARE approvals for argument-scoped tools (2026-11-24) ──
  // Session trust is now scoped per file path / command / URL / mcp args
  // (#4551, #4553, #4555), but `approvedTools` written by older builds still
  // holds bare names, and a bare entry is honoured config-wide. So a user who
  // clicked "Always Allow" once on `ls -la` kept a permanent every-command shell
  // grant — the exact hole the scoping work removed, surviving for the people who
  // already tripped it. Boss approved dropping those entries once: the next use
  // asks again, and that answer is scoped. Idempotent by construction: once the
  // write path persists scoped keys (tool|...), nothing matches isScopeRequired()
  // any more, so it only ever fires on real legacy data and never needs a
  // 'migration done' flag (a flag would also mean a bare grant created later is
  // never dropped again — see #4560 review).
  try {
    const { isScopeRequired } = require("../shared/approval-scope-tools");
    const _scopeCfg = loadConfig();
    const _list = Array.isArray(_scopeCfg?.approvedTools) ? _scopeCfg.approvedTools : [];
    const _dropped = _list.filter((t) => isScopeRequired(t));
    if (_dropped.length) {
      _scopeCfg.approvedTools = _list.filter((t) => !isScopeRequired(t));
      _scopeCfg.approvalScopeNotice = _dropped.length; // UI may explain why it asks again
      saveConfig(_scopeCfg);
      logger.debug(
        `[Migration] approvedTools: dropped ${_dropped.length} bare approval(s) for argument-scoped tools — they cannot be trusted without an argument: ${_dropped.join(", ")}`,
      );
    }
  } catch (e) {
    // If this throws, the bare entries stay — say so loudly instead of pretending
    // the migration happened, because the whole point is that nobody re-checks it.
    console.error(
      "[Migration] ⚠️ approval scope migration FAILED — legacy bare approvals are still trusted:",
      e?.message || e,
    );
  }
}

module.exports = { runBootConfigMigrations };
