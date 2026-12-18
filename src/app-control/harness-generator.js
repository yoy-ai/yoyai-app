const { getPath } = require("../runtime/paths");
/**
 * YOY HarnessGenerator v1.0
 * ─────────────────────────────────────────────────────────────────────────────
 * Generates a working tool harness for ANY installed app — at runtime,
 * without any pre-built code. YOY figures it out himself.
 *
 * FLOW:
 *  1. probe(appName)   → discover app path, detect control interface
 *  2. generate(probe)  → build executor function from template
 *  3. register(tool)   → add to DynamicToolRegistry + persist to disk
 *
 * CONTROL TEMPLATES (auto-selected by probe):
 *  • applescript  → any macOS .app (osascript) — no extra installs
 *  • cli          → any binary in PATH (child_process.exec)
 *  • rest         → local HTTP server (fetch to localhost)
 *  • open_only    → fallback: just open the app, no structured control
 * ─────────────────────────────────────────────────────────────────────────────
 */

("use strict");

const { exec, execFile } = require("child_process");
const { promisify } = require("util");
const fs = require("fs");
const path = require("path");
const os = require("os");
const logger = require("../runtime/logger.js");
const { CDP_ACTIONS } = require("./harness-cdp-actions");
let templateRegistry = null;
try {
  templateRegistry = require("./template-registry");
} catch (_) {
  if (global.YOY_DEBUG) console.warn("[app-control] template-registry not found");
}

const execAsync = promisify(exec);
const execFileAsync = promisify(execFile);

// [DEBT-1114] ONE trail owner. The same five-line guard — "emit a bounded
// reason, but a sink that itself throws must never escalate a recoverable
// failure" — was hand-copied at 6 sites; every copy swallowed silently when the
// sink threw. Bounded 200 chars, never throws, probe stages stay fail-open.
let _trailFaults = 0;
// [2026-11-16 11:00 debt beat] _trailFaults was write-only: the guard catch below
// could only tally, nothing ever read the tally, so a permanently broken sink was
// UNDETECTABLE (a counted-but-invisible failure is the same blindness as a swallow).
// The catch MUST stay a pure tally — logging from inside it is what DEBT-1114
// forbids (a failed sink must never escalate a recoverable failure), and the
// detector's guard-catch rule correctly refuses to credit a reporting handler.
// So the read happens on the first emit that SUCCEEDS: at that point the sink is
// proven alive, which is exactly when it is safe to report the backlog.
let _trailFaultsSeen = 0;
// [2026-11-16 debt beat] The default level used to be "debug", and logger.debug is
// gated on YOY_DEBUG (src/runtime/logger.js L144-149) - unset in every normal run,
// so this file's entire catch trail emitted NOTHING in production even though all 6
// sites already routed through this one owner. Default is now "warn": one bounded
// line, always emitted; callers may still pass an explicit level.
function trail(level, msg) {
  const line = String(msg).slice(0, 200);
  try {
    if (level === "consoleWarn") console.warn(line);
    else if (level === "warn") logger.warn(line);
    else logger.warn(line);
    // Sink just proved it works, so it is safe to report the backlog HERE (the
    // guard catch below can never report without escalating). Without this read
    // the tally is write-only and a broken sink stays invisible forever.
    if (_trailFaults > _trailFaultsSeen) {
      const missed = _trailFaults - _trailFaultsSeen;
      _trailFaultsSeen = _trailFaults;
      logger.warn(`[harness-generator] trail sink recovered after ${missed} failed emit(s)`);
    }
  } catch (_) {
    // Sink itself failed: tally it, never re-throw (fail-open).
    _trailFaults += 1;
  }
}

// ── Well-known app capabilities — [AME C319] extracted verbatim to ./app-capability-map.js
const { APP_CAPABILITY_MAP } = require("./app-capability-map");

// ── Generic CLI template (any binary) ────────────────────────────────────────
function buildCLIExecutor(binaryPath, appName) {
  return async ({ command = "help", args: extraArgs = "" }) => {
    try {
      const cmd = `"${binaryPath}" ${command} ${extraArgs}`.trim();
      const { stdout, stderr } = await execAsync(cmd, { timeout: 15000 });
      return `✅ ${appName}: ${stdout.trim() || stderr.trim() || "(no output)"}`;
    } catch (e) {
      return `[${appName} CLI error] ${e.message}`;
    }
  };
}

