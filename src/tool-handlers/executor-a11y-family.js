/**
 * executor-a11y-family.js - AME Cycle 516 verbatim extraction from tool-executor.js
 *
 * Band F of _executeToolCore switch(toolName) moved byte-for-byte into
 * applyA11yFamily: a11y_snapshot / a11y_find / get_system_overview /
 * a11y_record / a11y_replay / a11y_click (W6 ladder) / perceive /
 * desktop_agent / fill_field / get_mouse_position
 * (a11y + approval-gated desktop family, 10 arms / ~2.9KB / pin r119).
 *
 * Contract (locked by src/tests/unit/r119-tool-executor-bandF-a11y-split.test.js):
 *   - arm bodies byte-identical to the pre-split snapshot, modulo ONE documented
 *     substitution: module-scope `A11yBridge` (let-assigned at TE load time by a
 *     platform try/catch — cannot be self-required) resolves per call through the
 *     live `deps._getA11yBridge` getter (C483 nut-loader idiom)
 *   - every case label ALSO stays in tool-executor.js dispatch — r14 ghost-guard
 *     and dispatch-parity scan the MAIN file only (C39 vacuous-degradation rule)
 *   - the ctor site wraps the getter call in parens (new with getter result)
 *     — because `new` must receive the CLASS, not the getter arrow itself
 *     (arrows are not constructors); `args.label && typeof` short-circuit
 *     laziness is preserved exactly. ZERO inline require() calls otherwise —
 *     no other substitution permitted
 *   - no pinned helper touches this band (r105/r106/r108/r110 G6 forbidden zone
 *     is _safeIntentName/_getProjectIntel/_getReportEngine/_resolveResearchTier/
 *     _parseJsonRobust — all outside Band F)
 */

// ── [W1110-A138] Observability for the two intentional best-effort catches ──
// Band F has exactly two fallbacks that are correct-by-design (a ladder that must
// never block a click, and a label-focus probe that must never block a fill):
// both swallow the throw so the tool keeps working. Swallowing is right; being
// *invisible* is not — a degraded a11y click/fill used to leave zero trace, so a
// user reporting "text went into the wrong field" had no forensic trail at all.
//
// Contract: counters only, and the first occurrence per process per kind emits
// ONE console.warn. Behaviour is byte-identical — same results, same fallbacks,
// still never throws. Counters live at module scope because the prototype arm is
// rebuilt per ToolExecutor while a process-wide total is what diagnostics want.
// The caught error object is never inspected (a hostile getter on .message/.code
// would throw inside the handler — same rule as A128/A137).
const _a11yFamilyFailures = { ladderFallback: 0, labelFocusFail: 0 };
const _a11yFamilyWarned = { ladderFallback: false, labelFocusFail: false };

function _noteA11yFamilyFailure(kind, detail) {
  if (_a11yFamilyFailures[kind] === undefined) return;
  _a11yFamilyFailures[kind] += 1;
  if (_a11yFamilyWarned[kind]) return;
  _a11yFamilyWarned[kind] = true;
  console.warn(`[a11y-family] ${kind}: ${detail} (first occurrence this process)`);
}

function getA11yFamilyFailureCounters() {
  return { ..._a11yFamilyFailures };
}

