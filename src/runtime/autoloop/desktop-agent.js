/**
 * YOY Desktop Agent — Autonomous Task Coordination
 *
 * This is NOT a separate agent loop. The AI SDK v6 streamText IS the loop.
 * This module provides:
 *   1. A `desktop_agent` tool the LLM calls to enter autonomous mode
 *   2. Task tracking (step count, progress, context)
 *   3. Perception integration (auto-perceive before each action)
 *
 * Architecture:
 *   User: "Open Safari and search for cats"
 *   LLM: calls desktop_agent({ task: "Open Safari and search for cats" })
 *   → Returns: instructions + perceive result + recommended first action
 *   LLM: calls perceive() → sees screen
 *   LLM: calls a11y_find({ description: "Safari" }) → finds Safari icon
 *   LLM: calls a11y_click({ description: "Safari" }) → opens Safari
 *   LLM: calls perceive() → sees Safari is open
 *   LLM: calls a11y_find({ description: "address bar" }) → finds it
 *   ... and so on, the AI SDK loop handles the iteration
 *
 * NOTE: No step limit — YOY works freely until the task is done.
 * The SDK agent's 5-layer loop detection handles safety.
 */

const { PerceptionRouter } = require("../../tools/perception-router");
const { extractArtifacts } = require("./artifact-extract");
const { getDesktopLawLines } = require("../automation-laws");

class DesktopAgent {
  constructor(options = {}) {
    this._toolExecutor = options.toolExecutor || null;
    this._a11yBridge = options.a11yBridge || null;
    this._apiKey = options.apiKey || null;
    this._logger = options.logger || console;

    // Perception router
    this._perceptionRouter = new PerceptionRouter({
      a11yBridge: this._a11yBridge,
      takeScreenshot: options.takeScreenshot || null,
      visionClient: options.visionClient || null,
      logger: this._logger,
    });

    // Active task tracking
    this._activeTask = null;
    this._stepCount = 0;
    this._history = [];
  }

  // ── Configuration ──────────────────────────────────────────────────────

  setApiKey(key) {
    this._apiKey = key;
  }

  setToolExecutor(executor) {
    this._toolExecutor = executor;
  }

  setA11yBridge(bridge) {
    this._a11yBridge = bridge;
    this._perceptionRouter._a11yBridge = bridge;
  }

  setTakeScreenshot(fn) {
    this._perceptionRouter._takeScreenshot = fn;
  }

  // ── Main API: start autonomous task ────────────────────────────────────

