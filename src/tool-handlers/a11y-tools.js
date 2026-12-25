/**
 * A11y / Perception Tools Mixin
 * Extracted from tool-executor.js — Wave 3 split phase 2
 * Methods: _runTool, _getAIAssistantModule, _perceive, _desktopAgent,
 *          _getOpenAIKey, _a11ySnapshot, _a11yFind, _a11yClick,
 *          _countElements, _formatTreeForAI
 */

const boundary = require("../runtime/util/boundary-fs");
const { spawn } = require("child_process");
const path = require("path");
let logger;
try {
  logger = require("../runtime/logger");
} catch (e) {
  // optional: logger module unavailable — console fallback is the expected degrade for this mixin
  logger = console;
}
// Mixin-local path resolver (Wave-3 split: tool-executor.js scope not visible here)
let getPath;
try {
  ({ getPath } = require("../runtime/paths"));
} catch (e) {
  // optional: runtime/paths module unavailable — null resolver triggers per-call path fallbacks
  getPath = () => null;
}
// [2026-11-13] Screen-bounds preflight: a11y coordinates can point off-screen
// (Azure "Add a platform" dropdown rendered options at -9700,-9952 — clicks
// silently no-op'd). Refuse out-of-bounds coords BEFORE the mouse moves.
const screenBounds = require("../tools/screen-bounds.js");

// ── Helper: Run another tool by name (for cross-tool calls) ──────
// Single owner for every failure envelope this mixin returns: one shape, one place.
// Before: 11 hand-written multi-line `{ success: false, ... }` literals, so a new
// field (e.g. `source`) had to be added at each site and the shapes could drift.
const _fail = (error, extra) => ({ success: false, error, ...(extra || {}) });

// ── Single-owner installers: one method family per function ──────────
// (debt L52) applyA11yMixin accreted 16 families into one 448-line body;
// each _install* now owns exactly one family. Bodies moved verbatim.

function _installRunTool(ToolExecutor) {
  ToolExecutor.prototype._runTool = async function (toolName, args) {
    try {
      return await this.executeTool(toolName, args);
    } catch (e) {
      logger.debug(`[ToolExecutor] _runTool(${toolName}) error:`, e.message);
      return null;
    }
  };
}

function _installAIAssistantModule(ToolExecutor) {
  /**
   * Get AI assistant module instance from main process globals.
   * Modules are initialised in main.js and attached to global.
   */
  ToolExecutor.prototype._getAIAssistantModule = function (name) {
    const modules = {
      emailIntelligence: global.emailIntelligence,
      draftEngine: global.draftEngine,
      calendarIntelligence: global.calendarIntelligence,
      approvalGateway: global.approvalGateway,
    };
    const mod = modules[name];
    if (!mod) {
      console.warn(
        `[ToolExecutor] AI Assistant module "${name}" not available — email/calendar AI may not be configured`,
      );
    }
    return mod || null;
  };
}
// A11Y BRIDGE METHODS — macOS Accessibility Tree
// ── Perception: Unified screen understanding ────────────────────────────

function _installPerceive(ToolExecutor) {
  ToolExecutor.prototype._perceive = async function (args) {
    if (!this._perceptionRouter) {
      // Fallback: use a11y directly if perception router unavailable
      if (this._a11yBridge) {
        return await this._a11ySnapshot(args);
      }
      return _fail("Screen perception unavailable. Try take_screenshot for raw image.", { source: "none" });
    }

    // Inject the user's API key for vision if available
    if (this._visionClient && !this._visionClient.isConfigured()) {
      const apiKey = process.env.OPENAI_API_KEY || this._getOpenAIKey();
      if (apiKey) this._visionClient.setApiKey(apiKey);
    }

    try {
      const result = await this._perceptionRouter.perceive({
        description: args.description,
        app: args.app,
        forceRefresh: args.forceRefresh || false,
      });
      return result;
    } catch (e) {
      return _fail(`Perception failed: ${e.message}`, { source: "error" });
    }
  };
}

function _installDesktopAgent(ToolExecutor) {
  ToolExecutor.prototype._desktopAgent = async function (args) {
    if (!this._desktopAgentInstance) {
      const { DesktopAgent } = require("../runtime/autoloop/desktop-agent");
      this._desktopAgentInstance = new DesktopAgent({
        toolExecutor: this,
        a11yBridge: this._a11yBridge || null,
        takeScreenshot: () => this._takeScreenshot(),
        logger: this.logger || console,
        visionClient: this._visionClient || null,
      });
      // Wire API key if available
      const apiKey = process.env.OPENAI_API_KEY || this._getOpenAIKey();
      if (apiKey) this._desktopAgentInstance.setApiKey(apiKey);
    }

    if (!args.task) {
      return _fail('No task specified. Provide a "task" parameter describing what to do.');
    }

    return await this._desktopAgentInstance.startTask({
      task: args.task,
      maxSteps: args.maxSteps || 15,
      perceiveFirst: args.perceiveFirst !== false,
    });
  };
}

