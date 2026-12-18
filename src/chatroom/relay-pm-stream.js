// AME C502 — Shared stream handler family, VERBATIM cut from relay.js _processMessage.
// Zero behavior change: factory invoked via .call(relayInstance, _requestTopicId)
// so `this` and `_requestTopicId` keep their original binding semantics.
const { BrowserWindow } = require("electron");
const { stripToolMarkup, hasToolMarkup, createStreamStripper } = require("./sanitize-tool-markup");
const logger = require("../runtime/logger"); // MUST be early — used throughout module scope

// ── single owner: <think> split — chat-model reasoning never reaches the bubble ──
// Verbatim move of the inline strip/lastIndexOf pair from _yarOnStream. Pure
// function of the accumulated buffer: closed <think> pairs are stripped, an
// open tail is held back; returns the forwardable prefix plus the held rest.
function _splitThinkSafe(buf) {
  const b = buf.replace(/<think>[\s\S]*?<\/think>\s*/g, "");
  const open = b.lastIndexOf("<think>");
  const close = b.lastIndexOf("</think>");
  if (open > close) return { safe: b.substring(0, open), rest: b.substring(open) };
  return { safe: b, rest: "" };
}

// ── single owner: stream-chunk emit (desktop bubble + phone link forward) ──
// Fold of three inline twins that each rebuilt the same getAllWindows guard +
// stream-chunk payload (null-tail flush / leak bubble-reset / live main path).
// Copy drift here is exactly how the w1120 G5 INTERNAL-FILE-CONTEXT regression
// shipped — one owner now; per-path deltas are params, not copies:
//   opts.reset → bubble-clear payload, window-only (no link, no isFirst use)
//   opts.latch → BUG-1 topic:status on first chunk; isFirst flips only after a
//                window consumed the chunk (phone link sees the flipped value)
function _emitStreamChunk(relay, st, chunk, opts) {
  const o = opts || {};
  const wins = BrowserWindow.getAllWindows?.() || [];
  if (wins.length > 0) {
    wins[0].webContents.send(
      "stream-chunk",
      o.reset
        ? { streamId: st.streamId, chunk: "", reset: true, topicId: st.topicId }
        : { streamId: st.streamId, chunk, isFirst: st.isFirst, topicId: st.topicId }
    );
    if (o.latch && st.isFirst && st.topicId) {
      wins[0].webContents.send("topic:status", { topicId: st.topicId, status: "streaming" });
    }
    if (o.latch) st.isFirst = false;
  }
  if (!o.reset && relay.yoyLinkRef?.sendStreamChunk) {
    relay.yoyLinkRef.sendStreamChunk(chunk, { streamId: st.streamId, isFirst: st.isFirst });
  }
}

