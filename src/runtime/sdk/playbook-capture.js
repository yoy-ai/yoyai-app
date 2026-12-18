// playbook-capture.js — [AME C324] extracted from agent.js
// Procedural Memory (YOY R&D 2026-09-16): PlaybookEngine memoization + the three
// silent-by-design entry points. W48 history (2026-10-18): the engine was `new`-ed
// at two sites with no import — ReferenceError swallowed by each site's silent
// guard, so Procedural Memory ran dead for a month with zero signal. This module
// is now the ONE construction owner (W48 rule). IRON RULE preserved: playbook
// capture can never affect a turn's outcome — every entry point is try/catch-safe
// and returns a neutral fallback ("" / 0) on any error.
const { PlaybookEngine } = require("./memory/playbook-engine");
const logger = require("../logger");

function _resolveEngine(ctx) {
  if (!ctx._playbookEngine) {
    const _pbDataDir = (ctx.options && ctx.options.dataDir) || ctx.dataDir || null;
    ctx._playbookEngine = new PlaybookEngine({ dataDir: _pbDataDir });
  }
  return ctx._playbookEngine;
}

// Turn-end capture — fire-and-forget (no await on purpose).
function firePlaybookCapture({ agent, ledger, userRequest, model }) {
  try {
    _resolveEngine(agent).capture({ ledger, userRequest, model });
  } catch (e) {
    // IRON RULE: capture is silent — never fatal, the turn proceeds regardless.
    // WHY: silence must not erase the failure (W48: silent death ran a month);
    // one bounded trail line (r183 debt beat) keeps the breakage observable.
    logger.warn("[SDK:PlaybookCapture] playbook capture failed: " + (e && e.message ? e.message : e));
  }
}

// Advisory hint block for a new task. "" = inject nothing (zero cost).
function getPlaybookHint({ agent, userRequest }) {
  try {
    return _resolveEngine(agent).buildHint(userRequest);
  } catch (_) {
    return "";
  }
}

// Playbook count for telemetry. Never constructs the engine.
function playbookCount({ agent }) {
  try {
    return agent._playbookEngine ? agent._playbookEngine.count : 0;
  } catch (_) {
    return 0;
  }
}

module.exports = { firePlaybookCapture, getPlaybookHint, playbookCount };