function _installOpenAIKey(ToolExecutor) {
  ToolExecutor.prototype._getOpenAIKey = function () {
    // Try to get the user's OpenAI key from the config
    try {
      const configPath = getPath("config", this.dataDir);
      if (boundary.exists(configPath)) {
        const config = JSON.parse(boundary.read(configPath, "utf8"));
        return config.openaiApiKey || config.apiKey || null;
      }
    } catch {
      // optional: unreadable/corrupt config — null key is a valid answer, callers handle absence
    }
    return null;
  };
}

function _installTccDoctor(ToolExecutor) {
  // ── P4-TCC-AUTODOCTOR (2026-09-25): self-heal on TCC block ─────────────
  // When a11y is TCC-blocked, auto-spawn `npm run permissions` (the guided
  // permissions-doctor) ONCE per app session — detached, non-blocking, so
  // the user gets the fix dialog immediately instead of a dead-end error.
  ToolExecutor.prototype._autoRunPermissionDoctor = function (reason) {
    if (this._tccDoctorFired) return; // once per session
    this._tccDoctorFired = true;
    try {
      const root = path.join(__dirname, "..", "..");
      const child = spawn("/bin/bash", ["-lc", "npm run permissions"], {
        cwd: root,
        detached: true,
        stdio: "ignore",
      });
      // W69: the surrounding try/catch cannot catch an async 'error' event.
      child.on("error", (e) => {
        logger.warn("[A11yDoctor] permissions-doctor spawn error: " + (e && e.message));
      });
      child.unref();
      (logger.info || logger.log).call(
        logger,
        "[A11yDoctor] TCC blocked (" +
          (reason || "snapshot") +
          ") — permissions-doctor launched (pid " +
          child.pid +
          ")",
      );
    } catch (e) {
      logger.warn("[A11yDoctor] failed to launch permissions-doctor: " + e.message);
    }
  };
}

function _installA11ySnapshot(ToolExecutor) {
  ToolExecutor.prototype._a11ySnapshot = async function (args) {
    if (!this._a11yBridge) {
      return _fail("A11y Bridge not available (requires macOS with Accessibility permissions).", {
        fallback: "Use take_screenshot + mouse_click for visual targeting.",
      });
    }
    const available = await this._a11yBridge.isAvailable();
    if (!available) {
      return _fail("a11y-tree helper not found or not executable.", {
        fallback: "Use take_screenshot + mouse_click for visual targeting.",
      });
    }
    const tree = await this._a11yBridge.snapshot({
      app: args.app,
      depth: args.depth || 5,
      interactive: args.interactive,
      forceRefresh: args.forceRefresh === true, // [W26] opt-in fresh scan
    });
    if (!tree) {
      if (this._a11yBridge?.tccBlocked) {
        this._autoRunPermissionDoctor("a11y_snapshot"); // P4: self-heal
        return {
          success: false,
          error:
            "macOS Accessibility permission is BLOCKED for the YOY helper. One-time guided fix: run 'npm run permissions' (auto-opens the exact Settings pane and confirms when granted). Manual: System Settings → Privacy & Security → Accessibility → enable yoyai/a11y-tree.",
          fallback: "Use take_screenshot + mouse_click for visual targeting.",
        };
      }
      return {
        success: false,
        error:
          "Failed to get accessibility tree. The app may not support accessibility, or YOY needs Accessibility permission in System Settings > Privacy & Security > Accessibility.",
        fallback: "Use take_screenshot + mouse_click for visual targeting.",
      };
    }
    const elementCount = this._countElements(tree);
    const formatted = this._formatTreeForAI(tree, 0);
    return {
      success: true,
      elements: elementCount,
      tree: formatted,
      message:
        "Got " +
        elementCount +
        " UI elements from " +
        (args.app || "frontmost app") +
        ". Use a11y_click with a description to interact.",
    };
  };
}

function _installA11yRecord(ToolExecutor) {
  // W37: record user actions (delegates to bridge)
  ToolExecutor.prototype._a11yRecord = async function (args) {
    if (!this._a11yBridge) return { success: false, error: "a11y bridge unavailable (macOS only)" };
    const secs = Math.min(Math.max(Number(args && args.seconds) || 10, 1), 300);
    const r = await this._a11yBridge.record(secs);
    return { success: !!(r && r.ok), recording: r, hint: "Store the events array; pass to a11y_replay" };
  };
}