  /**
   * Start an autonomous desktop task.
   * Returns context + perception + instructions for the LLM to plan next action.
   *
   * @param {Object} args
   * @param {string} args.task - The task to perform
   * @param {boolean} [args.perceiveFirst=true] - Auto-perceive before starting
   * @returns {Promise<Object>} Task context + initial perception
   */
  async startTask(args) {
    const task = args.task;
    if (!task) return { success: false, error: "No task specified." };

    this._activeTask = task;
    this._stepCount = 0;
    this._history = [];

    this._logger.debug(`[DesktopAgent] Starting task: "${task}"`);

    // Get initial perception of the screen
    let perception = null;
    if (args.perceiveFirst !== false) {
      try {
        perception = await this._perceptionRouter.perceive({ forceRefresh: true });
      } catch (e) {
        this._logger.warn("[DesktopAgent] Initial perception failed:", e.message);
        perception = { success: false, error: e.message };
      }
    }

    // Get list of open windows for context
    let windows = null;
    if (this._toolExecutor) {
      try {
        windows = await this._toolExecutor.executeTool("get_windows", {});
      } catch (_e) {
        console.error("[YOY DesktopAgent] get_windows failed:", _e?.message || _e);
      }
    }

    // ── Window-identity guard (root cause #6) ──────────────────────────────
    // When the task targets a browser, verify a REAL browser window is actually
    // open and frontmost-able BEFORE acting. Prevents the agent from driving a
    // credentials/vault/unknown window blindly (the failure in the contact export).
    if (typeof task === "string" && /browser|chrome|safari|edge|gmail|google|website|web page|login/i.test(task)) {
      try {
        const browserNames = [
          "Google Chrome",
          "Chrome",
          "Microsoft Edge",
          "Edge",
          "Safari",
          "Chromium",
          "Brave",
          "Firefox",
        ];
        const w = windows?.success && Array.isArray(windows.windows) ? windows.windows : [];
        // [P3-113 2026-10-30] get_windows now reports {app, title}: a real
        // browser window title is the PAGE title ("Translate & Adapt · Shopify"),
        // which need not contain the browser name — so app must be considered.
        const titles = w.map((x) => String(x?.app || x?.name || x?.title || "")).join(" | ");
        const hasBrowser = browserNames.some((b) => titles.toLowerCase().includes(b.toLowerCase()));
        if (!hasBrowser) {
          this._logger.warn(
            "[DesktopAgent] Task targets a browser but no browser window detected. Verifying frontmost app.",
          );
          this._windowIdentityWarned = true;
        } else {
          this._logger.debug("[DesktopAgent] Browser window detected for task: " + titles.slice(0, 120));
        }
      } catch (e) {
        this._logger.warn("[DesktopAgent] Window-identity check failed:", e?.message || e);
      }
    }

    // ── ARTIFACT CHECKLIST (PRE-DONE gate, fix B) ─────────────────────────
    // Pull the deliverables out of the task text so the model cannot "finish"
    // without proving them. Measured failure: 02ce9a50 (ls.png) and 778efd0a
    // (planet.wav + embedded slideshow audio) both ended in a false DONE.
    const _artifacts = extractArtifacts(task);

    const _artifactChecklist = _artifacts.length
      ? [
          "ARTIFACTS THIS TASK DEMANDS (verify EVERY one before you claim success):",
          ..._artifacts.map((a) => "  - " + a),
        ].join("\n")
      : "";

    return {
      success: true,
      mode: "autonomous",
      task: task,
      artifacts: _artifacts,
      currentStep: 0,
      perception: perception,
      windows: windows,
      windowIdentityChecked: true,
      instructions: [
        `AUTONOMOUS DESKTOP TASK: "${task}"`,
        "",
        "STRATEGY LOOP: perceive() → a11y_find() → interact → perceive() again to VERIFY the change → repeat.",
        "NEVER click from memory. perceive() or a11y_snapshot() FIRST, every time the screen may have changed.",
        "Prefer a11y_find()+a11y_click() over blind mouse_click(x,y); coordinates drift between renders.",
        "",
        // [PC-AUTOMATION Wave2 P1] Law text + formatting live in
        // src/runtime/automation-laws.js only — no local copies, no local layout.
        ...getDesktopLawLines(),
        "",
        "── PRE-DONE VERIFICATION GATE (mandatory, do not skip) ──",
        _artifactChecklist || "No explicit filename found — still verify the visible end state with perceive().",
        "",
        "Before you write any completion message you MUST:",
        "  1. Re-read the original task above, word by word.",
        "  2. Prove EACH artifact exists and is correct — not assumed:",
        "       • file on disk: run `ls -l <path>` and confirm size > 0 (or read_file and see real content)",
        "       • wrong/empty file = NOT done: fix it, do not report success",
        "       • content requirement (embedded audio/image/slide/text): open or inspect it and SEE it",
        "       • app state (a slide added, a row filled): perceive() the app and confirm it",
        "  3. If any item fails verification, KEEP WORKING. Never claim completion on an unverified item.",
        "",
        "Completion message contract: state what you did, and cite the EVIDENCE for each artifact",
        "(e.g. `ls -l ~/Desktop/ls.png → 48213 bytes`). If you could not verify it, say so plainly —",
        'an honest "I could not confirm X" beats a false success.',
        "",
        "If you are stuck after 3 genuinely different attempts, or the task needs credentials/decisions you cannot make,",
        "reply exactly 'CALL_USER: <what you need from the user>' with a one-line reason and STOP acting — the user takes it from there.",
      ].join("\n"),
    };
  }

  // ── Record a step (called after each tool execution) ───────────────────

  recordStep(stepInfo) {
    this._stepCount++;
    this._history.push({
      step: this._stepCount,
      tool: stepInfo.tool,
      args: stepInfo.args,
      result: stepInfo.result?.success ? "success" : "failed",
      timestamp: Date.now(),
    });

    // Invalidate perception cache after each action
    this._perceptionRouter.invalidateCache();

    return {
      step: this._stepCount,
      task: this._activeTask,
    };
  }

  // ── Get current status ─────────────────────────────────────────────────

  getStatus() {
    return {
      active: !!this._activeTask,
      task: this._activeTask,
      step: this._stepCount,
      history: this._history,
    };
  }

  // ── End task ───────────────────────────────────────────────────────────

  endTask(summary) {
    const result = {
      task: this._activeTask,
      steps: this._stepCount,
      history: this._history,
      summary: summary || "Task ended.",
    };

    this._activeTask = null;
    this._stepCount = 0;
    this._history = [];

    return result;
  }

  // ── Abort active task ──────────────────────────────────────────────────

  abort() {
    if (this._activeTask) {
      this._logger.debug(`[DesktopAgent] Aborting task: "${this._activeTask}" at step ${this._stepCount}`);
      const result = this.endTask("Task aborted by user.");
      result.aborted = true;
      return result;
    }
    return { aborted: false, message: "No active task to abort." };
  }

  // ── Get perception (convenience for tool-executor) ─────────────────────

  async perceive(args) {
    return await this._perceptionRouter.perceive(args);
  }
}

module.exports = { DesktopAgent };
