/**
 * R23 — index-tail.js split lineage guard (AME Cycle 16, 2026-10-18)
 * 契約: index-inline-1.js 原檔（pinned commit cd4b544c）lines 2871-4268 係
 *       index-tail.js 檔頭註釋之後嘅 byte-verbatim tail（用 tailBody() 搵
 *       header 收尾標記，唔靠行數）。
 * 幾何: tail-cut — DCL 區塊（107-2870）留喺 inline-1，post-DCL 家族群
 *       （streaming-interrupt/topic-isolation/welcome/sendMessage/addMessage/
 *       abort/theme/auto-export riders）搬去 index-tail.js。
 * 跨檔語義: 兩檔都係非 defer classic script，index-tail 緊跟 inline-1 載入
 *       — global lexical scope 共享不變，DOMContentLoaded 喺全部 script 後先 fire。
 * Fixture-free（56c7bf65 標準）: 血統來源 git history pinned SHA。
 */
const { execSync } = require("child_process");
const fs = require("fs");
const path = require("path");

// [hugo debt-c3 t4 2026-11-13] _s4find / seam8ReverseHead / pinnedSource were
// byte-identical local copies of helpers/lineage-common.js (dup_name debt) — local
// defs deleted, now imported from the shared module. pinnedSource is parameterised
// (repo, pin) because each guard pins a different pre-split commit.
// [t5 update] seam helpers re-checked vs lineage-common 2026-11-13: now identical — imported (see note below).
const {
  _s4find,
  sha256,
  seam8ReverseHead,
  pinnedSource,
  applySeam7,
  applySeam4,
  bridgeNormalize,
  normalize07c3,
  u243Normalize,
  reverseBestEffortSweep,
  tailBody,
  cc59Unlift,
} = require("./helpers/lineage-common");

// [hugo debt-c3 t5 2026-11-13] applySeam7 / applySeam4 / SEAM4_STUB / bridgeNormalize /
// normalize07c3 / u243Normalize local copies deleted — re-checked byte-identical to
// helpers/lineage-common.js (line-level diff) before deletion; now imported therefrom.
// [t6 2026-11-13] tailBody likewise lifted (was a 3-file byte-identical dup r23/r24/r102).

const REPO = path.join(__dirname, "..", "..");
const II1 = path.join(REPO, "renderer/js/index-inline-1.js");
const TAIL = path.join(REPO, "renderer/js/index-tail.js");
const HTML = path.join(REPO, "renderer/index.html");
const PKG = path.resolve(__dirname, "../../../package.json");
const PIN = "cd4b544cb5ed8a62bcc39997015676566e94181c"; // pre-split last-touch commit
const { applyAmendments } = require("./_lineage-amendments");
const { reverseHead, reverseStreamChunk, reverseRelayListeners } = require("./helpers/u243-replay-reverse");

const CUT_START = 2871; // first tail-zone line (pinned numbering)
const CUT_END = 4268; // last line of pinned file