function _installA11yReplay(ToolExecutor) {
  // W37: replay recorded actions
  ToolExecutor.prototype._a11yReplay = async function (args) {
    if (!this._a11yBridge) return { success: false, error: "a11y bridge unavailable (macOS only)" };
    const evts = (args && args.events) || [];
    if (!Array.isArray(evts) || evts.length === 0)
      return { success: false, error: "events array required (from a11y_record)" };
    const r = await this._a11yBridge.replay(evts);
    return { success: !!(r && r.ok), replay: r };
  };
}

function _installRefRemember(ToolExecutor) {
  // [P19-005 2026-10-26 STALE-REF GUARD] a11y refs (@eN) are POSITIONAL: they
  // are indexes into the snapshot of the moment they were issued. If the window
  // repaints between find and act, the same ref can resolve to a DIFFERENT
  // element - the old code clicked it silently. We now remember what each ref
  // meant and refuse the action when identity drifts.
  ToolExecutor.prototype._a11yRefRemember = function (entry) {
    if (!entry || typeof entry.ref !== "string" || !entry.ref) return;
    if (!this._a11yRefRegistry) this._a11yRefRegistry = new Map();
    const map = this._a11yRefRegistry;
    // FAIL-CLOSED-P19-007b: refresh insertion order so the 200-cap below
    // evicts the TRUE least-recently-used ref. Map.set() on an existing key
    // updates the value but KEEPS the original insertion position, so a hot
    // ref that is re-seen would keep its old slot and get evicted first.
    map.delete(entry.ref);
    map.set(entry.ref, {
      ref: entry.ref,
      label: entry.label || entry.name || null,
      role: entry.role || null,
      at: Date.now(),
    });
    // Refs go stale fast; keep only the most recent 200.
    while (map.size > 200) {
      const oldest = map.keys().next();
      if (oldest.done) break;
      map.delete(oldest.value);
    }
  };
}

function _installRefVerify(ToolExecutor) {
  ToolExecutor.prototype._a11yRefVerify = async function (ref, args) {
    const map = this._a11yRefRegistry;
    const entry = map ? map.get(ref) : null;
    if (!entry) {
      return {
        ok: false,
        error: 'Unknown ref "' + ref + '": no a11y_find/find_elements result for it in this session.',
        hint: "Run a11y_find or find_elements and use the ref it returns in the SAME turn.",
      };
    }
    const probe = entry.label || (typeof args?.description === "string" ? args.description : "");
    // FAIL-CLOSED-P19-007 [2026-10-27] a11y refs are POSITIONAL. If the
    // cached ref has no label AND the caller passed no description, there is
    // no identity to re-resolve, so we cannot prove the ref still points at
    // the same element. Returning ok:true here let the click proceed blind -
    // that is exactly how the wrong element gets hit. Refuse instead.
    if (!probe) {
      return {
        ok: false,

        freshRef: null,
      };
    }

    let fresh = null;
    try {
      fresh = await this._a11yBridge.findElement(probe, { app: args?.app });
    } catch (_) {
      // expected: probe findElement failure means the ref is stale — surfaced via the stale-ref error return below
      fresh = null;
    }
    if (!fresh) {
      return {
        ok: false,
        error:
          'Ref "' +
          ref +
          '" (' +
          (entry.label || entry.role || "unknown") +
          ") is stale: that element is no longer on screen.",
        hint: "The window changed. Re-run a11y_find/find_elements for a fresh ref.",
      };
    }
    if (fresh.ref !== ref) {
      return {
        ok: false,
        error:
          'Ref "' +
          ref +
          '" is stale: "' +
          probe +
          '" now resolves to "' +
          fresh.ref +
          '". Refusing to click the wrong element.',
        freshRef: fresh.ref,
        hint: 'Retry with ref "' + fresh.ref + '".',
      };
    }
    return { ok: true, entry };
  };
}

