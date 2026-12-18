/**
 * rich-card-fallback.js — pm-fallback step (COMPLEXITY BATCH 4, queue row 8.0).
 * Verbatim core @45c8cce62 src/chatroom/relay-pm-fallback.js L525-L571.
 * Entry relay-pm-fallback.js keeps the policy if-conditions; this step owns the body.
 * Prologue destructures reuse the C61 ctx names so the core stays byte-verbatim.
 * Lineage pin: r63 G1 reassembles the zone from BATCH4-CORE markers (byte-exact).
 */
const logger = require("../../runtime/logger");
const { BrowserWindow } = require("electron");
const chatroomFs = require("../chatroom-fs"); // path rebased ./ -> ../ (steps dir)
const { _extractRichCard } = require("../relay-utils"); // second consumer moved with its only zone use (path rebased)

function richCardFallback(runtimeResult) {
  // [BATCH4-CORE-START verbatim@45c8cce62:L525-L571]
        // ── Phase 3: Rich card delivery for attachments not served by onFileSaved ──
        // onFileSaved fires during tool execution and tracks delivered paths.
        // Any attachment in runtimeResult.attachments that wasn't delivered there
        // (e.g. tools that add attachments metadata but skip _notifyFileSaved) gets
        // delivered here as a fallback — closing the loop for all file types.
        if (Array.isArray(runtimeResult.attachments) && runtimeResult.attachments.length > 0) {
          const _p3Delivered = this._richCardDelivered || new Set();
          const _p3Wins = BrowserWindow.getAllWindows?.() || [];
          if (_p3Wins.length > 0) {
            for (const _att of runtimeResult.attachments) {
              if (!_att?.path || _p3Delivered.has(_att.path)) continue; // already delivered
              (async () => {
                try {
                  const _p3path = require("path");
                  if (!chatroomFs.existsSync(_att.path)) return;
                  const _p3buf = chatroomFs.readFileSync(_att.path);
                  const _p3ext = _p3path.extname(_att.name || _att.path).toLowerCase();
                  const _p3card = await _extractRichCard(_p3ext, _p3buf);
                  if (_p3card) {
                    _p3Wins[0].webContents.send("rich-card-ready", {
                      fileName: _att.name || _p3path.basename(_att.path),
                      filePath: _att.path,
                      ext: _p3ext,
                      size: _p3buf.length,
                      text: _p3card.text || "",
                      html: _p3card.html || "",
                      title: _p3card.title || _att.name,
                    });
                    // v1.5.214: persist metadata for restart re-hydration
                    this._recordRichCardForHistory?.({
                      kind: "document",
                      fileName: _att.name || _p3path.basename(_att.path),
                      filePath: _att.path,
                      ext: _p3ext,
                      size: _p3buf.length,
                    });
                    if (!this._richCardDelivered) this._richCardDelivered = new Set();
                    this._richCardDelivered.add(_att.path);
                    logger.debug(`[Relay] 🃏 Phase 3 rich card (fallback): ${_att.name || _att.path}`);
                  }
                } catch (_p3e) {
                  logger.debug("[Relay] Phase 3 rich card error:", _p3e.message);
                }
              })();
            }
          }
        }
  // [BATCH4-CORE-END]
}

module.exports = { richCardFallback };
