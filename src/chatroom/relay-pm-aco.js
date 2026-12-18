const { DEFAULT_CONTEXT_WINDOW } = require("../runtime/sdk/context-defaults");
// AME C508 — ACO context-utilization band, VERBATIM cut from relay.js _processMessage L626-645.
// Zero behavior change: turn-1 char-based estimate, turn-2+ actual promptTokens from the
// previous API response. ctx-passing contract (spec red line 1):
//   in:  _requestHistoryRef, messageData
//   out: _yarContextPct, _yarContextTier (set onto ctx)
function applyPmAcoMethods(proto) {
  proto._pmAcoContext = function (ctx) {
    const { _requestHistoryRef, messageData } = ctx;
    // ── verbatim body (relay.js L626-645) ──
    // ── ACO context utilization — shared across YAR + legacy paths ──────────
    // Turn 1: char-based estimate (no API response yet)
    // Turn 2+: ACTUAL promptTokens from previous API response (stored in _lastContextPct)
    // Same approach as OpenClaw: derivePromptTokens(lastCallUsage).
    let _yarContextPct = 0;
    let _yarContextTier = "full";
    (() => {
      if (this._lastContextPct > 0) {
        _yarContextPct = this._lastContextPct;
      } else {
        // First turn only — model-aware char-based estimate
        const _histChars = (_requestHistoryRef || []).reduce((s, m) => s + (m.text || m.content || "").length, 0);
        // Use first apiKey's model for context window estimation (matches SmartRouter's preferred route)
        const _firstKey = Array.isArray(this.config?.apiKeys) ? this.config.apiKeys.find((k) => k?.key) : null;
        const _estCtxWindow =
          this._getContextWindowForModel(_firstKey?.provider || "", _firstKey?.model || "") || DEFAULT_CONTEXT_WINDOW;
        _yarContextPct = Math.min(0.99, (_histChars + 68_200) / _estCtxWindow); // 68.2K = system + tools + knowledge + daily
      }
      _yarContextTier = this._acoTier(_yarContextPct, messageData?.contextProfile || "balanced");
    })();
    ctx._yarContextPct = _yarContextPct;
    ctx._yarContextTier = _yarContextTier;
  };
}

module.exports = { applyPmAcoMethods };
