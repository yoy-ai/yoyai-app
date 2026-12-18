/**
 * YOY AppControl — executor builders family (extracted verbatim from index.js, C566)
 * ─────────────────────────────────────────────────────────────────────────────
 * AppleScript / PowerShell / open-only executors. All of them are just exec()
 * under the hood with different command strings.
 *
 * NOT here: _buildCLIExecutor — it stays in index.js because
 * cli-executor-universal-params.test.js source-pins that function to that file.
 *
 * W3 a11y bridge: _sharedA11yBridge is a lazy singleton owned by THIS module.
 * getSharedA11yBridge() is not imported anywhere else — it is only used by
 * _buildOpenOnlyExecutor below.
 * ─────────────────────────────────────────────────────────────────────────────
 */
const { exec } = require("child_process");
const { promisify } = require("util");
const execAsync = promisify(exec);

/** AppleScript executor — runs via osascript CLI (same exec engine) */
function _buildAppleScriptExecutor(appName, actions) {
  return async (args = {}) => {
    const action = args.action || "open";
    const actionFn = actions[action];
    if (!actionFn) {
      return `❌ ${appName}: unknown action "${action}". Available: ${Object.keys(actions).join(", ")}`;
    }
    try {
      const script = actionFn(args);
      const escaped = script.replace(/'/g, "'\\''");
      const { stdout, stderr } = await execAsync(`osascript -e '${escaped}'`, { timeout: 12000, windowsHide: true });
      const result = (stdout || "").trim();
      return result ? `✅ ${appName} [${action}]: ${result}` : `✅ ${appName} [${action}] done`;
    } catch (e) {
      return `❌ ${appName} [${action}] AppleScript error: ${e.message.slice(0, 300)}`;
    }
  };
}

/** Open-only fallback — cross-platform, works for any installed app */
/** PowerShell executor -- Windows apps via powershell -Command (Start-Process / COM) */
function _buildPowerShellExecutor(appName, actions) {
  return async (args = {}) => {
    const action = args.action || "open";
    const actionFn = actions[action];
    if (!actionFn) {
      return `\u274c ${appName}: unknown action "${action}". Available: ${Object.keys(actions).join(", ")}`;
    }
    try {
      const ps = actionFn(args);
      const escaped = ps.replace(/"/g, '\\"');
      const { stdout, stderr } = await execAsync(`powershell -NoProfile -Command "${escaped}"`, {
        timeout: 15000,
        windowsHide: true,
      });
      const result = (stdout || "").trim();
      return result ? `\u2705 ${appName} [${action}]: ${result}` : `\u2705 ${appName} [${action}] done`;
    } catch (e) {
      return `\u274c ${appName} [${action}] PowerShell error: ${e.message.slice(0, 300)}`;
    }
  };
}

// ─────────────────────────────────────────────────────────────────────────
// W3 — shared A11y bridge (lazy singleton, platform-aware)
// ─────────────────────────────────────────────────────────────────────────
let _sharedA11yBridge = null;
function getSharedA11yBridge() {
  if (_sharedA11yBridge !== null) return _sharedA11yBridge;
  try {
    const mod =
      process.platform === "win32" ? require("../tools/a11y-bridge-windows") : require("../tools/a11y-bridge");
    const Ctor = mod.A11yBridge || mod.Bridge || null;
    _sharedA11yBridge = Ctor ? new Ctor({}) : null;
  } catch (_) {
    _sharedA11yBridge = null;
  }
  return _sharedA11yBridge;
}

// ─────────────────────────────────────────────────────────────────────────
// Open-only executor — action handlers extracted as single owners
// (CC refactor: the dispatcher stays thin; each handler owns one action)
// ─────────────────────────────────────────────────────────────────────────

/** OS-level lifecycle — open/launch/focus → start|open -a; quit/close → taskkill|osascript quit */
async function _openOnlyLifecycle(appName, action, isWin, exec) {
  if (action === "quit" || action === "close") {
    const cmd = isWin
      ? `taskkill /IM "${appName}.exe" /F`
      : `osascript -e 'tell application "${appName.replace(/'/g, "\\'")}" to quit'`;
    await exec(cmd, { timeout: 5000, windowsHide: true });
    return `✅ ${appName} closed`;
  }
  const cmd = isWin ? `start "" "${appName}"` : `open -a "${appName}"`;
  await exec(cmd, { timeout: 5000, windowsHide: true });
  return `✅ ${appName} opened`;
}

/** A11y availability gate — returns an ❌ string when the bridge can't drive the app, else null */
async function _openOnlyA11yGate(appName, action, bridge) {
  if (!bridge || typeof bridge.isAvailable !== "function") {
    return `❌ ${appName}: action "${action}" needs desktop automation, but no a11y bridge is available on this platform.`;
  }
  const ok = await bridge.isAvailable();
  if (!ok) {
    const hint = typeof bridge.getPermissionHint === "function" ? bridge.getPermissionHint() : "";
    return `❌ ${appName}: a11y unavailable${hint ? ` — ${hint}` : ""}`;
  }
  return null;
}

/** click — resolve a plain-word description via smartClick */
async function _openOnlyClick(appName, args, bridge) {
  const desc = args.description || args.text || args.label || args.name;
  if (!desc) return `❌ click needs a "description" (what to click, in plain words).`;
  const r = await bridge.smartClick(desc, { app: appName });
  return `✅ ${appName} clicked "${desc}"${r ? ` — ${String(r).slice(0, 200)}` : ""}`;
}

/** type — by ref when given, else resolve description → element ref, then type */
async function _openOnlyType(appName, args, bridge) {
  const text = args.text !== undefined ? args.text : args.content;
  if (text === undefined) return `❌ type needs "text".`;
  if (args.ref) {
    await bridge.type(args.ref, String(text), { app: appName });
    return `✅ ${appName} typed into @${args.ref}`;
  }
  const desc = args.description || args.label || args.name;
  if (!desc) return `❌ type needs either a "ref" or a "description" of the target field.`;
  const el = await bridge.findElement(desc, { app: appName });
  const ref = el && (el.ref || el["@ref"]);
  if (!ref) return `❌ ${appName}: no element found for "${desc}".`;
  await bridge.type(ref, String(text), { app: appName });
  return `✅ ${appName} typed ${String(text).length} chars into "${desc}"`;
}

/** find — locate one element and report role/label/ref */
async function _openOnlyFind(appName, args, bridge) {
  const desc = args.description || args.text || args.name;
  if (!desc) return `❌ find needs a "description".`;
  const el = await bridge.findElement(desc, { app: appName });
  return el
    ? `✅ ${appName}: found ${el.role || "element"} "${el.label || el.title || desc}"${el.ref ? ` (@${el.ref})` : ""}`
    : `❌ ${appName}: nothing found for "${desc}".`;
}

/** read / snapshot / get_text / get_state — structured UI dump via the bridge */
async function _openOnlySnapshot(appName, bridge) {
  const snap = await bridge.snapshot({ app: appName, interactive: true });
  const nodes = Array.isArray(snap) ? snap : (snap && snap.nodes) || [];
  const interactive = nodes.filter((n) => n && (n.ref || n["@" + "ref"]));
  const head = interactive.slice(0, 40).map((n) => {
    const role = n.role || "?";
    const label = String(n.label || n.title || n.value || "").slice(0, 60);
    return `- [${role}] ${label}${n.ref ? ` (@${n.ref})` : ""}`;
  });
  return [
    `✅ ${appName} UI snapshot — ${nodes.length} elements (${interactive.length} interactive):`,
    ...head,
    interactive.length > 40 ? `… +${interactive.length - 40} more` : "",
    `Next: use click/type with a "description", or find to locate an element.`,
  ]
    .filter(Boolean)
    .join("\n");
}

function _buildOpenOnlyExecutor(appName, opts = {}) {
  // W3: open-only is now "open + a11y hand-off". open/quit/close/focus stay
  // OS-level; every other action drives the app through the shared A11y
  // bridge (findElement / smartClick / type / snapshot) — this removes the
  // G1 dead end for apps with no harness and no CLI.
  const bridge = opts.bridge !== undefined ? opts.bridge : getSharedA11yBridge();
  const exec = opts.exec !== undefined ? opts.exec : execAsync;

  return async (args = {}) => {
    const action = args.action || "open";
    const isWin = process.platform === "win32";
    try {
      // ── OS-level lifecycle actions ─────────────────────────────────────
      if (action === "open" || action === "launch" || action === "focus" || action === "quit" || action === "close") {
        return await _openOnlyLifecycle(appName, action, isWin, exec);
      }

      // ── Everything else: a11y hand-off (rung 5) ────────────────────────
      const gateErr = await _openOnlyA11yGate(appName, action, bridge);
      if (gateErr) return gateErr;

      if (action === "click") return await _openOnlyClick(appName, args, bridge);
      if (action === "type") return await _openOnlyType(appName, args, bridge);
      if (action === "find") return await _openOnlyFind(appName, args, bridge);
      return await _openOnlySnapshot(appName, bridge);
    } catch (e) {
      return `❌ ${appName}: ${String(e && e.message ? e.message : e).slice(0, 200)}`;
    }
  };
}

module.exports = {
  _buildAppleScriptExecutor,
  _buildPowerShellExecutor,
  getSharedA11yBridge,
  _buildOpenOnlyExecutor,
};