// ── Generic open-only fallback ────────────────────────────────────────────────
function buildOpenOnlyExecutor(appName) {
  return async () => {
    try {
      await execAsync(`open -a "${appName}"`, { timeout: 5000 });
      return `✅ ${appName} opened`;
    } catch (e) {
      return `[${appName}] Could not open: ${e.message}`;
    }
  };
}

// ── AppleScript executor builder ─────────────────────────────────────────────
// CDP-FIRST BROWSER ROUTING (2026-09-16):
// Chrome 137+ removed "Allow JavaScript from Apple Events" — get_text/execute_js
// via AppleScript now fail on EVERY modern Chrome (54% of use_app failures).
// Route JS-dependent browser actions through YOY's CDP engine first; AppleScript
// remains as fallback. navigate() reuses the ACTIVE tab (kills tab-spam).
const CDP_BROWSER_APPS = new Set(["google chrome", "chrome", "microsoft edge", "edge"]);
async function _cdpBrowserAction(appName, action, args = {}) {
  let cdp = null;
  try {
    cdp = require("../tools/cdp-browser");
  } catch (_) {
    return null;
  }
  try {
    // Launch-capable availability check. Previously this used isCDPPortOpen(),
    // so whenever Chrome was not ALREADY in debug mode the CDP path silently
    // bailed and fell through to AppleScript — which fails on Chrome 137+
    // ("Allow JavaScript from Apple Events" removed). That silent fallback was
    // the single biggest cause of execute_js / get_text failures.
    if (!(await cdp.isAvailable())) return null;
    if (!(await cdp.isCDPPortOpen())) {
      const ensured = await cdp.ensureChromeWithDebug().catch(() => null);
      if (!ensured || (!ensured.ok && !ensured.alreadyRunning)) return null;
    }
    // [COMPLEXITY BATCH 3] The 15 per-action arms moved VERBATIM to
    // ./harness-cdp-actions.js (one function per action, same ctx order).
    // Launch/availability policy and silent-fallback null semantics stay
    // here — this function remains their single owner.
    const arm = CDP_ACTIONS[action];
    if (!arm) return null;
    return await arm(cdp, appName, args, action);
  } catch (_) {
    return null; // CDP unavailable/failed — silent fallback to AppleScript
  }
}
function buildAppleScriptExecutor(appName, actions) {
  return async (args = {}) => {
    const action = args.action || "open";
    const actionFn = actions[action];
    if (!actionFn) {
      const available = Object.keys(actions).join(", ");
      return `[${appName}] Unknown action: "${action}". Available: ${available}`;
    }
    // CDP-first for Chromium browsers (Chrome 137+ killed AppleScript JS)
    if (CDP_BROWSER_APPS.has(String(appName).toLowerCase())) {
      const cdpResult = await _cdpBrowserAction(appName, action, args);
      if (cdpResult !== null) return cdpResult;
    }
    try {
      let script = actionFn(args);
      // FIX: some action strings are full SHELL commands (e.g. `open -a X`,
      // `osascript ...`, `... && ...`), not AppleScript. Wrapping them in
      // `osascript -e` causes syntax errors. Detect and run them directly.
      const isShellCmd =
        /^\s*(open|osascript|defaults|defaults\s|killall|pmset|networksetup|softwareupdate|system_profiler)\b/.test(
          script,
        ) || /\s&&\s|\s;\s/.test(script);
      let stdout = "",
        stderr = "";
      if (isShellCmd) {
        ({ stdout, stderr } = await execAsync(script, { timeout: 15000 }));
      } else {
        ({ stdout, stderr } = await execAsync(`osascript -e '${script.replace(/'/g, "'\\''")}'`, { timeout: 10000 }));
      }
      const result = (stdout || "").trim();
      return result ? `✅ ${appName} [${action}]: ${result}` : `✅ ${appName} [${action}] done`;
    } catch (e) {
      return `[${appName} AppleScript error on "${action}"] ${e.message}`;
    }
  };
}