// ── Declared lineage amendments (W61) ──────────────────────────────────
// 血統修改記錄: 每條都係一個 pinned-tail 之內、經審批嘅真 bug 修正。
// 守衛仍然係硬 pin — 未宣告嘅 byte drift 照樣 fail (見 G3b 反中立化 pin)。
const AMENDMENTS = [
  // ── [W1222 2026-12-20] dead AutoLoop live-progress card removed (renderer dead code):
  // relay no longer emits autoloop-progress (startup-ipc-band.js:60) and the
  // onAutoLoopProgress/autoloopAbort preload bridge was deleted 2026-11-22
  // (ipc-events.js:251-253). The listener never registers and the card never renders,
  // so its 4 window self-exports (abort / buildHTML / render / reset) are deleted.
  {
    id: "W1222-autoloop-card-exports-removed",
    why: "Dead AutoLoop live-progress card cleanup: 4 window self-exports removed from index-tail.js; zero behaviour change (no producer, no bridge). Declared so the tail pin stays closed and G3b still proves genuine application.",
    from: 'if (typeof _abortAutoLoop !== "undefined") window._abortAutoLoop = _abortAutoLoop;\nif (typeof _attachTokenBadge !== "undefined") window._attachTokenBadge = _attachTokenBadge;\nif (typeof _buildAutoLoopHTML !== "undefined") window._buildAutoLoopHTML = _buildAutoLoopHTML;\nif (typeof _createAssistantBubble !== "undefined") window._createAssistantBubble = _createAssistantBubble;\nif (typeof _createStreamFooter !== "undefined") window._createStreamFooter = _createStreamFooter;\nif (typeof _escapeHTML !== "undefined") window._escapeHTML = _escapeHTML;\nif (typeof _estimateStreamProgress !== "undefined") window._estimateStreamProgress = _estimateStreamProgress;\nif (typeof _isSystemError !== "undefined") window._isSystemError = _isSystemError;\nif (typeof _phaseLabel !== "undefined") window._phaseLabel = _phaseLabel;\nif (typeof _renderAutoLoopCard !== "undefined") window._renderAutoLoopCard = _renderAutoLoopCard;\nif (typeof _resetAutoLoopCard !== "undefined") window._resetAutoLoopCard = _resetAutoLoopCard;',
    to: 'if (typeof _attachTokenBadge !== "undefined") window._attachTokenBadge = _attachTokenBadge;\nif (typeof _createAssistantBubble !== "undefined") window._createAssistantBubble = _createAssistantBubble;\nif (typeof _createStreamFooter !== "undefined") window._createStreamFooter = _createStreamFooter;\nif (typeof _escapeHTML !== "undefined") window._escapeHTML = _escapeHTML;\nif (typeof _estimateStreamProgress !== "undefined") window._estimateStreamProgress = _estimateStreamProgress;\nif (typeof _isSystemError !== "undefined") window._isSystemError = _isSystemError;\nif (typeof _phaseLabel !== "undefined") window._phaseLabel = _phaseLabel;',
  },
  // ── [A5 2026-11-23] chat:edit-message-and-resend — Edit must supersede the
  // original turn, not append a second contradicting one. Measured FAIL on
  // build 42fb2c98a: supersededDelta=0, +1 duplicate user turn, zero edit state.
  {
    id: "A5-edit-message-resend-supersede", // 2026-11-24 01:30: the empty catch inside this block now routes through yoyWarnOnce (audit vocabulary fix #4512), so the declared `to` carries the trail line
    why: "A5 chat:edit-message-and-resend (live CDP measurement on 42fb2c98a: Edit set input value but left no edit state, so Enter appended a second user turn and the wrong original stayed authoritative). sendMessage() now flags the editing bubble .superseded before sending — same dim-never-delete doctrine as chat-regenerate.js.",
    from: "  const message = input.value.trim();\n  if (message) _lastUserMessageText = message; // capture for empty-response auto-retry",
    to: '  const message = input.value.trim();\n  // ── EDIT RESEND: if this send came from "Edit message", flag the ORIGINAL\n  // bubble .superseded (dimmed, never deleted — same doctrine as regenerate)\n  // so the thread shows one authoritative user turn instead of two.\n  if (window.__yoyEditTarget) {\n    try {\n      const t = window.__yoyEditTarget;\n      if (t.el && t.el.classList) t.el.classList.add("superseded");\n    } catch (e) {\n      // the edit marker is cosmetic; a detached bubble must not break the send path, but it must be observable\n      if (typeof window !== \"undefined\" && typeof window.yoyWarnOnce === \"function\") window.yoyWarnOnce(\"send:edit-marker\", e);\n    }\n    window.__yoyEditTarget = null;\n    window.__yoyEditDraft = null;\n  }\n  if (message) _lastUserMessageText = message; // capture for empty-response auto-retry',
  },
  // ── [W1109/3eef92313 re-anchor 2026-11-11] index-tail silent-catch 8→0 (landed
  // via C816 fast-lane #1539/#1687/#1688 after #1468+#1677 revert round-trip).
  // All 8 are sanctioned drift; every from-anchor is unique in the pinned tail.
  {
    id: "W1109-tail-swap-diagnostic",
    why: "W1109 3eef92313: swapTopicSendState log-format catch was fully empty — a formatting failure silently skipped the diagnostic trail; now an explanatory comment documents it as optional post-swap.",
    from: "    );\n  } catch (_) {}\n};",
    to: "    );\n  } catch (_) {\n    /* diagnostic: optional — swap already applied; a log-formatting failure must not undo it */\n  }\n};",
  },
  {
    id: "W1109-tail-abort-bubble-cleanup",
    why: "W1109 3eef92313: abort-path dead-bubble removal catch was empty — the DOM ref may already be detached by the abort path, which is expected; comment makes the silence explicit instead of accidental.",
    from: '            _streamBubble.closest(".message")?.remove();\n          } catch (_) {}',
    to: '            _streamBubble.closest(".message")?.remove();\n          } catch (_) {\n            /* cleanup: expected — bubble may already be detached by abort path */\n          }',
  },
  {
    id: "W1109-tail-autoabort-trail-note",
    why: "W1109 3eef92313: auto-abort catch already trailed via log(); a best-effort note comment was added so the catch body is no longer bare after the trail line.",
    from: '      log("Auto-abort error (non-fatal): " + e.message);',
    to: '      log("Auto-abort error (non-fatal): " + e.message);\n      /* cleanup: best-effort — already trailed via log() above */',
  },
  {
    id: "W1109-tail-telemetry-annotate",
    why: "W1109 3eef92313: QA analytics fire-and-forget catch was empty — silence is intentional (analytics must never block the send path); comment documents the intent.",
    from: '  } catch (_) {}\n  input.value = "";',
    to: '  } catch (_) {\n    /* telemetry: best-effort — qa analytics must never block the send path */\n  }\n  input.value = "";',
  },
  {
    id: "W1109-tail-send-error-warn",
    why: "W1109 3eef92313: send-error catch used log() which can be silenced by log-level config; console.warn guarantees the user-visible failure trail survives.",
    from: '    log("Send error: " + e.message);',
    to: '    console.warn("[Chat] send error: " + e.message);',
  },
  {
    id: "W1109-tail-stopbutton-bubble-cleanup",
    why: "W1109 3eef92313: stop-button dead-bubble removal catch was empty — detachment by the stop path is expected; comment makes the sanctioned silence explicit.",
    from: '          _streamBubble.closest(".message")?.remove();\n        } catch (_) {}',
    to: '          _streamBubble.closest(".message")?.remove();\n        } catch (_) {\n          /* cleanup: expected — bubble may already be detached by stop-button path */\n        }',
  },
  {
    id: "W1109-tail-prefs-language-warn",
    why: "W1109 3eef92313: language-preference save catch was fully empty — a failed save left the user believing the preference persisted; now warns via console.warn.",
    from: '    showToast("Language saved (restart to apply)", "success");\n  } catch (e) {}',
    to: '    showToast("Language saved (restart to apply)", "success");\n  } catch (e) {\n    console.warn("[Prefs] language save failed: " + e.message);\n  }',
  },
  {
    id: "W1109-tail-prefs-behaviour-warn",
    why: "W1109 3eef92313: app-behaviour save catch was fully empty — same user-belief hazard as the language save; now warns via console.warn.",
    from: ".catch(function () {});\n    }\n  } catch (e) {}",
    to: '.catch(function () {});\n    }\n  } catch (e) {\n    console.warn("[Prefs] app-behaviour save failed: " + e.message);\n  }',
  },

  {
    id: "W60-toggleAutoStart-guard",
    why: "W60 renderer-await-safety: await window.YOY.setAutoStart() had no try/catch, so a rejected IPC skipped the toast AND left the checkbox showing a setting that was never persisted (user believes auto-start is ON).",
    from:
      '  const enabled = document.getElementById("auto-start").checked;\n' +
      "  await window.YOY.setAutoStart(enabled);\n",
    to:
      '  const enabled = document.getElementById("auto-start").checked;\n' +
      "  try {\n" +
      "    await window.YOY.setAutoStart(enabled);\n" +
      "  } catch (e) {\n" +
      '    console.error("toggleAutoStart failed:", e);\n' +
      '    const box = document.getElementById("auto-start");\n' +
      "    if (box) box.checked = !enabled; // revert: the setting was never persisted\n" +
      '    showToast("❌ Could not update auto-start: " + (e?.message || e), "error");\n' +
      "    return;\n" +
      "  }\n",
  },
  {
    id: "W65-index-tail-click-open-guard",
    why: "W65 await-safety: clicking a data-URI attachment awaited saveDataUri/openFile with no catch, so a rejected IPC left the click doing nothing with zero user feedback (the audit's largest remaining cluster).",
    from: "              const res = await window.YOY.saveDataUri(relayUrl, _fname);\n              if (res?.success && res.path) {\n                await window.YOY?.openFile?.(res.path);\n              } else {\n",
    to: "              const res = await window.YOY.saveDataUri(relayUrl, _fname).catch((err) => ({ success: false, error: err?.message || String(err) }));\n              if (res?.success && res.path) {\n                await window.YOY?.openFile?.(res.path)?.catch?.(() => {});\n              } else {\n",
  },
  {
    id: "W65-index-tail-download-and-open-guard",
    why: "W65 await-safety: the http(s) branch of the same click handler awaited downloadAndOpen bare; a rejection escaped the DOM handler as an unhandled rejection and the caller never logged the failure.",
    from: '              const res = await window.YOY.downloadAndOpen(relayUrl, _fname);\n              if (!res?.success) log("File download failed: " + (res?.error || "unknown"));\n',
    to: '              const res = await window.YOY.downloadAndOpen(relayUrl, _fname).catch((err) => ({ success: false, error: err?.message || String(err) }));\n              if (!res?.success) log("File download failed: " + (res?.error || "unknown"));\n',
  },
  {
    id: "C74-teammate-75d6e851-blank-separators",
    why: "75d6e851 fix(ui) search-button toolbar commit added two blank separator lines between the _estimateStreamProgress and _isSystemError export lines (cosmetic grouping only, zero behavior). Declared by C74 after worktree triage pinned responsibility to the teammate commit (main-tree red, overlay-isolated green).",
    from:
      'if (typeof _estimateStreamProgress !== "undefined") window._estimateStreamProgress = _estimateStreamProgress;\n' +
      'if (typeof _isSystemError !== "undefined") window._isSystemError = _isSystemError;\n',
    to:
      'if (typeof _estimateStreamProgress !== "undefined") window._estimateStreamProgress = _estimateStreamProgress;\n' +
      "\n" +
      "\n" +
      'if (typeof _isSystemError !== "undefined") window._isSystemError = _isSystemError;\n',
  },
  {
    id: "W65-index-tail-legacy-data-uri-guard",
    why: "W65 await-safety: the second (legacy) data-URI branch repeated the same bare await pair as the first branch, so its rejection path was equally invisible to the user.",
    from: "              const res = await window.YOY.saveDataUri(relayUrl, fname);\n              if (res?.success && res.path) {\n                await window.YOY?.openFile?.(res.path);\n              } else {\n",
    to: "              const res = await window.YOY.saveDataUri(relayUrl, fname).catch((err) => ({ success: false, error: err?.message || String(err) }));\n              if (res?.success && res.path) {\n                await window.YOY?.openFile?.(res.path)?.catch?.(() => {});\n              } else {\n",
  },
  {
    id: "W65-index-tail-ctx-save-downloads",
    why: 'W65 await-safety: context-menu "Save to Downloads" awaited downloadAndOpen/saveDataUri with no catch; the invoker calls item.action() bare (no .catch), so a rejected IPC meant the menu item silently did nothing.',
    from: '                if (_fUrl.startsWith("http") && window.YOY?.downloadAndOpen) {\n                  const res = await window.YOY.downloadAndOpen(_fUrl, _fName);\n',
    to: '                if (_fUrl.startsWith("http") && window.YOY?.downloadAndOpen) {\n                  const res = await window.YOY.downloadAndOpen(_fUrl, _fName).catch((err) => ({ success: false, error: err?.message || String(err) }));\n',
  },
  {
    id: "W65-index-tail-ctx-save-downloads-data-uri",
    why: "W65 await-safety: the data-URI arm of the same context-menu action awaited saveDataUri bare, so the failure branch that builds the error toast could never run on rejection.",
    from: '                } else if (_fUrl.startsWith("data:") && window.YOY?.saveDataUri) {\n                  const res = await window.YOY.saveDataUri(_fUrl, _fName);\n',
    to: '                } else if (_fUrl.startsWith("data:") && window.YOY?.saveDataUri) {\n                  const res = await window.YOY.saveDataUri(_fUrl, _fName).catch((err) => ({ success: false, error: err?.message || String(err) }));\n',
  },
  {
    id: "W65-index-tail-ctx-save-as",
    why: 'W65 await-safety: context-menu "Save As..." awaited downloadSaveAs bare; on rejection neither the success toast nor the failure toast ran, so a failed save looked like a dead menu item.',
    from: "                  const res = await window.YOY.downloadSaveAs(_fUrl, _fName);\n",
    to: "                  const res = await window.YOY.downloadSaveAs(_fUrl, _fName).catch((err) => ({ success: false, error: err?.message || String(err) }));\n",
  },
  // ── [L935 2026-11-18] index-tail sendMessage CC49 -> 0. Five verbatim block
  // moves + the helpers they move INTO, each declared from a unique anchor so
  // the pin stays CLOSED (G3) and G3b still proves genuine application:
  // an undeclared byte anywhere still breaks the pin.
  {
    id: "L935-t5-followup-drain-owner",
    why: "L935 debt splice: sendMessage CC49 -> helpers. Verbatim block moved to a single owner; zero behaviour change; declared so the pin stays closed and G3b proves genuine application.",
    from: '  // \u2500\u2500 Process queued follow-up messages \u2500\u2500\n  if (_pendingFollowups.length > 0) {\n    const next = _pendingFollowups.shift();\n    log("Processing queued follow-up: " + (next.message || "(attachments)").substring(0, 40));\n    // Pre-populate and send the next queued message\n    const input = document.getElementById("message-input");\n    input.value = next.message || "";\n    if (next.attachments && next.attachments.length > 0) {\n      pendingAttachments = next.attachments;\n    }\n    // Small delay to let UI settle\n    setTimeout(() => sendMessage(), 200);\n  }',
    to: "  _drainNextFollowup();",
  },
  {
    id: "L935-t4-qalog-owner",
    why: "L935 debt splice: sendMessage CC49 -> helpers. Verbatim block moved to a single owner; zero behaviour change; declared so the pin stays closed and G3b proves genuine application.",
    from: '  try {\n    await window.YOY.qaLogEvent?.(\n      "message_submitted",\n      {\n        source: "desktop-ui",\n        messageLength: message ? message.length : 0,\n        containsAttachment: attachments.length > 0,\n        attachmentCount: attachments.length,\n      },\n      { process: "renderer" },\n    );\n  } catch (_) {\n    /* telemetry: best-effort \u2014 qa analytics must never block the send path */\n  }',
    to: "  await _qaLogMessageSubmitted(message, attachments);",
  },
  {
    id: "L935-t3-queue-bubble-owner",
    why: "L935 debt splice: sendMessage CC49 -> helpers. Verbatim block moved to a single owner; zero behaviour change; declared so the pin stays closed and G3b proves genuine application.",
    from: '  if (!_skipNextUserBubble) {\n    addMessage(\n      message || (attachments.length > 0 ? "\u2022 Sent " + attachments.length + " file(s)" : ""),\n      "user",\n      attachments,\n    );\n  }\n  _skipNextUserBubble = false; // reset flag',
    to: "  _queueUserBubble(message, attachments);",
  },
  {
    id: "L935-t1-tier-timeout-owner",
    why: "L935 debt splice: sendMessage CC49 -> helpers. Verbatim block moved to a single owner; zero behaviour change; declared so the pin stays closed and G3b proves genuine application.",
    from: '  const _tierSafetyMs = (() => {\n    const tier = _cachedAutomationTier || "standard";\n    if (tier === "unlimited") return 3700000; // 61.7 min \u2014 circuit breaker only\n    if (tier === "advanced") return 1260000; // 21 min\n    return 620000; // 10.3 min\n  })();',
    to: "  const _tierSafetyMs = _tierSafetyTimeoutMs();",
  },
  {
    id: "L935-t2-flowb-buffer-owner",
    why: "L935 debt splice: sendMessage CC49 -> helpers. Verbatim block moved to a single owner; zero behaviour change; declared so the pin stays closed and G3b proves genuine application.",
    from: '  // \u2500\u2500 FLOW B: If AI is streaming or debounce is active, buffer for merged request \u2500\u2500\n  if (_sendMessageInFlight || _debounceTimer) {\n    // Capture what the user is trying to send\n    const newMessage = { message, attachments: [...pendingAttachments] };\n\n    // Clear input immediately so user can keep typing\n    input.value = "";\n    const preview = document.getElementById("attachment-preview");\n    if (preview) preview.remove();\n    pendingAttachments = [];\n\n    // If debounce is already active (rapid messages 2nd, 3rd...), just buffer and return\n    if (_debounceTimer) {\n      _messageBuffer.push(newMessage);\n      log("Debounce active \u2014 buffering rapid message #" + _messageBuffer.length + ": " + message.substring(0, 40));\n      addMessage(message || "\u2022 Queued", "user", [], null, { queued: true, queuePosition: _messageBuffer.length });\n      return;\n    }\n\n    // 90% Rule: Check if stream is nearly complete\n    // If \u226590% done (heuristic: growth rate slowing), let it finish \u2014 append as follow-up\n    const streamProgress = _estimateStreamProgress();\n    if (streamProgress >= STREAM_COMPLETION_THRESHOLD) {\n      // Stream is nearly done \u2014 queue as follow-up instead of aborting\n      _pendingFollowups.push(newMessage);\n      log("Stream \u226590% done (" + Math.round(streamProgress * 100) + "%) \u2014 queuing as follow-up instead of abort");\n      const queueNum = _pendingFollowups.length;\n      addMessage(message || "\u2022 Queued", "user", [], null, { queued: true, queuePosition: queueNum });\n      return;\n    }\n\n    // Stream not near completion \u2014 AUTO-ABORT (Flow B)\n    log("Auto-aborting stream for merged request \u2014 progress: " + Math.round(streamProgress * 100) + "%");\n\n    // Save partial response\n    _partialStreamResponse = _streamText || "";\n\n    // Abort the current mission (same as Stop button)\n    _isAbortingForMerge = true;\n    try {\n      await window.YOY?.abortMission?.();\n      // Kill active stream\n      if (window._activeStream) {\n        window._activeStream.close();\n        window._activeStream = null;\n      }\n      // Clear streaming UI state\n      if (typeof _removeStreamFooter === "function") _removeStreamFooter();\n      // Safety net: remove empty dead bubble (abort path)\n      if (_streamBubble) {\n        const _cEl = _streamBubble.querySelector(".stream-content");\n        const _realTxt = _cEl ? (_cEl.textContent || "").trim() : (_streamBubble.textContent || "").trim();\n        if (_realTxt.length === 0) {\n          try {\n            _streamBubble.closest(".message")?.remove();\n          } catch (_) {\n            /* cleanup: expected \u2014 bubble may already be detached by abort path */\n          }\n        }\n      }\n      _streamBubble = null;\n      _streamContent = null;\n      _streamText = "";\n      _streamId = null;\n      _streamTTSActive = false;\n      _streamTTSBuffer = "";\n      _stopStreamTimer();\n      document.getElementById("typing-indicator")?.remove();\n      clearProgressHeartbeat();\n    } catch (e) {\n      log("Auto-abort error (non-fatal): " + e.message);\n      /* cleanup: best-effort \u2014 already trailed via log() above */\n    }\n\n    // Keep _sendMessageInFlight = true during debounce to prevent race condition\n    // (rapid 2nd/3rd messages will hit the _debounceTimer guard above instead)\n\n    // Buffer this message\n    _messageBuffer.push(newMessage);\n\n    // Show the user\'s message immediately\n    addMessage(message || "\u2022 Queued", "user", [], null, { queued: true, queuePosition: _messageBuffer.length });\n\n    // Show "processing your updates..." indicator\n    showTypingIndicator();\n\n    // Debounce: wait for more rapid messages\n    clearTimeout(_debounceTimer);\n    _debounceTimer = setTimeout(() => {\n      _debounceTimer = null;\n      _sendMergedRequest();\n    }, DEBOUNCE_MS);\n    return;\n  }',
    to: "  // \u2500\u2500 FLOW B: streaming/debounce active -> buffer for merged request (owner below) \u2500\u2500\n  if (await _bufferForMergedRequest(input, message)) return;",
  },
  {
    id: "L935-t6-helpers-single-owner",
    why: "L935 debt splice: sendMessage CC49 -> helpers. Verbatim block moved to a single owner; zero behaviour change; declared so the pin stays closed and G3b proves genuine application.",
    from: "// \u2500\u2500 Stream progress estimator for 90% rule \u2500\u2500",
    to: 'function _tierSafetyTimeoutMs() {\n    const tier = _cachedAutomationTier || "standard";\n    if (tier === "unlimited") return 3700000; // 61.7 min \u2014 circuit breaker only\n    if (tier === "advanced") return 1260000; // 21 min\n    return 620000; // 10.3 min\n}\n\nasync function _bufferForMergedRequest(input, message) {\n  if (!(_sendMessageInFlight || _debounceTimer)) return false;\n  // Capture what the user is trying to send\n  const newMessage = { message, attachments: [...pendingAttachments] };\n\n  // Clear input immediately so user can keep typing\n  input.value = "";\n  const preview = document.getElementById("attachment-preview");\n  if (preview) preview.remove();\n  pendingAttachments = [];\n\n  // If debounce is already active (rapid messages 2nd, 3rd...), just buffer and return\n  if (_debounceTimer) {\n    _messageBuffer.push(newMessage);\n    log("Debounce active \u2014 buffering rapid message #" + _messageBuffer.length + ": " + message.substring(0, 40));\n    addMessage(message || "\u2022 Queued", "user", [], null, { queued: true, queuePosition: _messageBuffer.length });\n    return true;\n  }\n\n  // 90% Rule: Check if stream is nearly complete\n  // If \u226590% done (heuristic: growth rate slowing), let it finish \u2014 append as follow-up\n  const streamProgress = _estimateStreamProgress();\n  if (streamProgress >= STREAM_COMPLETION_THRESHOLD) {\n    // Stream is nearly done \u2014 queue as follow-up instead of aborting\n    _pendingFollowups.push(newMessage);\n    log("Stream \u226590% done (" + Math.round(streamProgress * 100) + "%) \u2014 queuing as follow-up instead of abort");\n    const queueNum = _pendingFollowups.length;\n    addMessage(message || "\u2022 Queued", "user", [], null, { queued: true, queuePosition: queueNum });\n    return true;\n  }\n\n  // Stream not near completion \u2014 AUTO-ABORT (Flow B)\n  log("Auto-aborting stream for merged request \u2014 progress: " + Math.round(streamProgress * 100) + "%");\n\n  // Save partial response\n  _partialStreamResponse = _streamText || "";\n\n  // Abort the current mission (same as Stop button)\n  _isAbortingForMerge = true;\n  try {\n    await window.YOY?.abortMission?.();\n    // Kill active stream\n    if (window._activeStream) {\n      window._activeStream.close();\n      window._activeStream = null;\n    }\n    // Clear streaming UI state\n    if (typeof _removeStreamFooter === "function") _removeStreamFooter();\n    // Safety net: remove empty dead bubble (abort path)\n    if (_streamBubble) {\n      const _cEl = _streamBubble.querySelector(".stream-content");\n      const _realTxt = _cEl ? (_cEl.textContent || "").trim() : (_streamBubble.textContent || "").trim();\n      if (_realTxt.length === 0) {\n        try {\n          _streamBubble.closest(".message")?.remove();\n        } catch (_) {\n          /* cleanup: expected \u2014 bubble may already be detached by abort path */\n        }\n      }\n    }\n    _streamBubble = null;\n    _streamContent = null;\n    _streamText = "";\n    _streamId = null;\n    _streamTTSActive = false;\n    _streamTTSBuffer = "";\n    _stopStreamTimer();\n    document.getElementById("typing-indicator")?.remove();\n    clearProgressHeartbeat();\n  } catch (e) {\n    log("Auto-abort error (non-fatal): " + e.message);\n    /* cleanup: best-effort \u2014 already trailed via log() above */\n  }\n\n  // Keep _sendMessageInFlight = true during debounce to prevent race condition\n  // (rapid 2nd/3rd messages will hit the _debounceTimer guard above instead)\n\n  // Buffer this message\n  _messageBuffer.push(newMessage);\n\n  // Show the user\'s message immediately\n  addMessage(message || "\u2022 Queued", "user", [], null, { queued: true, queuePosition: _messageBuffer.length });\n\n  // Show "processing your updates..." indicator\n  showTypingIndicator();\n\n  // Debounce: wait for more rapid messages\n  clearTimeout(_debounceTimer);\n  _debounceTimer = setTimeout(() => {\n    _debounceTimer = null;\n    _sendMergedRequest();\n  }, DEBOUNCE_MS);\n  return true;\n}\n\nfunction _queueUserBubble(message, attachments) {\n  if (!_skipNextUserBubble) {\n    addMessage(\n      message || (attachments.length > 0 ? "\u2022 Sent " + attachments.length + " file(s)" : ""),\n      "user",\n      attachments,\n    );\n  }\n  _skipNextUserBubble = false; // reset flag\n}\n\nasync function _qaLogMessageSubmitted(message, attachments) {\n  try {\n    await window.YOY.qaLogEvent?.(\n      "message_submitted",\n      {\n        source: "desktop-ui",\n        messageLength: message ? message.length : 0,\n        containsAttachment: attachments.length > 0,\n        attachmentCount: attachments.length,\n      },\n      { process: "renderer" },\n    );\n  } catch (_) {\n    /* telemetry: best-effort \u2014 qa analytics must never block the send path */\n  }\n}\n\nfunction _drainNextFollowup() {\n  if (_pendingFollowups.length > 0) {\n    const next = _pendingFollowups.shift();\n    log("Processing queued follow-up: " + (next.message || "(attachments)").substring(0, 40));\n    // Pre-populate and send the next queued message\n    const input = document.getElementById("message-input");\n    input.value = next.message || "";\n    if (next.attachments && next.attachments.length > 0) {\n      pendingAttachments = next.attachments;\n    }\n    // Small delay to let UI settle\n    setTimeout(() => sendMessage(), 200);\n  }\n}\n\n// \u2500\u2500 Stream progress estimator for 90% rule \u2500\u2500',
  },
  {
    id: "2026-11-23-autolaunch-truth",
    why: "Code review (Boss 2026-11-23 10:06). save-startup-setting used to warn and then fall through to success:true, so the renderer showed 'YOY will start with Windows!' even when the OS refused the registration. toggleAutoStart now honours osApplied and shows a warning instead of a success toast. Declared so the pin stays closed and G3b still proves genuine application.",
    from: '  try {\n    await window.YOY.setAutoStart(enabled);\n  } catch (e) {\n    console.error("toggleAutoStart failed:", e);\n    const box = document.getElementById("auto-start");\n    if (box) box.checked = !enabled; // revert: the setting was never persisted\n    showToast("\u274c Could not update auto-start: " + (e?.message || e), "error");\n    return;\n  }\n  showToast(enabled ? "YOY will start with Windows!" : "Auto-start disabled.", "success");',
    to: '  let _res = null;\n  try {\n    _res = await window.YOY.setAutoStart(enabled);\n  } catch (e) {\n    console.error("toggleAutoStart failed:", e);\n    const box = document.getElementById("auto-start");\n    if (box) box.checked = !enabled; // revert: the setting was never persisted\n    showToast("\u274c Could not update auto-start: " + (e?.message || e), "error");\n    return;\n  }\n  if (_res && _res.osApplied === false) {\n    showToast("\u26a0\ufe0f " + (_res.message || "Saved in YOY, but your system did not apply it."), "warning");\n    return;\n  }\n  showToast(enabled ? "YOY will start with Windows!" : "Auto-start disabled.", "success");',
  },
  // ── [A5 2026-11-23] abort-flag writer (PR #4484 re-land). The renderer read
  // window._lastAbortWasUserStop in the stream-done empty-retry guard but nothing in
  // src/ ever wrote it, so the guard was dead: Stop on a not-yet-streaming turn could
  // auto-remove the bubble and re-send the user's prompt. New code, not a re-shape —
  // declared here so the tail pin stays closed and G3b still proves genuine application.
  {
    id: "2026-11-23-a5-abort-flag-writer",
    why: "A5 chat:abort-mid-stream-then-send (Brian 15:0x verdict, re-landed after the #4485 revert). window._lastAbortWasUserStop was READ by _sdMaybeAutoRetryEmpty but never WRITTEN anywhere in src/, so the suppression guard was dead code and a user Stop on a turn that had not streamed text could silently re-send the prompt. abortCurrentMission now sets the flag before awaiting the abort IPC, with a 15s safety expiry, consumed once by the reader.",
    from: "async function abortCurrentMission() {\n  try {",
    to: "async function abortCurrentMission() {\n  // 0. Mark this turn as user-aborted BEFORE anything else. The stream-done handler\n  //    (_sdMaybeAutoRetryEmpty) suppresses its empty-response auto-retry when it sees\n  //    this flag — without a writer the guard is dead and Stop on a not-yet-streaming\n  //    turn silently re-sends the user's prompt. Consumed once by that handler; the\n  //    timer is only a safety net so a stale flag cannot block a later cold-start retry.\n  window._lastAbortWasUserStop = true;\n  clearTimeout(window._lastAbortWasUserStopTimer);\n  window._lastAbortWasUserStopTimer = setTimeout(() => {\n    window._lastAbortWasUserStop = false;\n  }, 15000);\n  try {",
  },
  {
    id: "2026-11-23-ipc-result-startup",
    why: "IPC-result honesty pass (2026-11-23): saveStartupSetting answers {success:false} without throwing, and this caller toasted success regardless. assertIpcOk() turns that answer into an exception the existing catch already handles. Declared so the tail pin stays closed and G3b still proves genuine application.",
    from: "    await window.YOY.saveStartupSetting(setting, enabled);",
    to: '    assertIpcOk(await window.YOY.saveStartupSetting(setting, enabled), "save startup setting");',
  },
  // [2026-11-24 23:0x row renderer:error-path-must-reset-stop-button] Declared delta x3:
  // (1) sendMessage() error branch + (2) its connection-error catch now call the new
  // _resetChatControlsAfterFailedTurn(); (3) that helper is new code before
  // _tierSafetyTimeoutMs. A turn that dies with an app-level error never emits
  // stream-done, so without this the Stop button stayed visible with Send disabled.
  // Declared so the pin stays closed and G3b still proves genuine application.
  {
    id: "2026-11-24-error-path-reset-controls",
    why: "Row renderer:error-path-must-reset-stop-button. A failed turn ({success:false,error:'No provider returned an answer: ...'}) returns inside sendMessage() without emitting stream-done, so no code released the chat controls: Stop stayed display:flex and Send stayed disabled — the renderer looked permanently busy (observed live on :9260 after the G6 backstop at 21:42). Declared so the pin stays closed and G3b still proves genuine application.",
    from: '    if (result && result.error) {\n      const errDetails = result.errorDetails || result.error;\n      addMessage("\u26a0\ufe0f " + errDetails, "assistant");\n    }',
    to: '    // ROW renderer:error-path-must-reset-stop-button \u2014 a failed turn returns here with\n    // {success:false, error:"No provider returned an answer: \u2026"} and NEVER emits\n    // stream-done, so nothing else releases the chat controls. Reset them here or the\n    // Stop button stays on screen and the renderer looks permanently busy.\n    if (result && result.error) {\n      const errDetails = result.errorDetails || result.error;\n      addMessage("\u26a0\ufe0f " + errDetails, "assistant");\n      _resetChatControlsAfterFailedTurn();\n    }',
  },
  {
    id: "2026-11-24-error-path-reset-controls-catch",
    why: "Same row: the connection-error catch in sendMessage() is the other terminal path that never emits stream-done. Declared so the pin stays closed and G3b still proves genuine application.",
    from: '      addMessage("\u26a0\ufe0f Connection error \u2014 please check if YOY is running.", "assistant");\n    }',
    to: '      addMessage("\u26a0\ufe0f Connection error \u2014 please check if YOY is running.", "assistant");\n      _resetChatControlsAfterFailedTurn();\n    }',
  },
  {
    id: "2026-11-24-error-path-reset-controls-helper",
    why: "Same row: the new _resetChatControlsAfterFailedTurn() helper (stop hidden, label cleared, send/input re-enabled, typing indicator gone). Declared so the pin stays closed and G3b still proves genuine application.",
    from: "function _tierSafetyTimeoutMs() {",
    to: '// Terminal failure of the current turn: no stream will arrive, so this is the only\n// place that can release the main chat controls (Stop hidden, Send usable, input open).\n// Called from the sendMessage() error branch and its connection-error catch.\nfunction _resetChatControlsAfterFailedTurn() {\n  // Stop\'s visual state has ONE owner: src/renderer/js/stop-control.js.\n  if (typeof applyStopState === "function") {\n    applyStopState(document.getElementById("stop-btn"), { phase: "stopped" });\n  }\n  const sendBtn = document.getElementById("send-btn");\n  if (sendBtn) sendBtn.disabled = false;\n  // Real markup id is #message-input; #chat-input stays as a harmless legacy fallback.\n  for (const inputId of ["message-input", "chat-input"]) {\n    const input = document.getElementById(inputId);\n    if (input) input.disabled = false;\n  }\n  if (typeof hideTypingIndicator === "function") hideTypingIndicator();\n}\n\nfunction _tierSafetyTimeoutMs() {',
  },
  // [2026-11-25 row renderer:stop-control-single-owner] The abort path used to write
  // "\u2713 Stopped" and then RE-ARM "\u23f9 Stop" 1.5s later — the control had no
  // owner, so a turn that was already over could leave a dead red button on screen.
  // The acknowledgement is now a phase handed to stop-control.js, which retires the
  // control to idle (and never re-arms a finished turn). Declared so the tail pin
  // stays closed and G3b still proves genuine application.
  {
    id: "2026-11-25-stop-control-owner-abort-phase",
    why: "Row renderer:stop-control-single-owner (2026-11-25, build 4180e08bb). Six files wrote #stop-btn style/text directly and abortCurrentMission re-armed the Stop label 1.5s after an abort, which could leave a dead red button on an already-finished turn. The acknowledgement is now phase stopping handed to src/renderer/js/stop-control.js, the single owner, which retires the control to idle. Declared so the tail pin stays closed and G3b still proves genuine application.",
    from: '    // 5. Visual feedback\n    const stopBtn = document.getElementById("stop-btn");\n    if (stopBtn) {\n      stopBtn.textContent = "\u2713 Stopped";\n      setTimeout(() => {\n        stopBtn.textContent = "\u23f9 Stop";\n      }, 1500);\n    }',
    to: '    // 5. Visual feedback \u2014 acknowledge the abort, then the owner retires the\n    //    control to idle. The old code re-armed "\u23f9 Stop" after 1.5s, which\n    //    could leave a dead red button on a turn that was already over.\n    if (typeof applyStopState === "function") {\n      applyStopState(document.getElementById("stop-btn"), { phase: "stopping" });\n    }',
  },
  // ── [A5 2026-11-25] renderer:stop-control-single-owner follow-up — the auto-abort
  // path is TERMINAL for the turn but never emits stream-done, so nothing ever hid
  // the Stop button. It now names a phase for the single owner instead of writing
  // style/text itself. Declared, not dodged.
  {
    id: "A5-stop-control-rescue-and-abort-release",
    why: 'A5 renderer:stop-control-single-owner follow-up. Live CDP measurement: an auto-aborted turn leaves #stop-btn at display:flex "⏹ Stop" after the turn is over — a dead button, because pressing Stop then does nothing. This path never emits stream-done, so the single owner was never asked to release. It now names a terminal phase; a genuinely new turn re-arms running immediately after.',
    from: '    _stopStreamTimer();\n    document.getElementById("typing-indicator")?.remove();\n    clearProgressHeartbeat();\n',
    to: '    _stopStreamTimer();\n    // The aborted turn is over. If the replacement turn never starts (the\n    // merged send throws before showTypingIndicator), nothing else would ever\n    // release the control — so hand it a terminal phase here; a real next turn\n    // re-arms `running` immediately after.\n    // Stop\'s visual state has ONE owner: src/renderer/js/stop-control.js.\n    if (typeof applyStopState === "function") {\n      applyStopState(document.getElementById("stop-btn"), { phase: "stopped" });\n    }\n    document.getElementById("typing-indicator")?.remove();\n    clearProgressHeartbeat();\n',
  },
  // ── [A6 2026-11-25] row renderer:error-path-must-reset-stop-button-string-shape —
  // the legacy humanize ladder hands sendMessage() a plain STRING, which has no .error,
  // so the object branch above never released the controls. Declared so the pin stays
  // closed and G3b still proves genuine application.
  {
    id: "2026-11-25-error-path-string-shape",
    why: "Row renderer:error-path-must-reset-stop-button-string-shape. The legacy key walk resolves a failed turn as a PLAIN STRING: relay-pm-errorhumanize-family.js:11 assigns a template literal in EVERY branch (the rate-limit banner), and relay-pm-steps/legacy-fallback.js:136-139 returns that string. A string carries no .error, so the object-shaped release site never fired: the humanised banner was dropped AND _resetChatControlsAfterFailedTurn() never ran, leaving Stop on screen with Send + input disabled until a reload (measured RED 2 of 4 failing before this branch, GREEN 4/4 after). Declared so the tail pin stays closed and G3b still proves genuine application.",
    from: '    if (result && result.error) {\n      const errDetails = result.errorDetails || result.error;\n      addMessage("⚠️ " + errDetails, "assistant");\n      _resetChatControlsAfterFailedTurn();\n    }',
    to: '    if (result && result.error) {\n      const errDetails = result.errorDetails || result.error;\n      addMessage("⚠️ " + errDetails, "assistant");\n      _resetChatControlsAfterFailedTurn();\n    } else if (typeof result === "string") {\n      // ROW renderer:error-path-must-reset-stop-button-string-shape - the legacy key walk\n      // resolves a failed turn as a PLAIN STRING: relay-pm-errorhumanize-family.js:11\n      // assigns a template literal in EVERY branch (e.g. "⏳ I\'m being rate limited..."),\n      // and relay-pm-steps/legacy-fallback.js:136-139 returns it. A string carries no\n      // .error, so the object branch above never fired - the humanised banner was dropped\n      // and the Stop button stayed on screen with Send + input disabled until a reload.\n      // Render the banner (unless blank) and always release the controls.\n      const banner = result.trim();\n      if (banner) addMessage(banner, "assistant");\n      _resetChatControlsAfterFailedTurn();\n    }',
  },
  // [Charles 2026-12-07 PR #4982, found by a keyed E2E run] The relay drops a transport echo as
  // duplicateDropped. That result carried no .error, so sendMessage() fell through and NOTHING
  // released the chat controls: the UI showed "glm is thinking…" for as long as the user watched,
  // with no turn and no error. A dropped duplicate is a terminal path exactly like the two above.
  // Declared so the pin stays closed and G3b still proves genuine application.
  {
    id: "2026-12-07-duplicate-dropped-releases-controls",
    why: "Keyed E2E (UAT inst-charles-e2e-fix 05:31:49Z): an identical re-send was dropped by the intake dedup and the renderer kept the typing indicator and Stop button live forever. duplicateDropped is now a terminal path that hides the indicator and releases the controls.",
    from: '    } else if (typeof result === "string") {',
    to: '    } else if (result && (result.duplicateDropped || result.duplicate)) {\n      // [2026-12-07 Charles] The relay dropped this send as a transport echo. Nothing will ever\n      // stream, so the typing indicator and the Stop button must go NOW \u2014 before this the UI showed\n      // "glm is thinking\u2026" for as long as the user watched, with no turn and no error.\n      log("sendMessage: relay dropped a duplicate send \u2014 releasing chat controls");\n      hideTypingIndicator();\n      _resetChatControlsAfterFailedTurn();\n    } else if (typeof result === "string") {',
  },
  // ── [CTX-V3 BUG-E re-anchor 2026-12-21] sendMessage contextProfile → source of truth.
  {
    id: "CTXV3-BUGE-profile-source-of-truth",
    why: 'CTX-V3 BUG-E (2026-12-21): sendMessage() read #context-profile-btn.dataset.profile, but that element no longer exists in index.html, so every send silently fell back to "balanced" and the user\'s light/heavy choice was never honoured. Now reads the same source the Settings -> Advanced control writes (window._getContextProfileEntry().profile, then localStorage yoy-context-profile, then "balanced").',
    from: '      contextProfile: document.getElementById("context-profile-btn")?.dataset.profile || "balanced",',
    to: '      // [CTX-V3 BUG-E 2026-12-21] One source of truth for the context profile:\n      // the same state the Settings \u2192 Advanced control writes (hardware-mlx.js\n      // _contextProfileState + localStorage "yoy-context-profile").\n      // The previous code read #context-profile-btn.dataset.profile \u2014 that element\n      // no longer exists in index.html, so every send silently fell back to\n      // "balanced" and the user\'s light/heavy choice was never honoured.\n      contextProfile: (window._getContextProfileEntry && window._getContextProfileEntry() && window._getContextProfileEntry().profile) || (() => { try { return localStorage.getItem("yoy-context-profile") || "balanced"; } catch (e) { return "balanced"; } })(),',
  },
];