function applyA11yFamily(ToolExecutor, deps = {}) {
  const _getA11yBridge = deps._getA11yBridge || (() => null);

  // Single owner: Band F desktop_automation approval gate (was 3 inline copies).
  ToolExecutor.prototype._a11yFamilyApproved = async function (meta, denyError) {
    if (!this.approvalCallback) return true;
    const _approved = await this.approvalCallback("desktop_automation", meta);
    if (!_approved) return { success: false, blocked: true, error: denyError };
    return true;
  };
  // Guard-then-delegate owner (perceive/desktop_agent): meta + deny + method.
  ToolExecutor.prototype._desktopToolGuarded = async function (method, args, meta, denyError) {
    const _gate = await this._a11yFamilyApproved(meta, denyError);
    if (_gate !== true) return _gate;
    return await this[method](args);
  };
  // [W6] Try the escalation ladder first (verify + patterns + recipes);
  // any ladder failure falls back to the proven direct handler.
  ToolExecutor.prototype._a11yClickWithLadder = async function (args) {
    if (this._automationExecutor && this._automationExecutor.execute) {
      try {
        const _ladderReq = {
          action: "click",
          target: args && args.description,
          app: args && args.app,
        };
        // W1222: goal is opt-in — when the caller supplies it, the model-backed
        // completion judge verifies the click actually advanced the goal.
        if (args && typeof args.goal === "string" && args.goal.trim()) _ladderReq.goal = args.goal.trim();
        const _ladder = await this._automationExecutor.execute(_ladderReq);
        if (_ladder && _ladder.success) {
          const _rungKey = _ladder.rung && _ladder.rung.key ? _ladder.rung.key : "ladder";
          return {
            success: true,
            output:
              (_ladder.output &&
                (typeof _ladder.output === "string" ? _ladder.output : JSON.stringify(_ladder.output))) ||
              "clicked via automation ladder",
            ladder: _rungKey,
          };
        }
      } catch (_e) {
        /* fall through to direct path — ladder must never block; intentional
           best-effort fallback (the direct _a11yClick path runs next) */
        _noteA11yFamilyFailure("ladderFallback", "a11y_click escalation ladder threw; using direct handler");
      }
    }
    return await this._a11yClick(args);
  };
  ToolExecutor.prototype._fillFieldGuarded = async function (args) {
    // FIX 2026-09-16: SDK schema is {label, value} — executor used to read
    // args.text (undefined → "No text provided" → 100% failure, 6/6 in traces).
    const _ffText = args.value !== undefined ? args.value : args.text;
    if (!_ffText) return { success: false, error: "No text provided. Use {label, value}." };
    const _ffGate = await this._a11yFamilyApproved(
      {
        description: "YOY wants to control your keyboard and mouse.",
        risk: "medium",
        preview: `type "${String(_ffText).slice(0, 60)}" into ${args.label ? `field "${args.label}"` : "focused field"}`,
      },
      "🔒 Keyboard/mouse control denied. The user did not allow this.",
    );
    if (_ffGate !== true) return _ffGate;
    // If a label is given, focus that field first via a11y (best-effort —
    // falls back to current focus if a11y can't find it).
    if (args.label && typeof _getA11yBridge() === "function") {
      try {
        const bridge = new (_getA11yBridge())();
        await bridge.smartClick(args.label, { app: args.app || "" });
      } catch (_) {
        /* fall back to focused element — intentional best-effort probe; the
           fill still proceeds against whatever currently holds focus */
        _noteA11yFamilyFailure(
          "labelFocusFail",
          `fill_field label focus "${String(args.label).slice(0, 60)}" via a11y bridge threw; filling the focused element`,
        );
      }
    }
    // ── Verify Loop: verify fill had effect ──
    return await this._executeWithVerify(
      { type: "fill", text: _ffText },
      () => this._fillField(_ffText),
      null, // no retry for fill — just verify
    );
  };

  // -- A11y + approval-gated desktop family (verbatim arms, AME C516) --
  ToolExecutor.prototype._caseA11yFamily = async function (toolName, args) {
    switch (toolName) {
      // ── A11y Bridge Tools — Phase 3 (wired in Phase A) ──
      case "a11y_snapshot":
        return await this._a11ySnapshot(args);
      case "a11y_find":
        return await this._a11yFind(args);
      // ── P1 Fusion (AME Cycle 76): one-call global perception ──
      case "get_system_overview":
        return await this._getSystemOverview();
      // [W37 FIX 2026-10-17] a11y_record / a11y_replay were exposed to the LLM in
      // tools.js and implemented as prototype methods, but had NO dispatch case —
      // every call fell to default → "Tool not implemented". Real ghost-tool bug.
      case "a11y_record":
        return await this._a11yRecord(args);
      case "a11y_replay":
        return await this._a11yReplay(args);
      case "a11y_click":
        return await this._a11yClickWithLadder(args);
      case "perceive":
        return await this._desktopToolGuarded(
          "_perceive",
          args,
          {
            description: "YOY wants to capture and analyze your screen.",
            risk: "medium",
            preview: args.description ? "Find: " + args.description : "Full screen analysis",
          },
          "Screen perception denied by user.",
        );
      case "desktop_agent":
        return await this._desktopToolGuarded(
          "_desktopAgent",
          args,
          {
            description: "YOY wants to enter autonomous desktop mode.",
            risk: "high",
            preview: "Task: " + (args.task || "unknown").substring(0, 100),
          },
          "Autonomous desktop mode denied by user.",
        );
      case "fill_field":
        return await this._fillFieldGuarded(args);
      case "get_mouse_position":
        return await this._getMousePosition();
      case "desktop_verify":
        return await this._desktopVerify(args);
      default:
        return { success: false, error: "Tool not implemented: " + toolName };
    }
  };
}

module.exports = { applyA11yFamily, getA11yFamilyFailureCounters };
