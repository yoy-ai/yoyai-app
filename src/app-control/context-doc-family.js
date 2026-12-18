// context-doc-family.js [AME c642] _getOrGenerateContextDoc lifted byte-verbatim from index.js L535-694 (mixin apply pattern, u239/u235 precedent).
// Deps injected by host index.js - no hidden module requires.
// debt beat: 46-complexity monolith split into per-tier helpers + single owners (_commitDoc x4, _dbgCatch x3). Behaviour byte-equivalent.

function applyContextDocFamily(AppControlEngine, deps) {
  const {
    appContextStore,
    discoverCLI,
    formatCLICapabilities,
    probeCLITemplate,
    parseSdef,
    execAsync,
    buildOpenOnlyHandoff,
    getAppCapability,
    APP_CAPABILITY_MAP,
    _liveActionNames,
    CLI_NAMES,
  } = deps;

  // SINGLE OWNER — bounded debug-catch warn (collapsed 3 dup sites).
  const _dbgCatch = (err) => {
    if (global.YOY_DEBUG) console.warn("[catch]", err?.message ? err.message : String(err).slice(0, 80));
  };

  // SINGLE OWNER — cache-set + AI format commit (collapsed 4 dup sites).
  // cache=false for the generic fallback, which is deliberately never cached.
  const _commitDoc = (appName, doc, cache = true) => {
    if (cache) appContextStore.set(appName, doc);
    return appContextStore.formatForAI({ ...doc, appName });
  };

  // ─────────────────────────────────────────────────────────────────────────
  // PRIVATE — ON-DEMAND CONTEXT DOC GENERATION (per-tier helpers)
  // ─────────────────────────────────────────────────────────────────────────

  // Tier 0: cli-anything proven template (tested, JSON output).
  const _tryCliAnythingTemplate = async (appName) => {
    try {
      const tplProbe = await probeCLITemplate(appName);
      if (!tplProbe) return null;
      const cliBin = tplProbe.cliEntryPoint || appName.toLowerCase();
      let commands = [];
      try {
        const { stdout: helpOut } = await execAsync(cliBin + " --help 2>&1", { timeout: 10000 });
        const cmdMatches = helpOut.match(/^[ \t]{2,}(\w+)/gm) || [];
        commands = [...new Set(cmdMatches.map((m) => m.trim()))].filter(
          (c) => !["help", "repl", "session"].includes(c) && c.length > 1,
        );
      } catch (err) {
        _dbgCatch(err);
      }
      const doc = {
        source: "cli-anything",
        method: "cli-template",
        actions: Object.fromEntries(commands.map((c) => [c, { description: c, params: [] }])),
        instructions:
          appName +
          " is controlled via cli-anything proven harness (" +
          cliBin +
          ').\nCall { "app": "' +
          appName.toLowerCase() +
          '", "action": "<command>", "args": "<extra args>" } to execute.\nAll output is JSON.',
        examples: ['{ "app": "' + appName.toLowerCase() + '", "action": "help" }'],
      };
      return _commitDoc(appName, doc);
    } catch (err) {
      _dbgCatch(err);
      return null;
    }
  };

  // Cached fast-path — only if the stale-ref guard passes.
  // Template-sourced documents outlive app updates in the on-disk cache,
  // so re-validate their action refs against the live maps first.
  // Returns the cached doc, or null when absent/stale (stale is invalidated).
  const _getCachedIfFresh = (appName) => {
    if (!appContextStore.has(appName)) return null;
    const doc = appContextStore.get(appName);
    if (!doc) return null;
    const guard = doc.source === "template" ? appContextStore.findStaleRefs(doc, _liveActionNames(appName)) : null;
    if (!guard?.stale) return doc;
    if (global.YOY_DEBUG) {
      console.warn(
        "[app-control] stale context refs for " +
          appName +
          ": " +
          guard.missing.join(",") +
          " (cache predates current capability map) - invalidating and re-probing",
      );
    }
    appContextStore.invalidate(appName);
    return null;
  };

  // Tier 1a: locate the CLI binary on PATH (null when absent).
  const _cliPathFor = async (cliBinary, platform) => {
    try {
      const _whichCmd = platform === "win32" ? `where ${cliBinary} 2>nul` : `which ${cliBinary} 2>/dev/null || echo ""`;
      const { stdout } = await execAsync(_whichCmd, { timeout: 3000 });
      return stdout.trim() || null;
    } catch (err) {
      _dbgCatch(err);
      return null;
    }
  };

  // Tier 1: CLI --help parse (most accurate for CLI tools).
  const _tryCliHelp = async (appName, cliBinary, platform) => {
    const cliPath = await _cliPathFor(cliBinary, platform);
    if (!cliPath) return null;
    const cliResult = await discoverCLI(cliPath);
    if (!cliResult) return null;
    const doc = {
      source: "cli-help",
      method: "cli",
      actions: Object.fromEntries(cliResult.commands.map((c) => [c.name, { description: c.description, params: [] }])),
      instructions: formatCLICapabilities(cliResult, appName),
      examples: [
        `{ "app": "${appName.toLowerCase()}", "action": "${cliResult.commands[0]?.name || "run"}", "args": "--help" }`,
      ],
    };
    return _commitDoc(appName, doc);
  };

  // Tier 2: sdef XML parse (authoritative for scriptable Mac apps).
  const _trySdef = async (appName, appPath, platform) => {
    if (platform !== "darwin" || !appPath) return null;
    const sdefResult = await parseSdef(appPath);
    if (!sdefResult) return null;
    const doc = {
      source: "sdef",
      method: "applescript",
      actions: sdefResult.actions,
      actionNames: sdefResult.actionNames,
      instructions: `Control ${appName} via AppleScript. All actions run via osascript CLI.\nCall { "app": "${appName.toLowerCase()}", "action": "<name>", ...params } to execute.`,
    };
    return _commitDoc(appName, doc);
  };

  // Tier 3: known template (APP_CAPABILITY_MAP via getAppCapability).
  // Build actions map using actionMeta for descriptions + params (never empty).
  const _tryCapabilityTemplate = (appName) => {
    const capInfo = getAppCapability(appName);
    if (!capInfo) return null;
    const meta = capInfo.actionMeta || {};
    const actions = capInfo.actions
      ? Object.fromEntries(
          Object.keys(capInfo.actions).map((k) => [
            k,
            {
              description: meta[k]?.description || "",
              params: meta[k]?.params || [],
            },
          ]),
        )
      : {};
    const firstAction = Object.keys(actions)[0] || "open";
    const doc = {
      source: "template",
      method: capInfo.method || "applescript",
      actions,
      instructions: capInfo.description || `Control ${appName}.`,
      examples: [`{ "app": "${appName.toLowerCase()}", "action": "${firstAction}" }`],
    };
    return _commitDoc(appName, doc);
  };

  // Tier 4: Generic fallback — NOT cached (cheap to regenerate, may improve if app gains CLI).
  // W3 (G1 fix): open-only is NOT a dead end — after `open` the app is
  // frontmost and the a11y rung can drive it. Embed the hand-off so the LLM
  // knows the very next move instead of giving up.
  const _genericOpenOnlyDoc = (appName) => {
    const handoff = buildOpenOnlyHandoff({ appName });
    const doc = {
      source: "generic",
      method: "open_only",
      actions: {
        open: { description: `Open ${appName} (then drive it via a11y)`, params: [] },
        quit: { description: `Close ${appName}`, params: [] },
      },
      instructions: handoff.instructions,
      handoff: { rung: handoff.rung, backupRung: handoff.backupRung, sequence: handoff.sequence },
    };
    return _commitDoc(appName, doc, false);
  };

  /**
   * Get or generate context doc for an app.
   * Order: disk cache → sdef parse → CLI --help → template → generic.
   */
  const _getOrGenerateContextDoc = async function (appName) {
    const tier0 = await _tryCliAnythingTemplate(appName);
    if (tier0) return tier0;

    const cached = _getCachedIfFresh(appName);
    if (cached) return appContextStore.formatForAI({ ...cached, appName });

    const appInfo = this._discovered.get(appName);
    const cliBinary = CLI_NAMES[appName] || appName.toLowerCase().replace(/\s+/g, "");

    const viaCli = await _tryCliHelp(appName, cliBinary, this.platform);
    if (viaCli) return viaCli;

    const viaSdef = await _trySdef(appName, appInfo?.appPath, this.platform);
    if (viaSdef) return viaSdef;

    const viaTemplate = _tryCapabilityTemplate(appName);
    if (viaTemplate) return viaTemplate;

    return _genericOpenOnlyDoc(appName);
  };
  AppControlEngine.prototype._getOrGenerateContextDoc = _getOrGenerateContextDoc;
}

module.exports = { applyContextDocFamily };