function _installA11yFind(ToolExecutor) {
  ToolExecutor.prototype._a11yFind = async function (args) {
    if (!this._a11yBridge) {
      return _fail("A11y Bridge not available.", { fallback: "Use take_screenshot to visually locate elements." });
    }
    // [W19 2026-10-17 AX-WAIT] Apps mid-launch render elements progressively.
    // One-shot findElement() fails instantly on a still-loading window and
    // agents used to die right there. timeoutMs (default 0 = legacy one-shot,
    // recommended 2000-3000) polls until the element appears or timeout.
    const waitMs = Math.max(0, Math.min(parseInt(args.timeoutMs, 10) || 0, 10000));
    const t0 = Date.now();
    let element = await this._a11yBridge.findElement(args.description, {
      app: args.app,
    });
    if (!element && waitMs > 0) {
      while (!element && Date.now() - t0 < waitMs) {
        await new Promise((r) => setTimeout(r, 250));
        // [W26] forceRefresh: polling exists to see NEW elements appear — a
        // cached tree would make every poll return the same stale answer and
        // the loop would spin to timeout without ever seeing the element.
        element = await this._a11yBridge.findElement(args.description, {
          app: args.app,
          forceRefresh: true,
        });
      }
    }
    if (!element && this._a11yBridge?.tccBlocked) {
      this._autoRunPermissionDoctor("a11y_find"); // P4: self-heal
    }
    if (!element) {
      // [P3-101 2026-10-30 MEASURED-MISS] The tree this miss was computed from is
      // already in hand — measure it and name the labels that DO exist instead
      // of sending the agent away to snapshot the same screen itself. Fleet
      // evidence: five a11y_find misses in 2 minutes, one re-guess each.
      const miss =
        typeof this._a11yBridge.measuredMiss === "function"
          ? await this._a11yBridge.measuredMiss(args.description, { app: args.app })
          : null;
      const waited = waitMs > 0 ? " (waited " + (Date.now() - t0) + "ms)" : "";
      const measured = miss?.text ? ". On screen right now: " + miss.text : "";
      return _fail('Element not found: "' + args.description + '"' + waited + measured, {
        hint: miss?.hint || "Try a11y_snapshot first to see all available elements.",
        fallback: "Use take_screenshot to visually locate the element.",
      });
    }
    const result = {
      success: true,
      ref: element.ref,
      role: element.role,
      label: element.label || null,
      value: element.value || null,
      score: element.score,
    };
    if (element.position && element.size) {
      result.x = Math.round(element.position[0] + element.size[0] / 2);
      result.y = Math.round(element.position[1] + element.size[1] / 2);
      result.width = Math.round(element.size[0]);
      result.height = Math.round(element.size[1]);
    }
    return result;
  };
}

function _installA11yClick(ToolExecutor) {
  ToolExecutor.prototype._a11yClick = async function (args) {
    if (!this._a11yBridge) {
      return _fail("A11y Bridge not available. Use mouse_click with coordinates instead.", { fallback: "vision" });
    }
    if (this._a11yBridge?.tccBlocked) {
      this._autoRunPermissionDoctor("a11y_click"); // P4: self-heal
    }
    const result = await this._a11yBridge.smartClick(args.description, {
      app: args.app,
    });

    if (result.method === "a11y-native") {
      return {
        success: true,
        method: "a11y-native (AXPress)",
        description: args.description,
        message: 'Clicked "' + args.description + '" via native accessibility API.',
      };
    }

    if (result.method === "a11y-coords") {
      // [2026-11-13] Guard: off-screen a11y coords (virtualized lists, custom
      // dropdowns) would click into nothing. Refuse with an actionable hint.
      const _bounds = screenBounds.checkPoint(result.x, result.y);
      if (!_bounds.ok) {
        const refusal = screenBounds.refusalResult(_bounds, "a11y_click");
        refusal.description = args.description;
        return refusal;
      }
      return await this._executeWithVerify(
        {
          type: "a11y-click",
          x: result.x,
          y: result.y,
          description: args.description,
        },
        () => this._mouseClick(result.x, result.y),
        (x, y) => this._mouseClick(x, y),
      );
    }

    return _fail(result.error || 'Could not find "' + args.description + '" via accessibility tree.', {
      fallback: "vision",
      hint: "Use take_screenshot to see the screen, then mouse_click at the right coordinates.",
    });
  };
}

function _installCountElements(ToolExecutor) {
  ToolExecutor.prototype._countElements = function (node) {
    if (!node) return 0;
    let count = 1;
    if (node.children) {
      for (const child of node.children) {
        count += this._countElements(child);
      }
    }
    return count;
  };
}

function _installSystemOverview(ToolExecutor) {
  // ── P1 Fusion: one-call world view (AME Cycle 76, spec pc-automation-fusion.md) ──
  // getSystemOverview = desktop windows + CDP browser windows/tabs + a11y digest.
  // Fail-soft per source (timeout-raced); browser source is probe-gated — never
  // launches Chrome just to look at it. Pure read: zero window focus, zero cache writes.
  ToolExecutor.prototype._getSystemOverview = async function () {
    const { getSystemOverview } = require("../tools/system-overview");
    return await getSystemOverview({
      getWindows: () => this._getWindows(),
      a11ySnapshot: (args) => this._a11ySnapshot(args),
      // AM-004d: bridge channel health (helper vs PS). Forward-compatible:
      // bridges without getChannelStats (macOS, PS-only) ⇒ source reports
      // unavailable instead of crashing the fused call.
      a11yChannelStats:
        this._a11yBridge && typeof this._a11yBridge.getChannelStats === "function"
          ? () => this._a11yBridge.getChannelStats()
          : null,
    });
  };
}

