// [AME u264 f0118 seam-4] Extracted VERBATIM from agent-run-inner.js runInner L339-L394 (58L; re-pin 2026-12-05 w1130d: visionCapable gating).
// Zone: pre-stream message guardrails (oversize offload C294 + wire-image sanitizer C295)
//       + Â§4 toolset bootstrap (C298) + core-tool-count log (C245).
// Contract: called as .call(this, ctx) from runInner â€” `this` = the SDKAgent receiver.
// Returns { tools } â€” the ONLY outbound value; everything else is this.* writeback/side-effect.
// zone-sha1 16c1875032ba867594f00f3f11ed167ede80dd65
"use strict";

const logger = require("../logger"); // re-declared identically (same dir, same relative path)
const { bootstrapToolset } = require("./toolset-bootstrap");

function applyPreStreamGuardrails(ctx) {
  const {
    allMessages,
    attachments,
    acoResult,
    _visionSupported,
    provider,
    modelName,
    model,
    tier,
    text,
  } = ctx;
  // ── PRE-FLIGHT OVERSIZE GUARD (ROOT CAUSE FIX 2026-09-19) ───────────────
  // Extracted to oversize-offload-guard.js [AME C294] — full root-cause
  // history + V3 never-truncate design live there. Thin seam below.
  if (attachments.length === 0) {
    const _lastMsg = allMessages[allMessages.length - 1];
    if (_lastMsg && typeof _lastMsg.content === "string") {
      const { applyOversizeOffloadGuard: _oog } = require("./oversize-offload-guard"); // seam (AME C294 knife)
      const _guarded = _oog({
        content: _lastMsg.content,
        budgetChars: acoResult.budgetChars,
        contextWindow: this._contextWindow,
        dataDir: this.dataDir,
      });
      if (_guarded && (_guarded.offloaded || _guarded.truncated)) {
        allMessages[allMessages.length - 1] = { ..._lastMsg, content: _guarded.text };
        this._lastOversizeGuard = {
          originalChars: _guarded.originalChars,
          keptChars: _guarded.keptChars,
          offloaded: _guarded.offloaded,
          artifactPath: _guarded.artifactPath,
        };
      }
    }
  }

  // ── WIRE-LEVEL IMAGE SANITIZER — extracted to wire-image-sanitizer.js [AME C295]
  require("./wire-image-sanitizer").sanitizeWireImages({
    allMessages,
    visionSupported: _visionSupported,
    logger,
    provider,
    modelName,
    model,
  });

  // ══════════════════════════════════════════════════════════════════════
  // ── 4. SPECIALIST ORCHESTRA — intent classification + tool scoping ──
  //
  // [AME Cycle 298] Toolset bootstrap + dynamic-injection registry extracted
  // VERBATIM to ./toolset-bootstrap.js (toolsForTier build + C296 offload wrap
  // + setDynamicInjectCallback with 7 inject arms).
  // ══════════════════════════════════════════════════════════════════════
  const tools = bootstrapToolset({
    tier,
    security: this.security,
    skills: this.skills,
    apiKeys: this.apiKeys,
    devMode: this.devMode,
    text,
    logger,
    // [win-sync w1130d] image-in-tool_result gating: only when the run's model can actually see.
    visionCapable: _visionSupported === true,
  });

  // [AME Cycle 245] metaTools list + core-count log extracted to ./meta-tools.js
  // (META_TOOLS registry + logCoreToolCounts; verbatim from agent.js L1788-1797 pre-extraction).
  const { logCoreToolCounts } = require("./meta-tools"); // seam (C245, after C244 coding-inject cluster)
  logCoreToolCounts(tools);
  return { tools };
}

module.exports = { applyPreStreamGuardrails };