function createPmStreamHandlers(_requestTopicId) {
      // ── Shared stream handler (used by attachment, text, and fallback paths) ──────
      const _yarStreamId = Date.now().toString();
      const _yarResponseId = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`; // unique per AI turn — dedup key for both stream-done and broadcastToDesktop
      const _yarT0 = Date.now(); // for latency calculation
      const _st = { streamId: _yarStreamId, topicId: _requestTopicId, isFirst: true }; // emit state — isFirst latch lives on _st (see _emitStreamChunk)
      let _yarEverStreamed = false; // true if ANY real chunk arrived, regardless of window state — secondary dedup guard
      let _yarStreamBuf = "";
      // TOOL-MARKUP-LEAK FIX (2026-10-19): stateful stripper — a provider marker
      // is usually split across chunks ("<｜｜DS" + "ML｜｜…"), so a stateless
      // strip cannot catch it and the partial opener paints the bubble.
      const _yarToolStripper = createStreamStripper();
      // INTERNAL-MEMORY-LEAK FIX (2026-09-14): the streaming path previously
      // bypassed _sanitizeResponse(), so an echoed internal-memory block
      // (RELEVANT FACTS / RELATED SESSIONS / KNOWLEDGE BASE PREVIEWS) painted
      // straight into the user's bubble. Accumulate forwarded text and, once the
      // signature appears, reset the bubble and stop forwarding the rest.
      let _yarStreamSent = "";
      let _yarBlockSuppressed = false;
      const _YAR_LEAK_SIG =
    /\[\[INTERNAL-MEMORY-CONTEXT\]\]|\[\[INTERNAL-FILE-CONTEXT[^\]]*\]\]|RELEVANT FACTS:|KNOWLEDGE BASE PREVIEWS:|RELATED SESSIONS \(same topic/;
      let _yarStreamDone = false; // true once onStream(null) fires — stream-done sent after run() returns
      // PRE-EMPTIVE LEAK HOLD (2026-09-24): the 2026-09-14 fix suppresses only
      // AFTER the full signature arrives — chunks already forwarded in that gap
      // paint the internal-memory block into the user's bubble for a visible
      // window (worst on slow token streams, e.g. DeepSeek). Fix: when the tail
      // of the accumulated stream is a PARTIAL marker prefix, HOLD this chunk
      // (do not forward). The next chunk decides: marker confirmed → existing
      // suppress path resets the bubble; prefix broken → held text flushes as
      // normal output. Zero-visible-window leak protection.
      const _YAR_LEAK_PREFIXES = [
        "[[INTERNAL-MEMORY-CONTEXT",
    // [ROOT FIX 2026-11-18, port of window #797] internal FILE content marked at source by read_file
    "[[INTERNAL-FILE-CONTEXT",
        "\u{1F4CC} RELEVANT FACTS",
        "RELEVANT FACTS:",
        "KNOWLEDGE BASE PREVIEWS",
        "RELATED SESSIONS (same topic",
      ];
      let _yarHoldBuf = "";
      const _yarLeakHoldActive = (acc) => {
        if (!acc) return false;
        const tail = acc.length > 160 ? acc.slice(-160) : acc;
        for (const p of _YAR_LEAK_PREFIXES) {
          const n = Math.min(p.length, tail.length);
          for (let i = n; i >= 3; i--) {
            if (tail.endsWith(p.slice(0, i))) return true;
          }
        }
        return false;
      };

      // ── Step progress handler — fires after each agentic step ──────────────────
      // Sends stream-step IPC to renderer so UI can show live tool progress.
      // [P2 過程可見度] 長任務檢查點狀態（per-run closure — 每個新任務自動歸零）
      let _ckptStep = 0;
      let _ckptAt = Date.now();
      const _yarOnStep = (stepData) => {
        try {
          const wins = BrowserWindow.getAllWindows?.() || [];
          if (wins.length > 0) wins[0].webContents.send("stream-step", stepData);
        } catch (_) {
          if (global.YOY_DEBUG) console.warn("[catch]", _?.message ? _.message : String(_).slice(0, 80));
        }
        // [P2] 每 5 步或每 5 分鐘（取先到者）向 Telegram 推進度檢查點 —
        // 修復「agent 靜音做嘢，user 唔知方向/阻滯」痛點（Boss 2026-10-23 指令）。
        // 節流：距上次推送 ≥4 分鐘；Telegram 未配置 → telegramRef 空跳過（零風險）。
        try {
          const n = stepData?.stepNumber || 0;
          const sinceMs = Date.now() - _ckptAt;
          if (n >= 5 && n % 5 === 0 && n !== _ckptStep && sinceMs >= 10 * 60 * 1000) {
            _ckptStep = n;
            _ckptAt = Date.now();
            const tools = (stepData?.toolsUsed || []).slice(0, 4).join("、") || "整理思路";
            const mins = Math.max(1, Math.round(sinceMs / 60000));
            const _ckptText = `🔄 檢查點 · 第 ${n} 步
做緊: ${tools}
已用約 ${mins} 分鐘 — 仲喺度做緊，冇卡死`;
            this.telegramRef?.send?.({ text: _ckptText }).catch?.((_tgErr) => logger.debug("[Relay] checkpoint tg send skipped: " + (_tgErr?.message || String(_tgErr).slice(0, 80))));
            // [P3-87 2026-10-29] Chatroom↔Telegram parity (Boss: "點解 chatroom 唔見
            // 但 Telegram 彈出嚟"). Same notice now also lands in the desktop chatroom
            // as an ephemeral toast — visible, never persisted into history/AI context.
            try {
              const _cw = BrowserWindow.getAllWindows?.() || [];
              if (_cw.length > 0) {
                _cw[0].webContents.send("system-notice", {
                  kind: "checkpoint",
                  text: `🔄 第 ${n} 步 · ${tools} · 約 ${mins} 分鐘`,
                });
              }
            } catch (_ce) {
              logger.debug("[Relay] checkpoint mirror skipped: " + (_ce?.message || String(_ce).slice(0, 80)));
            }
          }
        } catch (_ckErr) {
          // checkpoint 係加分項，絕唔可以炸主流程 — but a silently thrown step
          // payload kills step-progress UI with zero trace, so leave a trail.
          logger.debug(
            "[Relay] step checkpoint skipped, main flow unaffected: " +
              (_ckErr?.message || String(_ckErr).slice(0, 80))
          );
        }
      };
      const _yarOnStream = (chunk) => {
        try {
          if (chunk === null) {
            // SDK done signal — mark stream done; actual stream-done IPC sent after yar.run()
            // returns so we can include model, latencyMs, and token usage in the event.
            const _yarTail = _yarToolStripper.flush();
            if (_yarTail) {
              try {
                _emitStreamChunk(this, _st, _yarTail); // tail flush: window + link, isFirst NOT latched
              } catch (_) {
                /* non-fatal */
              }
            }
            _yarStreamDone = true;
            return;
          }
          if (typeof chunk !== "string" || chunk.length === 0) return;
          // EMPTY-BUBBLE-FIX (2026-09-05): smart-merge re-runs reuse the same run()
          // closure — reset the isFirst flag so the re-run's first TEXT chunk opens
          // the bubble (not tool-call-only turns). Set by _commitMerge before re-run.
          if (this && this._yarMergeRestarted) {
            _st.isFirst = true;
            this._yarMergeRestarted = false;
          }
          _yarStreamBuf += chunk;
          const _think = _splitThinkSafe(_yarStreamBuf);
          _yarStreamBuf = _think.rest;
          let safeChunk = _think.safe;
          if (!safeChunk || safeChunk.length === 0) return;
          // Strip tool-call markup before ANY byte reaches the bubble.
          safeChunk = _yarToolStripper.push(safeChunk);
          if (!safeChunk || safeChunk.length === 0) return;
          // INTERNAL-MEMORY-LEAK FIX (2026-09-14): detect an echoed internal-memory
          // block on the live stream. On first sighting, tell the renderer to clear
          // the bubble and suppress every remaining chunk.
          _yarStreamSent += safeChunk;
          if (!_yarBlockSuppressed && _YAR_LEAK_SIG.test(_yarStreamSent)) {
            _yarBlockSuppressed = true;
            _yarStreamSent = "";
            _yarHoldBuf = ""; // held partial marker is part of the block — drop it
            _emitStreamChunk(this, _st, "", { reset: true }); // bubble reset — window-only, no link forward
            logger.debug("[Relay] Internal-memory block detected in stream — bubble reset + stream suppressed");
            return;
          }
          if (_yarBlockSuppressed) return;
          // PRE-EMPTIVE LEAK HOLD — gate (see helper definition above)
          if (_yarLeakHoldActive(_yarStreamSent)) {
            _yarHoldBuf += safeChunk; // hold — decide on the next chunk
            return;
          }
          if (_yarHoldBuf) {
            safeChunk = _yarHoldBuf + safeChunk; // prefix broke → flush held text
            _yarHoldBuf = "";
          }
          _yarEverStreamed = true; // track ANY real chunk regardless of window state — secondary dedup guard
          // dead `if (_yarEverStreamed)` guard deleted — assigned true on the line
          // above, so the branch was unconditional; request-bound topicId + BUG-1
          // status latch + phone parity all live in the emit owner now.
          _emitStreamChunk(this, _st, safeChunk, { latch: true });
        } catch (_se) {
          // STREAM-DROP TRAIL: this is the outermost guard for every live chunk.
          // Swallowing it left a frozen bubble with zero diagnostic — the user
          // sees a dead stream and logs show nothing. Log-only; the turn's
          // behaviour and return value are unchanged (stream errors stay non-fatal).
          logger.warn(
            "[Relay] stream chunk handler error (turn continues, stream may stall): " +
              (_se?.message || String(_se).slice(0, 120))
          );
        }
      };
      // ─────────────────────────────────────────────────────────────────────────────

  return {
    _yarStreamId,
    _yarResponseId,
    _yarT0,
    _yarOnStep,
    _yarOnStream,
    get _yarStreamIsFirst() { return _st.isFirst; },
    get _yarEverStreamed() { return _yarEverStreamed; },
    get _yarStreamDone() { return _yarStreamDone; },
    get _yarStreamSent() { return _yarStreamSent; },
    _resetYarStreamDone() { _yarStreamDone = false; },
  };
}

module.exports = { createPmStreamHandlers };