function _installTreeFormatter(ToolExecutor) {
  ToolExecutor.prototype._formatTreeForAI = function (node, depth) {
    if (!node) return "";
    const indent = "  ".repeat(depth);
    let line = indent + node.ref + " " + node.role;
    if (node.label) line += ' "' + node.label + '"';
    if (node.value) {
      const val = String(node.value).substring(0, 80);
      line += ' = "' + val + '"';
    }
    if (node.position && node.size) {
      line +=
        " (" +
        Math.round(node.position[0] + node.size[0] / 2) +
        "," +
        Math.round(node.position[1] + node.size[1] / 2) +
        ")";
    }
    if (node.enabled === false) line += " [disabled]";
    if (node.focused) line += " [focused]";

    let result = line + "\\n";
    if (node.children) {
      for (const child of node.children) {
        result += this._formatTreeForAI(child, depth + 1);
      }
    }
    return result;
  };
}

// ── Desktop verify lane (P15-005 wiring) — window targeting + pixel-diff verify ──
function _installDesktopVerify(ToolExecutor) {
  ToolExecutor.prototype._desktopVerify = async function (args) {
    const a = args || {};
    const op = String(a.op || "verify").toLowerCase();
    let lane;
    try {
      lane = require("../tools/desktop-lane");
    } catch (e) {
      return _fail("desktop-lane unavailable: " + (e && e.message));
    }
    if (op === "window") {
      if (!a.window) return _fail('Provide "window" (title substring or pid) for op=window');
      const t = await lane.windowTargeting(a.window);
      return Object.assign({ success: !!t.found }, t);
    }
    const decode = async (b64) => {
      const sharp = require("sharp");
      const { data, info } = await sharp(Buffer.from(String(b64), "base64"))
        .ensureAlpha()
        .raw()
        .toBuffer({ resolveWithObject: true });
      return { data, width: info.width, height: info.height };
    };
    if (op === "diff") {
      if (!a.before || !a.after) return _fail('Provide "before" and "after" base64 PNGs for op=diff');
      try {
        const A = await decode(a.before);
        const B = await decode(a.after);
        const d = lane.pixelDiff(A, B, a.region || null, { threshold: a.threshold });
        if (!d.ok) return Object.assign({ success: false }, d);
        return Object.assign({ success: true }, d);
      } catch (e) {
        return _fail("diff failed: " + (e && e.message));
      }
    }
    // default op: verify — capture -> wait -> capture -> pixel diff
    const cap1 = await lane.captureRegion(a.region || null);
    if (!cap1.ok) return _fail("before capture failed: " + (cap1.error || cap1.source));
    await new Promise((r) => setTimeout(r, Number(a.waitMs) || 400));
    const cap2 = await lane.captureRegion(a.region || null);
    if (!cap2.ok) return _fail("after capture failed: " + (cap2.error || cap2.source));
    try {
      const A = await decode(cap1.base64);
      const B = await decode(cap2.base64);
      const d = lane.pixelDiff(A, B, a.region || null, { threshold: a.threshold });
      if (!d.ok) return Object.assign({ success: false, source: cap1.source }, d);
      return Object.assign({ success: true, source: cap1.source }, d);
    } catch (e) {
      return _fail("verify failed: " + (e && e.message));
    }
  };
}

function applyA11yMixin(ToolExecutor) {
  _installRunTool(ToolExecutor);
  _installAIAssistantModule(ToolExecutor);
  _installPerceive(ToolExecutor);
  _installDesktopAgent(ToolExecutor);
  _installDesktopVerify(ToolExecutor);
  _installOpenAIKey(ToolExecutor);
  _installTccDoctor(ToolExecutor);
  _installA11ySnapshot(ToolExecutor);
  _installA11yRecord(ToolExecutor);
  _installA11yReplay(ToolExecutor);
  _installRefRemember(ToolExecutor);
  _installRefVerify(ToolExecutor);
  _installA11yFind(ToolExecutor);
  _installA11yClick(ToolExecutor);
  _installCountElements(ToolExecutor);
  _installSystemOverview(ToolExecutor);
  _installTreeFormatter(ToolExecutor);
}

module.exports = { applyA11yMixin };