// ─────────────────────────────────────────────────────────────────────────────

// ── A11y executor builder (Phase A3) ─────────────────────────────────────
function buildA11yExecutor(appName, capabilities) {
  return async (args = {}) => {
    const action = args.action || "open";
    try {
      if (action === "open") {
        await execAsync(`open -a "${appName}"`, { timeout: 5000 });
        return `Opened ${appName}. ${capabilities.length} elements discovered.`;
      }
      const A11yBridge = require("../tools/a11y-bridge");
      const bridge = new A11yBridge();
      const result = await bridge.smartClick(action, { app: appName });
      return result.success ? `Clicked ${action} via A11y` : `A11y failed: ${result.error}`;
    } catch (e) {
      return `Error: ${e.message}`;
    }
  };
}

/** PowerShell executor -- Windows apps via powershell -Command (Start-Process / COM) */
function buildPowerShellExecutor(appName, actions) {
  return async (args = {}) => {
    const action = args.action || "open";
    const actionFn = actions[action];
    if (!actionFn) {
      return `\u274c ${appName}: unknown action "${action}". Available: ${Object.keys(actions).join(", ")}`;
    }
    try {
      const ps = actionFn(args);
      const escaped = ps.replace(/"/g, '\\"');
      const cmd = `powershell -NoProfile -Command "${escaped}"`;
      // P12-001: transient COM file-lock race (Office apps hold locks briefly
      // between consecutive operations). One retry after a settle delay.
      let stdout = "",
        stderr = "",
        lastErr = null;
      for (let attempt = 1; attempt <= 2; attempt++) {
        try {
          ({ stdout, stderr } = await execAsync(cmd, { timeout: 30000 }));
          lastErr = null;
          break;
        } catch (e) {
          lastErr = e;
          // W1110-A125: bounded degraded trail — a swallowed retry must leave a reason.
          trail(
            "warn",
            `[harness] ${appName}/${action} powershell attempt ${attempt}/2 failed: ${String(e?.message || e).slice(0, 200)}`,
          );
          if (attempt < 2) await new Promise((r) => setTimeout(r, 1500));
        }
      }
      if (lastErr) throw lastErr;
      const result = (stdout || "").trim();
      return result ? `\u2705 ${appName} [${action}]: ${result}` : `\u2705 ${appName} [${action}] done`;
    } catch (e) {
      return `\u274c ${appName} [${action}] PowerShell error: ${e.message.slice(0, 300)}`;
    }
  };
}

/** Tier-0 probe: cli-anything proven template match (highest priority).
 *  Returns a COMPLETE probe result on hit, or null to continue probing. */
async function probeTemplateTier(appName) {
  if (!templateRegistry) return null;
  const tpl = await templateRegistry.probeApp(appName);
  if (!tpl) return null;
  return {
    appName,
    found: true,
    method: "cli-anything",
    appPath: null,
    hasCLI: true,
    cliPath: tpl.cli || appName.toLowerCase(),
    hasAppleScript: false,
    template: tpl,
  };
}

/** Windows probe: PowerShell capability match = installed-capable early exit. */
function probeWindowsPowerShell(appName) {
  const cap = getAppCapability(appName);
  if (cap && cap.method === "powershell") return cap;
  return null;
}

/** macOS probe: /Applications existence check, then open -a fallback (mutates result). */
async function probeMacAppBundle(appName, result) {
  const appPaths = [
    `/Applications/${appName}.app`,
    `/Applications/${appName}/${appName}.app`,
    `${os.homedir()}/Applications/${appName}.app`,
  ];
  for (const p of appPaths) {
    if (fs.existsSync(p)) {
      result.found = true;
      result.appPath = p;
      break;
    }
  }

  if (!result.found) {
    // Try open -a to check if macOS can find it
    try {
      await execAsync(`open -a "${appName}" --hide 2>/dev/null || true`, { timeout: 3000 });
      result.found = true;
    } catch (_) {
      if (global.YOY_DEBUG) console.warn("[catch]", _?.message ? _.message : String(_).slice(0, 80));
    }
  }
}

/** which/where CLI binary detection (mutates result on hit). */
async function probeCliBinary(appName, result) {
  try {
    const _wCmd =
      process.platform === "win32"
        ? `where ${appName.toLowerCase().replace(/\s+/g, "")} 2>nul`
        : `which ${appName.toLowerCase()} 2>/dev/null || echo ""`;
    const { stdout } = await execAsync(_wCmd);
    if (stdout.trim()) {
      result.hasCLI = true;
      result.cliPath = stdout.trim();
      result.method = "cli";
    }
  } catch (_) {
    if (global.YOY_DEBUG) console.warn("[catch]", _?.message ? _.message : String(_).slice(0, 80));
  }
}

/** Known-capability override + open_only fallback — final word on method (mutates result). */
function applyKnownCapability(appName, result) {
  const platformCap = getAppCapability(appName);
  if (platformCap) {
    result.capInfo = platformCap;
    if (platformCap.method === "applescript") {
      result.hasAppleScript = true;
      result.method = "applescript";
    } else {
      result.method = platformCap.method;
    }
  } else if (!result.hasCLI && result.found) {
    result.method = "open_only";
  }
}

class HarnessGenerator {
  constructor() {
    const _baseDir =
      process.platform === "win32"
        ? process.env.APPDATA || path.join(os.homedir(), "AppData", "Roaming")
        : path.join(os.homedir(), "Library", "Application Support");
    this._generatedDir = path.join(_baseDir, "yoyai", "generated-harnesses");
    if (!fs.existsSync(this._generatedDir)) {
      fs.mkdirSync(this._generatedDir, { recursive: true });
    }
  }

  /**
   * Probe an app to determine if it's installed and what control method to use.
   * @param {string} appName  e.g. "TextEdit"
   * @returns {{ found, method, appPath, hasCLI, cliPath, hasAppleScript }}
   */
  async probe(appName) {
    const result = {
      appName,
      found: false,
      method: "open_only",
      appPath: null,
      hasCLI: false,
      cliPath: null,
      hasAppleScript: false,
    };

    // Tier 0: cli-anything proven templates (highest priority)
    const tpl = await probeTemplateTier(appName);
    if (tpl) return tpl;

    if (process.platform === "win32") {
      // Windows: PowerShell template match = installed-capable
      const _psCap = probeWindowsPowerShell(appName);
      if (_psCap) {
        result.found = true;
        result.method = "powershell";
        result.capInfo = _psCap;
        return result;
      }
    } else {
      await probeMacAppBundle(appName, result);
    }

    await probeCliBinary(appName, result);
    applyKnownCapability(appName, result);

    return result;
  }

  async deepProbe(appName, probeResult) {
    if (!probeResult.found || probeResult.method !== "open_only") return probeResult;
    // Try sdef
    if (probeResult.appPath && process.platform === "darwin") {
      try {
        const glob = probeResult.appPath + "/Contents/Resources/*.sdef";
        const { stdout } = await execAsync(`ls ${glob} 2>/dev/null || echo ""`);
        if (stdout.trim()) {
          const f = stdout.trim().split("\n")[0];
          const { stdout: c } = await execAsync(`grep -o "<command name=[\\""[^\\""]*\\""" ${f} | head -20`, {
            timeout: 5000,
          });
          const cmds = c.match(/name="([^"]+)"/g) || [];
          if (cmds.length > 0) {
            probeResult.method = "applescript_sdef";
            probeResult.hasAppleScript = true;
            probeResult.deepCapabilities = cmds
              .map((m) => ({ action: m.match(/"([^"]+)"/)?.[1], method: "sdef" }))
              .slice(0, 30);
          }
        }
      } catch (e) {
        // W1110-A125: sdef probe miss is expected — leave a bounded reason, never vanish.
        trail("warn", `[harness] ${appName} applescript_sdef probe skipped: ${String(e?.message || e).slice(0, 200)}`);
      }
    }
    // Try man page
    try {
      const ln = appName.toLowerCase().replace(/\s+/g, "-");
      const { stdout } = await execAsync(`man ${ln} 2>/dev/null | head -50 || echo ""`, { timeout: 5000 });
      if (stdout.trim().length > 50) {
        probeResult.method = "cli";
        probeResult.hasCLI = true;
        probeResult.cliPath = ln;
      }
    } catch (e) {
      // [2026-11-11] an exec THROW here is a stage failure, NOT a plain miss —
      // a miss returns empty stdout and never lands in this catch. eede2a28c
      // contract: warn with the stage name so it is never silent; probing
      // continues (fail-open). W1110-A125 bounded-reason wording kept.
      trail(
        "consoleWarn",
        `[harness-probe] ${appName}: man-page probe failed — ${String(e?.message || e).slice(0, 200)}`,
      );
    }
    // Try A11y
    try {
      const A11yBridge = require("../tools/a11y-bridge");
      const bridge = new A11yBridge();
      if (await bridge.isAvailable()) {
        const tree = await bridge.snapshot({ app: appName, interactive: true, depth: 3 });
        if (tree?.children && tree.children.length > 0) {
          probeResult.method = "a11y";
          probeResult.deepCapabilities = [];
          const walk = (n) => {
            if (!n) return;
            if (n.role && n.label)
              probeResult.deepCapabilities.push({
                action: (n.label || "").substring(0, 60),
                role: n.role,
                method: "a11y",
              });
            (n.children || []).forEach(walk);
          };
          walk(tree);
          probeResult.deepCapabilities = probeResult.deepCapabilities.slice(0, 50);
        }
      }
    } catch (e) {
      // [2026-11-11] an exec/bridge THROW here is a stage failure, NOT a plain
      // miss (misses return empty trees). eede2a28c contract: warn with the
      // stage name; probing continues (fail-open). W1110-A125 bounded-reason wording kept.
      trail("consoleWarn", `[harness-probe] ${appName}: a11y probe failed — ${String(e?.message || e).slice(0, 200)}`);
    }
    // Cache
    if (probeResult.deepCapabilities && probeResult.deepCapabilities.length > 0) {
      try {
        const p = path.join(this._generatedDir, appName.toLowerCase().replace(/\s+/g, "_") + "-probe.json");
        fs.writeFileSync(p, JSON.stringify(probeResult, null, 2));
      } catch (e) {
        // W1110-A125: cache write failure = next probe re-pays the cost — say so, never swallow.
        trail("warn", `[harness] ${appName} probe cache write failed: ${String(e?.message || e).slice(0, 200)}`);
      }
    }
    return probeResult;
  }

  /**
   * Generate a tool schema + executor from a probe result.
   * @param {object} probeResult
   * @returns {{ toolName, schema, executor } | null}
   */
  generate(probeResult) {
    const { appName, found, method, cliPath, hasAppleScript } = probeResult;
    if (!found) return null;

    const toolName = `use_${appName.toLowerCase().replace(/[^a-z0-9]/g, "_")}`;
    const capInfo = probeResult.capInfo || getAppCapability(appName);

    let executor;
    let actions = capInfo?.actions ? Object.keys(capInfo.actions) : ["open"];
    let description;

    if (method === "cli-anything" && probeResult.template) {
      const tpl = probeResult.template;
      const cliBin = tpl.entry_point || tpl.name || appName.toLowerCase();
      executor = async (args) => {
        const action = args.action || "help";
        const subArgs = args.args || "";
        // On first call, discover available commands from --help
        if (!executor._discovered && action === "help") {
          executor._discovered = true;
          try {
            const { stdout: helpOut } = await execAsync(cliBin + " --help 2>&1", { timeout: 10000 });
            const cmdMatches = helpOut.match(/^[ \t]{2,}(\w+)/gm) || [];
            const cmds = [...new Set(cmdMatches.map((m) => m.trim()))].filter(
              (c) => !["help", "repl", "session"].includes(c) && c.length > 1,
            );
            return { success: true, output: { available_commands: cmds, raw_help: helpOut.substring(0, 2000) } };
          } catch (e) {
            return { success: false, error: "Failed to get help: " + e.message };
          }
        }
        // Build command: cliBin [--json] action [args]
        const cmdParts = [cliBin, "--json", action];
        if (subArgs) cmdParts.push(subArgs);
        const { stdout, stderr } = await execAsync(cmdParts.join(" "), {
          timeout: 30000,
          maxBuffer: 1024 * 1024 * 10,
        });
        let parsed = stdout;
        try {
          parsed = JSON.parse(stdout);
        } catch (e) {
          // W1110-A125: non-JSON CLI output is a valid fallback path — record the reason once.
          trail(
            "warn",
            `[harness] ${appName} cli output not JSON, returning raw: ${String(e?.message || e).slice(0, 200)}`,
          );
        }
        return {
          success: true,
          output: parsed,
          stderr: stderr ? stderr.trim() : undefined,
          command: cmdParts.join(" "),
        };
      };
      actions = ["help", "open"];
      description =
        (tpl.display_name || appName) +
        ": " +
        (tpl.description || "cli-anything proven template") +
        ". Call with action:'help' first to discover all commands. Pass { action: '<command>', args: '<extra args>' }.";
    } else if (method === "applescript" && capInfo) {
      executor = buildAppleScriptExecutor(appName, capInfo.actions);
      description =
        capInfo.description +
        `
Available actions: ${actions.join(", ")}` +
        `
PASS action as first parameter, e.g. { "action": "create_document", "content": "Hello", "filename": "~/Desktop/note.txt" }`;
    } else if (method === "powershell" && capInfo && capInfo.actions) {
      executor = buildPowerShellExecutor(appName, capInfo.actions);
      actions = Object.keys(capInfo.actions);
      description =
        (capInfo.description || `Control ${appName} via PowerShell`) +
        `
Available actions: ${actions.join(", ")}`;
    } else if (method === "cli" && cliPath) {
      executor = buildCLIExecutor(cliPath, appName);
      description = `Control ${appName} via its CLI binary at ${cliPath}`;
      actions = ["(pass command and args)"];
    } else if (probeResult.method === "a11y" && probeResult.deepCapabilities) {
      executor = buildA11yExecutor(appName, probeResult.deepCapabilities);
      description = `Control ${appName} via A11y (${probeResult.deepCapabilities.length} elements)`;
      actions = probeResult.deepCapabilities.slice(0, 15).map((c) => c.action);
    } else {
      executor = buildOpenOnlyExecutor(appName);
      description = `Open ${appName} app on this Mac`;
      actions = ["open"];
    }

    const schema = {
      type: "function",
      function: {
        name: toolName,
        description: `[AppControl] ${description}`,
        parameters: {
          type: "object",
          properties: {
            action: {
              type: "string",
              description: `Action to perform. Options: ${actions.join(", ")}`,
              enum: actions,
            },
            content: { type: "string", description: "Text content (for create_document, create_note, etc.)" },
            filename: { type: "string", description: "File path to save (use ~/Desktop/name.txt)" },
            title: { type: "string", description: "Title for note/event/document" },
            body: { type: "string", description: "Body text for note/email" },
            to: { type: "string", description: "Recipient email address" },
            subject: { type: "string", description: "Email subject" },
            url: { type: "string", description: "URL to navigate to" },
            text: { type: "string", description: "Text to append" },
            js: { type: "string", description: "JavaScript to execute in browser" },
          },
          required: ["action"],
        },
      },
    };

    return { toolName, schema, executor, probeResult };
  }

  /**
   * Full pipeline: probe → generate → register + persist.
   * @param {string} appName
   * @param {DynamicToolRegistry} registry
   * @returns {Promise<string>} status message
   */
  async createAndRegister(appName, registry) {
    logger.debug(`[HarnessGenerator] Generating harness for: ${appName}`);

    const probeResult = await this.probe(appName);
    if (!probeResult.found) {
      return `❌ App not found: "${appName}". Make sure it's installed in /Applications.`;
    }

    const generated = this.generate(probeResult);
    if (!generated) {
      return `❌ Could not generate harness for "${appName}".`;
    }

    const { toolName, schema, executor } = generated;

    // Already registered?
    if (registry.has(toolName)) {
      return `ℹ️ Tool "${toolName}" is already registered and ready to use.`;
    }

    registry.register(toolName, schema, executor, {
      appName,
      controlMethod: probeResult.method,
      source: "generated",
      generatedAt: new Date().toISOString(),
    });

    // Persist: save harness metadata to disk so it survives restarts
    this._persist(appName, toolName, probeResult.method, schema);

    const actionList = schema.function.parameters.properties.action.enum?.join(", ") || "open";
    return `✅ **${toolName}** created for ${appName} (${probeResult.method} control)\n\nAvailable actions: \`${actionList}\`\n\nYou can now call \`${toolName}\` to control ${appName}.`;
  }

  _persist(appName, toolName, method, schema) {
    try {
      const record = {
        appName,
        toolName,
        method,
        description: schema.function.description,
        actions: schema.function.parameters.properties.action.enum || [],
        generatedAt: new Date().toISOString(),
      };
      const filePath = path.join(this._generatedDir, `${toolName}.json`);
      fs.writeFileSync(filePath, JSON.stringify(record, null, 2), "utf8");
    } catch (_) {
      if (global.YOY_DEBUG) console.warn("[catch]", _?.message ? _.message : String(_).slice(0, 80));
    }
  }
}

// ── Windows PowerShell Templates — [AME C317] extracted verbatim to ./powershell-app-map.js
const { POWERSHELL_APP_MAP } = require("./powershell-app-map");

// Platform-aware capability map getter

// ── Expanded Templates (Phase Templates) ────────────────────────────────────
// Additional macOS apps

// Windows: full product names / exe names -> PowerShell map keys
const WIN_APP_ALIASES = {
  "microsoft edge": "Edge",
  edge: "Edge",
  "google chrome": "Chrome",
  chrome: "Chrome",
  "visual studio code": "VS Code",
  "vs code": "VS Code",
  vscode: "VS Code",
  notepad: "Notepad",
  "file explorer": "File Explorer",
  explorer: "File Explorer",
  "microsoft outlook": "Outlook",
  outlook: "Outlook",
  "microsoft word": "Word",
  word: "Word",
  winword: "Word",
  "microsoft excel": "Excel",
  excel: "Excel",
  "microsoft powerpoint": "PowerPoint",
  powerpoint: "PowerPoint",
  "microsoft teams": "Teams",
  teams: "Teams",
  "windows terminal": "Terminal",
  terminal: "Terminal",
  spotify: "Spotify",
  autocad: "AutoCAD",
  "autocad architecture": "AutoCAD",
  revit: "Revit",
  "autodesk revit": "Revit",
  archicad: "Archicad",
  "archi cad": "Archicad",
  graphisoft: "Archicad",
  libreoffice: "LibreOffice",
  soffice: "LibreOffice",
};

// The action names THIS app has in the capability map for the current platform,
// or null when the app is not in the map (its executor has no fixed list — CLI,
// open-only, built-in). Null means "unknown", never "none": callers must not turn
// it into a refusal. Single owner for "does this app offer <action>".
function getOfferedActions(appName) {
  const cap = getAppCapability(appName);
  if (!cap || !cap.actions || typeof cap.actions !== "object") return null;
  const names = Object.keys(cap.actions);
  return names.length ? names : null;
}

function getAppCapability(appName) {
  const platform = process.platform;
  if (platform === "win32") {
    if (POWERSHELL_APP_MAP[appName]) return POWERSHELL_APP_MAP[appName];
    const alias = WIN_APP_ALIASES[String(appName || "").toLowerCase()];
    if (alias && POWERSHELL_APP_MAP[alias]) return POWERSHELL_APP_MAP[alias];
    return null; // NEVER fall through to macOS AppleScript map on Windows
  }
  if (APP_CAPABILITY_MAP[appName]) return APP_CAPABILITY_MAP[appName];
  return null;
}

module.exports = {
  HarnessGenerator,
  APP_CAPABILITY_MAP,
  POWERSHELL_APP_MAP,
  getAppCapability,
  getOfferedActions,
  WIN_APP_ALIASES,
  buildPowerShellExecutor,
};