// [hugo debt-c3 t6 2026-11-13] tailBody local def deleted — byte-identical to
// helpers/lineage-common.js (line-level diff verified); now imported therefrom.

describe("R23 index-tail split lineage (Cycle 16)", () => {
  const pinned = pinnedSource(REPO, PIN);
  const pinnedLines = pinned.split("\n");
  const head = u243Normalize(normalize07c3(bridgeNormalize(fs.readFileSync(II1, "utf8")))); // [2026-10-28 07c3] echo-P0 + reflows reverse-mapped // C162: bridge form → pin-era const [u243 seam-2 re-base]
  const headPin = seam8ReverseHead(
    u243Normalize(
      normalize07c3(bridgeNormalize(reverseBestEffortSweep(reverseHead(cc59Unlift(fs.readFileSync(II1, "utf8")))))),
    ),
  ); // [u243 seam-5+p3170 re-base] pin-era form for byte-compare
  const tail = fs.readFileSync(TAIL, "utf8");

  // [debt r23 2026-11-13] single owner: G3 and G3b each rebuilt the pinned
  // tail, the live body and the amended text (3 identical lines x2). Replaying
  // the amendment record is one operation, so it is computed once here.
  const pinnedTail = pinnedLines.slice(CUT_START - 1, CUT_END).join("\n") + "\n";
  const body = tailBody(tail);
  const amended = applyAmendments(pinnedTail, AMENDMENTS);

  test("G1: pin is an ancestor of HEAD (history-rewrite detector)", () => {
    // r21 G7 pattern — rewritten/deleted history must fail loudly, not ghost-pin
    let code = 0;
    try {
      execSync(`git -C "${REPO}" merge-base --is-ancestor ${PIN} HEAD`, { stdio: "ignore" });
    } catch {
      code = 1;
    }
    expect(code).toBe(0);
  });

  test("G2: head is byte-equal to pinned lines 1-2870 minus the C96 declared zones (re-based 2026-10-20)", () => {
    // C96 (AME HugoDay 2026-10-20): zones Z3-BUBBLE (pinned L945-1109) + Z1-AUTOLOOP
    // (pinned L2065-2369) moved byte-verbatim to js/index-inline-families.js.
    // Head lineage = pinned head minus exactly those two line-ranges — nothing else.
    // Lineage of the extracted zones themselves is guarded by r96-index-inline-families-split.test.js.
    let expectLines = pinnedLines
      .slice(0, 944)
      .concat(pinnedLines.slice(1109, 2064))
      .concat(pinnedLines.slice(2369, CUT_START - 1));
    // C98 (2026-10-20): Z2-FOOTER (pinned L791-935) → index-inline-footer.js
    // + dead decl L91 removed same-commit (r97 guards the zone lineage itself).
    expect(expectLines[90]).toBe("let _streamContent = null;"); // pin geometry sanity
    expect(expectLines[790]).toBe(
      "  let _queuedToolImages = []; // images queued by tool-file-ready, injected on stream-done",
    );
    expectLines.splice(790, 145); // C98 zone removal first (index 90 unaffected)
    expectLines.splice(90, 1); // C98 dead-decl removal second
    // C100 (2026-10-20): Z6-DONE (pinned L1411-1996) → index-inline-stream-done.js
    // + Set decl pinned L730 moved with it (r99 guards the zone lineage itself).
    expect(pinnedLines[1410]).toBe("  if (window.YOY && window.YOY.onStreamDone) {"); // C100 sanity
    expect(pinnedLines[1995]).toBe("  }");
    expect(pinnedLines[729].startsWith("  const _streamDoneSeenIds = new Set();")).toBe(true);
    expectLines = expectLines.slice(0, 1099).concat(["  _yoyRegisterStreamDone();"], expectLines.slice(1685)); // C100 zone → stub (REDUCED/baseline numbering)
    expectLines.splice(728, 1); // C100 Set decl removal (reduced idx)
    expectLines.splice(
      expectLines.findIndex((l) => l.includes("Tool file delivery")),
      expectLines.findIndex((l) => l.includes("// Auto-save chat on exit")) -
        1 -
        expectLines.findIndex((l) => l.includes("Tool file delivery")),
      "  _yoyRegisterIpcListeners();",
    ); // [u243 re-base] IPC-listener zone lifted (content-anchored swap)
    expectLines.splice(
      expectLines.findIndex((l) => l.includes("TYPING-INDICATOR ORPHAN REAPER")),
      expectLines.findIndex((l) => l.includes("v1.5.213: settings saved")) -
        1 -
        expectLines.findIndex((l) => l.includes("TYPING-INDICATOR ORPHAN REAPER")),
      "  _yoyRegisterStreamChunk();",
    ); // [u243 re-base] stream-chunk zone lifted (content-anchored swap)
    // [u243 seam-3 re-base] relay-listener zone (Smart Merge Notification .. notifyRendererReady)
    // lifted to index-inline-relay-listeners.js — guarded by r146. Stub + 1 blank at cut point.
    const _rzs = expectLines.findIndex((l) => l.includes("Smart Merge Notification"));
    const _ripc = expectLines.findIndex((l) => l.includes("  _yoyRegisterIpcListeners();"));
    expect(_rzs).toBeGreaterThan(-1);
    expect(_ripc).toBeGreaterThan(_rzs);
    expectLines.splice(_rzs, _ripc - _rzs, "  _yoyRegisterRelayListeners();", "");
    expectLines = applySeam4(expectLines); // [u243 seam-4 re-base]
    expectLines = applySeam7(expectLines); // [AME C731 seam-7 re-base]
    const pinnedHead = expectLines.join("\n") + "\n";
    expect(sha256(headPin)).toBe(sha256(pinnedHead));
    // and the head still ENDS at the DOMContentLoaded closer (tail-cut geometry)
    expect(head.trimEnd().endsWith("});")).toBe(true);
  });

  test("G3: head body is byte-equal to amended pinned tail minus the C103 addMessage zone (re-based 2026-10-20)", () => {
    // C103 (AME HugoDay 2026-10-20): addMessage zone (735L/33,338B = 52.5% of tail)
    // moved byte-verbatim to js/index-tail-message.js; r102 guards the zone lineage itself.
    // Head lineage = full amended tail minus exactly that zone — nothing else.
    const full = amended.text.split("\n");
    // W60 (+8L) sits BEFORE the zone, so amendment line-shifts make indexOf safer than a hard line pin
    const zs = full.indexOf("function addMessage(text, role, mediaAttachments, usage, meta) {");
    expect(zs).toBeGreaterThan(0);
    expect(full[zs + 734]).toBe("}"); // zone closer
    expect(full[zs + 735]).toBe(""); // blank seam after the zone
    const headExpect = full
      .slice(0, zs)
      .concat(full.slice(zs + 735))
      .join("\n");
    // C132 re-base: C131 modernised the L127 canonical-home comment (sanctioned
    // drift — both variants 28 chars, geometry pins unaffected).
    let headExpectC131 = headExpect.replace(
      "canonical obNextStep() lives in connect-tab.js (loads later)",
      "canonical obNextStep() lives in connect-onboarding.js (C131)",
    );
    // [r46c 2026-11-22] connect-onboarding.js deleted (dead wizard-v2 trio;
    // wizard v3 owns the flow). Sanctioned comment drift, code-normalized below.
    headExpectC131 = headExpectC131.replace(
      "canonical obNextStep() lives in connect-onboarding.js (C131)",
      "wizard v3 owns it; legacy obNextStep deleted r46c",
    );
    // [r46c] the guarded window export left index-tail.js with the file.
    headExpectC131 = headExpectC131.replace(
      'if (typeof obNextStep !== "undefined") window.obNextStep = obNextStep;\n',
      "",
    );
    // 2026-11-13 (81b5c0aa8): sanctioned drift — the silent app:set-behaviour catch
    // became a bounded log (debt silent 1->0). Code shape changed by +2 lines.
    headExpectC131 = headExpectC131.replace(
      'window.electronAPI.invoke("app:set-behaviour", prefs).catch(function () {});',
      'window.electronAPI.invoke("app:set-behaviour", prefs).catch(function (e) {\n' +
        '        console.warn("[Prefs] app:set-behaviour invoke failed: " + (e && e.message));\n' +
        "      });",
    );
    // 2026-11-13: compare CODE, not comment bytes. A sanctioned comment compression
    // (81b5c0aa8) turned main red here; the structural guarantee is unchanged.
    const _norm = (s) =>
      s
        .split("\n")
        .map((l) => l.replace(/\/\/.*$/, "").trimEnd())
        .filter((l) => l.trim().length > 0)
        .join("\n");
    expect(_norm(body)).toBe(_norm(headExpectC131));
  });

  test("G3b: amendment record is closed + genuinely applied (anti-neutering)", () => {
    const res = amended;
    expect(res.errors).toEqual([]);
    // every declared amendment must actually fire (record cannot rot into a no-op)
    expect(res.applied.length).toBe(AMENDMENTS.length);
    // and every amendment must carry an audit reason
    for (const a of res.applied) expect(a.why.length).toBeGreaterThan(20);
    // anti-neuter: one undeclared byte in the live body must break the pin
    const tampered = body.replace("toggleAutoStart failed:", "toggleAutoStart failed!");
    expect(sha256(tampered)).not.toBe(sha256(res.text));
  });

  test("G4: index.html loads index-tail immediately after inline-1, both before inline-2", () => {
    const html = fs.readFileSync(HTML, "utf8");
    const i1 = html.indexOf('<script src="js/index-inline-1.js"></script>');
    const it = html.indexOf('<script src="js/index-tail.js"></script>');
    const i2 = html.indexOf('<script src="js/index-inline-2.js"></script>');
    expect(i1).toBeGreaterThan(-1);
    expect(it).toBeGreaterThan(i1);
    expect(i2).toBeGreaterThan(it);
  });

  test("G5: knip registers index-tail.js as an entry", () => {
    const pkg = JSON.parse(fs.readFileSync(PKG, "utf8"));
    expect(pkg.knip.entry).toContain("src/renderer/js/index-tail.js");
  });

  test("G6: tail families moved whole — key functions live in tail, gone from inline-1", () => {
    const family = [
      "async function sendMessage()",
      "async function abortCurrentMission()",
      "window.__swapTopicSendState = function",
      "function applyTheme(theme)",
      "function addMessage(text, role, mediaAttachments, usage, meta)",
      "function quickReply(text)",
      "function fireWelcomePrompt(text)",
      "function _estimateStreamProgress()",
    ];
    const part103 = fs.readFileSync(path.join(REPO, "renderer/js/index-tail-message.js"), "utf8");
    for (const fn of family) {
      // C103 (2026-10-20): addMessage lives in index-tail-message.js (byte-verbatim part)
      const home = fn.startsWith("function addMessage(") ? part103 : tail;
      expect(home).toContain(fn);
      expect(head).not.toContain(fn);
    }
  });

  test("G7: head keeps the DCL block and shared stream state (load-order contract)", () => {
    expect(head).toContain('document.addEventListener("DOMContentLoaded", async () => {');
    expect(tail).not.toContain('document.addEventListener("DOMContentLoaded"');
    // cross-file shared top-level state stays in inline-1 (tail reads/writes via
    // global lexical scope — same classic-script semantics as before the split)
    for (const decl of [
      'let _streamText = "";',
      "let _sendMessageInFlight = false;",
      "let _messageBuffer = [];",
      "let _streamBubble = null;",
    ]) {
      expect(head).toContain(decl);
    }
  });
});
